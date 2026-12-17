/**
 * Siklus hidup check dan eskalasi. Dipakai oleh PermitScheduler (alarm), CallSession (hasil percakapan),
 * dan route Twilio (status callback). Semua transisi idempoten terhadap callback ganda.
 */
import type { Config, Env } from "../env";
import { config } from "../env";
import { Repo } from "../db/repo";
import { computeSchedule, validateSchedule } from "../domain/schedule";
import type { AnsweredVia, Check, CheckKind, Escalation, EscalationReason, Outcome, Permit } from "../domain/types";
import { SimTelephony, TelephonyError, TwilioTelephony, type Telephony } from "../integrations/twilio";
import { E164, fmtTimeWIB, maskPhone } from "../lib/util";

export type NewTask =
  | { at: number; type: "CHECK"; seq: number; kind: CheckKind; attempt: number }
  | { at: number; type: "ESC_RETRY"; escId: string };

export type Task = NewTask & { id: string };

export interface Deps {
  env: Env;
  cfg: Config;
  repo: Repo;
  telephony: Telephony;
  /** Jadwalkan task di PermitScheduler milik permit. */
  schedule(permitId: string, task: NewTask): Promise<void>;
  now(): number;
  sleep(ms: number): Promise<void>;
}

export function makeTelephony(env: Env, cfg: Config): Telephony {
  return cfg.telephonyMode === "sim"
    ? new SimTelephony(env.DB)
    : new TwilioTelephony(env.TWILIO_ACCOUNT_SID, env.TWILIO_API_KEY_SID, env.TWILIO_API_KEY_SECRET, cfg.fromNumber);
}

export function schedulerStub(env: Env, permitId: string) {
  return env.PERMIT_SCHEDULER.get(env.PERMIT_SCHEDULER.idFromName(permitId));
}

export function makeDeps(env: Env, overrides: Partial<Deps> = {}): Deps {
  const cfg = config(env);
  return {
    env,
    cfg,
    repo: new Repo(env.DB),
    telephony: makeTelephony(env, cfg),
    schedule: async (permitId, task) => {
      await schedulerStub(env, permitId).addTask(task);
    },
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    ...overrides,
  };
}

// ---------------- Permit ----------------

export interface PermitInput {
  location: string;
  workType: string;
  watcherName: string;
  watcherPhone: string;
  supervisorName: string;
  supervisorPhone: string;
  workEndAt: number;
  watchMinutes: number;
  intervalMinutes: number;
  consent: boolean;
}

export class ValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(issues.join(" "));
  }
}

export function validatePermitInput(d: Deps, p: PermitInput): string[] {
  const issues = validateSchedule(p, { demoMode: d.cfg.demoMode });
  for (const [label, phone] of [["watcher", p.watcherPhone], ["supervisor", p.supervisorPhone]] as const) {
    if (!E164.test(phone)) issues.push(`Nomor ${label} harus format E.164, contoh +6281234567890.`);
    else if (!d.cfg.allowedPrefixes.some((pre) => phone.startsWith(pre))) {
      issues.push(`Nomor ${label} di luar prefix yang diizinkan (${d.cfg.allowedPrefixes.join(", ")}).`);
    }
  }
  if (p.watcherPhone === p.supervisorPhone) issues.push("Nomor watcher dan supervisor harus berbeda.");
  if (!p.consent) issues.push("Persetujuan watcher untuk ditelepon dan dicatat wajib dicentang.");
  const now = d.now();
  const watchEnd = p.workEndAt + p.watchMinutes * 60_000;
  if (watchEnd <= now) issues.push("Masa pengawasan sudah lewat. Periksa jam selesai kerja.");
  if (p.workEndAt > now + 24 * 3600_000) issues.push("Jam selesai kerja maksimal 24 jam dari sekarang.");
  return issues;
}

