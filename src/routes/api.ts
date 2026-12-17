import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../env";
import { computeSchedule } from "../domain/schedule";
import type { Permit, PermitStatus } from "../domain/types";
import { maskPhone } from "../lib/util";
import {
  ackEscalation,
  cancelPermit,
  createPermit,
  makeDeps,
  schedulerStub,
  ValidationError,
  type PermitInput,
} from "../services/flow";
import { requireApiAuth } from "./auth";

const text = (max: number) => z.string().trim().min(1).max(max);

export const PermitSchema = z.object({
  location: text(80),
  workType: text(40),
  watcherName: text(60),
  watcherPhone: z.string().trim(),
  supervisorName: text(60),
  supervisorPhone: z.string().trim(),
  workEndAt: z.number().int().positive(),
  watchMinutes: z.number().int(),
  intervalMinutes: z.number().int(),
  consent: z.boolean(),
});

export function publicPermit(p: Permit) {
  return {
    id: p.id,
    location: p.location,
    workType: p.work_type,
    watcherName: p.watcher_name,
    watcherPhone: maskPhone(p.watcher_phone),
    supervisorName: p.supervisor_name,
    supervisorPhone: maskPhone(p.supervisor_phone),
    workEndAt: p.work_end_at,
    watchMinutes: p.watch_minutes,
    intervalMinutes: p.interval_minutes,
    status: p.status,
    createdAt: p.created_at,
    closedAt: p.closed_at,
    schedule: computeSchedule({ workEndAt: p.work_end_at, watchMinutes: p.watch_minutes, intervalMinutes: p.interval_minutes }),
  };
}

const STATUSES: PermitStatus[] = ["SCHEDULED", "ACTIVE", "ESCALATED", "CLOSED", "CANCELLED"];

export const api = new Hono<{ Bindings: Env }>();
api.use("*", requireApiAuth);

api.post("/permits", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = PermitSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: "invalid_input", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
  }
  try {
    const permit = await createPermit(makeDeps(c.env), parsed.data as PermitInput);
    return c.json({ ok: true, data: publicPermit(permit) }, 201);
  } catch (err) {
    if (err instanceof ValidationError) return c.json({ ok: false, error: "invalid_input", issues: err.issues }, 400);
    throw err;
  }
});

api.get("/permits", async (c) => {
  const s = c.req.query("status") as PermitStatus | undefined;
  if (s && !STATUSES.includes(s)) return c.json({ ok: false, error: "invalid_status" }, 400);
  const rows = await makeDeps(c.env).repo.listPermits(s);
  return c.json({ ok: true, data: rows.map(publicPermit) });
});

api.get("/permits/:id", async (c) => {
  const { repo } = makeDeps(c.env);
  const permit = await repo.getPermit(c.req.param("id"));
  if (!permit) return c.json({ ok: false, error: "not_found" }, 404);
  const [checks, turns, escalations] = await Promise.all([
    repo.listChecks(permit.id),
    repo.listTurns(permit.id),
    repo.listEscalations(permit.id),
  ]);
  return c.json({
    ok: true,
    data: {
      permit: publicPermit(permit),
      checks,
      turns,
      escalations: escalations.map((e) => ({ ...e, target_phone: maskPhone(e.target_phone) })),
    },
  });
});

api.get("/permits/:id/events", async (c) => {
  const { repo } = makeDeps(c.env);
  const permit = await repo.getPermit(c.req.param("id"));
  if (!permit) return c.json({ ok: false, error: "not_found" }, 404);
  return c.json({ ok: true, data: await repo.listEvents(permit.id) });
});

// Di luar §10.1, dipertahankan untuk debugging jadwal (dashboard memakai data yang sama).
api.get("/permits/:id/tasks", async (c) => {
  const permit = await makeDeps(c.env).repo.getPermit(c.req.param("id"));
  if (!permit) return c.json({ ok: false, error: "not_found" }, 404);
  return c.json({ ok: true, data: await schedulerStub(c.env, permit.id).listTasks() });
});

api.post("/permits/:id/cancel", async (c) => {
  const ok = await cancelPermit(makeDeps(c.env), c.req.param("id"));
  return ok ? c.json({ ok: true }) : c.json({ ok: false, error: "not_cancellable" }, 409);
});

api.post("/permits/:id/check-now", async (c) => {
  const d = makeDeps(c.env);
  if (!d.cfg.demoMode) return c.json({ ok: false, error: "demo_mode_only" }, 403);
  const permit = await d.repo.getPermit(c.req.param("id"));
  if (!permit) return c.json({ ok: false, error: "not_found" }, 404);
  const ok = await schedulerStub(c.env, permit.id).runNextNow();
  return ok ? c.json({ ok: true }) : c.json({ ok: false, error: "no_pending_check" }, 409);
});

api.post("/escalations/:id/resolve", async (c) => {
  const ok = await ackEscalation(makeDeps(c.env), c.req.param("id"), "DASHBOARD");
  return ok ? c.json({ ok: true }) : c.json({ ok: false, error: "not_resolvable" }, 409);
});