export async function createPermit(d: Deps, p: PermitInput): Promise<Permit> {
  const issues = validatePermitInput(d, p);
  if ((await d.repo.countActivePermits()) >= d.cfg.maxActivePermits) {
    issues.push(`Maksimal ${d.cfg.maxActivePermits} permit aktif bersamaan.`);
  }
  if (issues.length) throw new ValidationError(issues);
  const now = d.now();
  const permit = await d.repo.createPermit(p, now);
  const schedule = initialSchedule(p, now);
  await d.repo.event(permit.id, "PERMIT_CREATED", {
    location: p.location,
    watcher: maskPhone(p.watcherPhone),
    supervisor: maskPhone(p.supervisorPhone),
    checks: schedule.checks.map((c) => ({ seq: c.seq, kind: c.kind, at: fmtTimeWIB(c.at) })),
    skippedPast: schedule.skippedPast,
  });
  await schedulerStub(d.env, permit.id).init(
    permit.id,
    schedule.checks.map((c) => ({ type: "CHECK", seq: c.seq, kind: c.kind, attempt: 1, at: c.at })),
  );
  return permit;
}

/**
 * Jadwal awal saat permit dibuat. Kalau jam selesai kerja sudah lewat, check routine yang jadwalnya
 * sudah lewat tidak ditembakkan semua sekaligus (yang akan menghasilkan satu call + banyak SKIPPED);
 * diganti satu check segera dengan nomor urut check lewat yang terakhir.
 */
export function initialSchedule(p: { workEndAt: number; watchMinutes: number; intervalMinutes: number }, now: number) {
  const full = computeSchedule(p);
  const past = full.filter((c) => c.at <= now);
  const checks = full.filter((c) => c.at > now);
  const lastPast = past.at(-1);
  if (lastPast) checks.unshift({ ...lastPast, at: now });
  return { checks, skippedPast: Math.max(0, past.length - 1) };
}

export async function cancelPermit(d: Deps, permitId: string): Promise<boolean> {
  const ok = await d.repo.setPermitStatus(permitId, "CANCELLED", ["SCHEDULED", "ACTIVE", "ESCALATED"]);
  if (ok) {
    await schedulerStub(d.env, permitId).cancel();
    await d.repo.event(permitId, "PERMIT_CANCELLED");
  }
  return ok;
}

const LIVE: Permit["status"][] = ["SCHEDULED", "ACTIVE", "ESCALATED"];

/**
 * Batas umur check yang masih PENDING/CALLING/IN_PROGRESS. Dering maks 25 detik + percakapan maks 8 giliran
 * (< 3 menit), jadi check yang masih live setelah 5 menit pasti kehilangan callback akhirnya.
 */
export const STALE_CHECK_MS = 5 * 60_000;

// ---------------- Check ----------------

const voiceUrl = (d: Deps, checkId: string) => `${d.cfg.baseUrl}/twilio/voice/check?checkId=${encodeURIComponent(checkId)}`;
const statusUrl = (d: Deps, checkId: string) => `${d.cfg.baseUrl}/twilio/status/check?checkId=${encodeURIComponent(checkId)}`;

/** Dijalankan oleh alarm PermitScheduler. */
export async function runCheck(
  d: Deps,
  permitId: string,
  t: { seq: number; kind: CheckKind; attempt: number; at: number },
): Promise<void> {
  const permit = await d.repo.getPermit(permitId);
  if (!permit || !LIVE.includes(permit.status)) return;
  const now = d.now();

  if (t.kind === "FINAL" && t.attempt === 1 && (await d.repo.openEscalationCount(permitId)) > 0) {
    await rescheduleFinal(d, permit, "open-escalation");
    return;
  }

  const check = await d.repo.createCheck({ permitId, seq: t.seq, kind: t.kind, scheduledAt: t.at, attempt: t.attempt });

  // Check yang macet live (callback 'completed' Twilio hilang) tidak boleh memblokir semua check berikutnya.
  for (const stale of await d.repo.expireStaleChecks(permitId, check.id, now - STALE_CHECK_MS, now)) {
    await d.repo.event(permitId, "ERROR", { message: "stale live check expired", seq: stale.seq }, stale.id);
  }

  if (await d.repo.hasLiveCheckExcept(permitId, check.id)) {
    await d.repo.transitionCheck(check.id, "SKIPPED", ["PENDING"], { endedAt: now });
    await d.repo.event(permitId, "CHECK_SKIPPED", { seq: t.seq, reason: "call-in-progress" }, check.id);
    // Check final yang dilewati harus diganti, kalau tidak permit tidak pernah bisa ditutup.
    if (t.kind === "FINAL") await rescheduleFinal(d, permit, "final-skipped");
    return;
  }

  if (await d.repo.setPermitStatus(permitId, "ACTIVE", ["SCHEDULED"])) {
    await d.repo.event(permitId, "PERMIT_ACTIVATED");
  }
  await d.repo.event(permitId, "CHECK_SCHEDULED", { seq: t.seq, kind: t.kind, attempt: t.attempt, lateMs: now - t.at }, check.id);

  if (!(await d.repo.takeDaily("calls", d.cfg.maxCallsPerDay, now))) {
    await d.repo.transitionCheck(check.id, "FAILED", ["PENDING"], { endedAt: now });
    await d.repo.event(permitId, "ERROR", { message: "daily call cap reached" }, check.id);
    await startAlert(d, permit, check, "CALL_FAILED");
    if (t.kind === "FINAL") await rescheduleFinal(d, permit, "final-call-cap");
    return;
  }

  try {
    const { sid } = await createCallWithRetry(d.telephony, {
      to: permit.watcher_phone,
      url: voiceUrl(d, check.id),
      statusCallback: statusUrl(d, check.id),
      timeoutSec: 25,
    }, d.sleep);
    await d.repo.transitionCheck(check.id, "CALLING", ["PENDING"], { callSid: sid });
    await d.repo.event(permitId, "CALL_INITIATED", { callSid: sid, attempt: t.attempt }, check.id);
  } catch (err) {
    const status = err instanceof TelephonyError ? err.status : 0;
    const configError = err instanceof TelephonyError && !err.retryable;
    await d.repo.transitionCheck(check.id, "FAILED", ["PENDING"], { endedAt: d.now() });
    await d.repo.event(permitId, "ERROR", { message: "createCall failed", status, configError }, check.id);
    if (configError) {
      // §8.3: 4xx = error konfigurasi, jangan retry check. Supervisor tetap diberi tahu.
      await startAlert(d, permit, check, "CALL_FAILED");
      if (check.kind === "FINAL") await rescheduleFinal(d, permit, "call-failed");
      return;
    }
    await onCheckFailed(d, permit, { ...check, status: "FAILED" });
  }
}

/**
 * Calls API dengan retry 1x setelah 5 detik untuk error sementara (5xx / jaringan / timeout).
 * Error 4xx (konfigurasi) langsung dilempar tanpa retry (§8.3).
 */
export async function createCallWithRetry(
  telephony: Telephony,
  params: Parameters<Telephony["createCall"]>[0],
  sleep: (ms: number) => Promise<void>,
): Promise<{ sid: string }> {
  try {
    return await telephony.createCall(params);
  } catch (err) {
    if (err instanceof TelephonyError && !err.retryable) throw err;
    await sleep(5000);
    return telephony.createCall(params);
  }
}

/** Check final yang tidak berakhir aman → jadwalkan check final baru +interval supaya permit bisa ditutup. */
async function rescheduleFinal(d: Deps, permit: Permit, reason: string): Promise<void> {
  const seq = (await d.repo.maxSeq(permit.id)) + 1;
  const at = d.now() + permit.interval_minutes * 60_000;
  await d.repo.event(permit.id, "FINAL_DEFERRED", { reason, nextAt: fmtTimeWIB(at), seq });
  await d.schedule(permit.id, { type: "CHECK", seq, kind: "FINAL", attempt: 1, at });
}

/** Retry sekali, lalu eskalasi ke supervisor. */
async function onCheckFailed(d: Deps, permit: Permit, check: Check): Promise<void> {
  if (check.attempt === 1) {
    const at = d.now() + d.cfg.retryDelayMs;
    await d.schedule(permit.id, { type: "CHECK", seq: check.seq, kind: check.kind, attempt: 2, at });
    await d.repo.event(permit.id, "RETRY_SCHEDULED", { seq: check.seq, at: fmtTimeWIB(at) }, check.id);
    return;
  }
  await d.repo.event(permit.id, "NO_RESPONSE", { seq: check.seq }, check.id);
  await startAlert(d, permit, check, "NO_RESPONSE");
  if (check.kind === "FINAL") await rescheduleFinal(d, permit, "final-no-response");
}

const FAIL_STATUSES = new Set(["no-answer", "busy", "failed", "canceled"]);

/** Status callback panggilan watcher. */
export async function onCheckCallStatus(d: Deps, checkId: string, callStatus: string, extra: Record<string, string> = {}) {
  const check = await d.repo.getCheck(checkId);
  if (!check) return;
  await d.repo.event(check.permit_id, "CALL_STATUS", { callStatus, duration: extra.CallDuration }, checkId);
  const permit = await d.repo.getPermit(check.permit_id);
  if (!permit) return;
  const now = d.now();
  if (FAIL_STATUSES.has(callStatus)) {
    if (await d.repo.transitionCheck(checkId, "FAILED", ["PENDING", "CALLING"], { endedAt: now })) {
      await onCheckFailed(d, permit, { ...check, status: "FAILED" });
      return;
    }
  }
  if (callStatus === "completed" || FAIL_STATUSES.has(callStatus)) {
    // Telepon selesai tanpa hasil percakapan (WS tidak tersambung / terputus) = tidak ada respons.
    if (await d.repo.transitionCheck(checkId, "NO_RESPONSE", ["PENDING", "CALLING", "IN_PROGRESS"], { endedAt: now })) {
      await onCheckFailed(d, permit, { ...check, status: "NO_RESPONSE" });
      return;
    }
    // Bahaya dilaporkan tapi <Dial> tidak pernah terjadi (watcher menutup telepon sebelum disambungkan,
    // atau connect-action gagal). Supervisor tetap harus dihubungi.
    if (check.status === "HAZARD") {
      for (const esc of await d.repo.listEscalationsForCheck(checkId)) {
        if (esc.mode === "LIVE_BRIDGE" && (await d.repo.updateEscalation(esc.id, "FAILED", ["PENDING"]))) {
          await d.repo.event(permit.id, "ESCALATION_FAILED", { escId: esc.id, reason: "bridge-not-dialed" }, checkId);
          await startAlert(d, permit, check, "HAZARD");
        }
      }
    }
  }
}

/** Eskalasi LIVE_BRIDGE untuk check bahaya: pakai yang ada, atau buat kalau finalize sebelumnya gagal. */
export async function ensureBridgeEscalation(d: Deps, checkId: string, escId?: string): Promise<Escalation | null> {
  if (escId) {
    const esc = await d.repo.getEscalation(escId);
    if (esc && esc.check_id === checkId && esc.mode === "LIVE_BRIDGE") return esc;
  }
  const existing = (await d.repo.listEscalationsForCheck(checkId)).find((e) => e.mode === "LIVE_BRIDGE");
  if (existing) return existing;
  const check = await d.repo.getCheck(checkId);
  if (!check) return null;
  if (check.status !== "HAZARD") {
    // Metode jawab tidak diketahui di jalur pemulihan ini, jadi `via` sengaja dikosongkan.
    const res = await finalizeSession(d, checkId, "HAZARD");
    return res.escId ? d.repo.getEscalation(res.escId) : null;
  }
  const permit = await d.repo.getPermit(check.permit_id);
  if (!permit) return null;
  return createBridgeEscalation(d, permit, checkId, { recovered: true });
}

/**
 * Transisi normal dari status live; kalau gagal, coba "upgrade" dari NO_RESPONSE/FAILED (hasil yang
 * lebih parah selalu menang). Return: false = transisi normal, true = upgrade terlambat, null = tidak berubah.
 */
async function transitionOrUpgrade(
  d: Deps,
  checkId: string,
  to: "HAZARD" | "NONCOMPLIANT",
  from: Check["status"][],
  extra: { endedAt: number; answeredVia?: AnsweredVia },
): Promise<boolean | null> {
  if (await d.repo.transitionCheck(checkId, to, from, extra)) return false;
  if (await d.repo.transitionCheck(checkId, to, ["NO_RESPONSE", "FAILED"], extra)) return true;
  return null;
}

async function createBridgeEscalation(d: Deps, permit: Permit, checkId: string, extra: Record<string, unknown> = {}) {
  const esc = await d.repo.createEscalation({
    permitId: permit.id,
    checkId,
    reason: "HAZARD",
    mode: "LIVE_BRIDGE",
    targetPhone: permit.supervisor_phone,
  });
  await d.repo.event(permit.id, "ESCALATION_CREATED", { escId: esc.id, reason: "HAZARD", mode: "LIVE_BRIDGE", ...extra }, checkId);
  return esc;
}

/** Dipanggil CallSession saat percakapan berakhir. Mengembalikan escId untuk handoff bahaya. */
export async function finalizeSession(
  d: Deps,
  checkId: string,
  outcome: Outcome,
  via?: AnsweredVia,
): Promise<{ escId?: string }> {
  const check = await d.repo.getCheck(checkId);
  if (!check) return {};
  const permit = await d.repo.getPermit(check.permit_id);
  if (!permit) return {};
  const now = d.now();
  const from: Check["status"][] = ["CALLING", "IN_PROGRESS"];
  const pid = permit.id;

  switch (outcome) {
    case "SAFE": {
      if (!(await d.repo.transitionCheck(checkId, "SAFE", from, { endedAt: now, answeredVia: via }))) return {};
      await d.repo.event(pid, "CHECK_RESULT", { result: "SAFE", via, seq: check.seq }, checkId);
      const open = await d.repo.openEscalationCount(pid);
      if (open === 0 && (await d.repo.setPermitStatus(pid, "ACTIVE", ["ESCALATED"]))) {
        await d.repo.event(pid, "PERMIT_RECOVERED");
      }
      if (check.kind === "FINAL") {
        if (open === 0) {
          if (await d.repo.setPermitStatus(pid, "CLOSED", ["ACTIVE", "SCHEDULED", "ESCALATED"])) {
            await d.repo.event(pid, "PERMIT_CLOSED", { at: fmtTimeWIB(now) });
            await schedulerStub(d.env, pid).cancel();
          }
        } else {
          await rescheduleFinal(d, permit, "open-escalation");
        }
      }
      return {};
    }
    case "HAZARD": {
      // "Late": callback 'completed' (watcher menutup telepon) sudah menandai check NO_RESPONSE/FAILED
      // sebelum ucapan bahaya selesai diklasifikasi. Bahaya lebih parah → hasil tetap di-upgrade.
      const late = await transitionOrUpgrade(d, checkId, "HAZARD", from, { endedAt: now, answeredVia: via });
      if (late === null) return {};
      await d.repo.event(pid, "HAZARD_DETECTED", { via, seq: check.seq, late }, checkId);
      if (await d.repo.setPermitStatus(pid, "ESCALATED", ["ACTIVE", "SCHEDULED"])) await d.repo.event(pid, "PERMIT_ESCALATED");
      if (check.kind === "FINAL") await rescheduleFinal(d, permit, "final-hazard");
      if (late) {
        // Panggilan watcher sudah putus, jadi tidak bisa <Dial>: telepon supervisor langsung.
        await startAlert(d, permit, check, "HAZARD");
        return {};
      }
      const esc = await createBridgeEscalation(d, permit, checkId);
      return { escId: esc.id };
    }
    case "NONCOMPLIANT": {
      const late = await transitionOrUpgrade(d, checkId, "NONCOMPLIANT", from, { endedAt: now, answeredVia: via });
      if (late === null) return {};
      await d.repo.event(pid, "CHECK_RESULT", { result: "NONCOMPLIANT", via, seq: check.seq, late }, checkId);
      await startAlert(d, permit, check, "NONCOMPLIANT");
      if (check.kind === "FINAL") await rescheduleFinal(d, permit, "final-noncompliant");
      return {};
    }
    case "NO_RESPONSE":
    case "ERROR": {
      const to = outcome === "ERROR" ? "FAILED" : "NO_RESPONSE";
      if (!(await d.repo.transitionCheck(checkId, to, from, { endedAt: now }))) return {};
      await d.repo.event(pid, "CHECK_RESULT", { result: to, seq: check.seq }, checkId);
      await onCheckFailed(d, permit, { ...check, status: to });
      return {};
    }
  }
}

// ---------------- Eskalasi ----------------

const escVoiceUrl = (d: Deps, escId: string) => `${d.cfg.baseUrl}/twilio/escalation/voice?escId=${encodeURIComponent(escId)}`;
const escStatusUrl = (d: Deps, escId: string) => `${d.cfg.baseUrl}/twilio/status/escalation?escId=${encodeURIComponent(escId)}`;

export async function startAlert(d: Deps, permit: Permit, check: Check | null, reason: EscalationReason): Promise<Escalation> {
  const esc = await d.repo.createEscalation({
    permitId: permit.id,
    checkId: check?.id ?? null,
    reason,
    mode: "ALERT_CALL",
    targetPhone: permit.supervisor_phone,
  });
  await d.repo.event(permit.id, "ESCALATION_CREATED", { escId: esc.id, reason, mode: "ALERT_CALL" }, check?.id);
  if (await d.repo.setPermitStatus(permit.id, "ESCALATED", ["ACTIVE", "SCHEDULED"])) {
    await d.repo.event(permit.id, "PERMIT_ESCALATED");
  }
  await placeAlertCall(d, esc, 1);
  return esc;
}

async function placeAlertCall(d: Deps, esc: Escalation, attempt: number): Promise<void> {
  try {
    if (!(await d.repo.takeDaily("calls", d.cfg.maxCallsPerDay, d.now()))) throw new TelephonyError("daily cap", 429, false);
    const { sid } = await createCallWithRetry(d.telephony, {
      to: esc.target_phone,
      url: escVoiceUrl(d, esc.id),
      statusCallback: escStatusUrl(d, esc.id),
      timeoutSec: 25,
    }, d.sleep);
    await d.repo.updateEscalation(esc.id, "PENDING", ["PENDING"], { callSid: sid, attempt });
    await d.repo.event(esc.permit_id, "ESCALATION_DIAL_STARTED", { escId: esc.id, callSid: sid, attempt }, esc.check_id);
  } catch (err) {
    await d.repo.event(esc.permit_id, "ERROR", { message: "alert call failed", escId: esc.id, status: err instanceof TelephonyError ? err.status : 0 });
    await onAlertNotAcked(d, { ...esc, attempt });
  }
}

async function onAlertNotAcked(d: Deps, esc: Escalation): Promise<void> {
  if (esc.attempt <= 1) {
    const at = d.now() + d.cfg.retryDelayMs;
    await d.schedule(esc.permit_id, { type: "ESC_RETRY", escId: esc.id, at });
    await d.repo.event(esc.permit_id, "ESCALATION_RETRY_SCHEDULED", { escId: esc.id, at: fmtTimeWIB(at) });
    return;
  }
  if (await d.repo.updateEscalation(esc.id, "NO_ACK", ["PENDING"])) {
    await d.repo.event(esc.permit_id, "ESCALATION_FAILED", { escId: esc.id, reason: "no-ack" });
  }
}

export async function runEscalationRetry(d: Deps, escId: string): Promise<void> {
  const esc = await d.repo.getEscalation(escId);
  if (!esc || esc.ack_status !== "PENDING") return;
  await placeAlertCall(d, esc, esc.attempt + 1);
}

export async function onEscalationCallStatus(d: Deps, escId: string, callStatus: string, callSid?: string): Promise<void> {
  const esc = await d.repo.getEscalation(escId);
  if (!esc) return;
  await d.repo.event(esc.permit_id, "ESCALATION_CALL_STATUS", { escId, callStatus, attempt: esc.attempt });
  if (esc.mode !== "ALERT_CALL" || esc.ack_status !== "PENDING") return;
  if (!(FAIL_STATUSES.has(callStatus) || callStatus === "completed")) return;
  // Idempoten: status callback final yang dikirim ulang (atau dari panggilan percobaan sebelumnya)
  // tidak boleh menjadwalkan retry kedua. Hanya callback untuk call_sid aktif yang "mengklaim" hasilnya.
  if (!callSid || !(await d.repo.releaseEscalationCall(escId, callSid))) return;
  await onAlertNotAcked(d, esc);
}

export async function ackEscalation(d: Deps, escId: string, by: "DTMF" | "DASHBOARD"): Promise<boolean> {
  const esc = await d.repo.getEscalation(escId);
  if (!esc) return false;
  const ok = await d.repo.updateEscalation(escId, "ACKED", ["PENDING", "NO_ACK"]);
  if (ok) await d.repo.event(esc.permit_id, "ESCALATION_ACKED", { escId, by });
  return ok;
}

/** Hasil <Dial> ke supervisor untuk eskalasi bahaya. */
export async function onBridgeResult(d: Deps, escId: string, dialStatus: string): Promise<"BRIDGED" | "FAILED"> {
  const esc = await d.repo.getEscalation(escId);
  if (!esc) return "FAILED";
  if (dialStatus === "completed" || dialStatus === "answered") {
    // FAILED ikut: status callback "completed" bisa tiba lebih dulu dan menandai bridge gagal.
    await d.repo.updateEscalation(escId, "BRIDGED", ["PENDING", "FAILED"]);
    await d.repo.event(esc.permit_id, "ESCALATION_BRIDGED", { escId });
    return "BRIDGED";
  }
  if (await d.repo.updateEscalation(escId, "FAILED", ["PENDING"])) {
    await d.repo.event(esc.permit_id, "ESCALATION_FAILED", { escId, dialStatus });
    const permit = await d.repo.getPermit(esc.permit_id);
    const check = esc.check_id ? await d.repo.getCheck(esc.check_id) : null;
    if (permit) await startAlert(d, permit, check, "HAZARD");
  }
  return "FAILED";
}

/** Pesan untuk panggilan alert ke supervisor. */
export async function alertMessage(d: Deps, esc: Escalation): Promise<string> {
  const permit = await d.repo.getPermit(esc.permit_id);
  if (!permit) return "Peringatan FireWatch. Tekan 1 untuk konfirmasi.";
  const check = esc.check_id ? await d.repo.getCheck(esc.check_id) : null;
  const lastSafe = await d.repo.lastSafeCheck(permit.id);
  const lastSafeText = lastSafe?.ended_at ? ` Pengecekan aman terakhir jam ${fmtTimeWIB(lastSafe.ended_at)}.` : "";
  const seqText = check ? ` pengecekan ke-${check.seq}` : "";
  const body: Record<EscalationReason, string> = {
    NO_RESPONSE: `Fire watcher ${permit.watcher_name} tidak merespons${seqText} di ${permit.location}.`,
    NONCOMPLIANT: `Fire watcher ${permit.watcher_name} melaporkan tidak berada di lokasi, APAR tidak tersedia, atau area belum dicek, di ${permit.location}.`,
    HAZARD: `Fire watcher ${permit.watcher_name} melaporkan tanda bahaya di ${permit.location} dan sambungan langsung gagal.`,
    CALL_FAILED: `Panggilan ke fire watcher ${permit.watcher_name} di ${permit.location} gagal dilakukan sistem.`,
  };
  return `Peringatan FireWatch. ${body[esc.reason]}${lastSafeText} Tekan 1 untuk konfirmasi Anda akan mengecek langsung.`;
}
