/** @jsxImportSource hono/jsx */
import { Hono, type Context } from "hono";
import { deleteCookie, setCookie } from "hono/cookie";
import type { Child, FC } from "hono/jsx";
import type { Env } from "../env";
import type { Check, Escalation, Permit, Turn } from "../domain/types";
import { computeSchedule, watchEndAt } from "../domain/schedule";
import { hmacSha256Base64Url, timingSafeEqual } from "../lib/crypto";
import { fmtDateTimeWIB, fmtTimeWIB, maskPhone, parseLocalWIB, toLocalInputWIB } from "../lib/util";
import {
  ackEscalation,
  cancelPermit,
  createPermit,
  makeDeps,
  schedulerStub,
  ValidationError,
  type PermitInput,
} from "../services/flow";
import { isAuthed, requireUiAuth, SESSION_COOKIE, SESSION_TTL_MS, sameOrigin, sessionValue } from "./auth";
import { CSS } from "./ui-css";

type C = Context<{ Bindings: Env }>;
export const ui = new Hono<{ Bindings: Env }>();

// ---------------- Komponen ----------------

const Layout: FC<{ title: string; refresh?: number; children?: Child; authed?: boolean }> = (p) => (
  <html lang="id">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      {p.refresh ? <meta http-equiv="refresh" content={String(p.refresh)} /> : null}
      <title>{p.title} · FireWatch Line</title>
      <link rel="stylesheet" href="/assets/app.css" />
    </head>
    <body>
      <header class="top">
        <a href="/" class="brand">
          FireWatch <span>Line</span>
        </a>
        {p.authed ? (
          <form method="post" action="/logout">
            <button type="submit" class="link">Keluar</button>
          </form>
        ) : null}
      </header>
      <main>{p.children}</main>
    </body>
  </html>
);

const STATUS_LABEL: Record<string, string> = {
  SCHEDULED: "Terjadwal",
  ACTIVE: "Aktif",
  ESCALATED: "Eskalasi",
  CLOSED: "Selesai",
  CANCELLED: "Dibatalkan",
  PENDING: "Menunggu",
  CALLING: "Menelepon",
  IN_PROGRESS: "Berlangsung",
  SAFE: "Aman",
  HAZARD: "Bahaya",
  NONCOMPLIANT: "Tidak sesuai",
  NO_RESPONSE: "Tak respons",
  FAILED: "Gagal",
  SKIPPED: "Dilewati",
  ACKED: "Dikonfirmasi",
  BRIDGED: "Tersambung",
  NO_ACK: "Tak dikonfirmasi",
};

const tone = (s: string) =>
  ["SAFE", "CLOSED", "ACKED", "BRIDGED"].includes(s)
    ? "ok"
    : ["HAZARD", "ESCALATED", "NO_RESPONSE", "FAILED", "NONCOMPLIANT", "NO_ACK"].includes(s)
      ? "bad"
      : ["CALLING", "IN_PROGRESS", "PENDING", "ACTIVE"].includes(s)
        ? "warn"
        : "muted";

const Badge: FC<{ s: string }> = ({ s }) => <span class={`badge ${tone(s)}`}>{STATUS_LABEL[s] ?? s}</span>;

const REASON: Record<string, string> = {
  HAZARD: "Tanda bahaya",
  NO_RESPONSE: "Watcher tidak merespons",
  NONCOMPLIANT: "Tidak di lokasi / APAR / area belum dicek",
  CALL_FAILED: "Panggilan gagal",
};


// ---------------- Static ----------------

ui.get("/assets/app.css", (c) => c.body(CSS, 200, { "Content-Type": "text/css", "Cache-Control": "public, max-age=300" }));

// ---------------- Login ----------------

ui.get("/login", (c) =>
  c.html(
    <Layout title="Masuk">
      <section class="card narrow">
        <h1>Masuk</h1>
        <form method="post" action="/login" class="stack">
          <label>
            Admin token
            <input type="password" name="token" required autocomplete="current-password" />
          </label>
          <button type="submit" class="btn">Masuk</button>
        </form>
      </section>
    </Layout>,
  ),
);

export const MAX_LOGIN_FAILURES = 5;

ui.post("/login", async (c) => {
  if (!sameOrigin(c)) return c.text("bad origin", 403);
  const { repo } = makeDeps(c.env);
  // IP tidak disimpan mentah: hanya HMAC-nya, dalam ember 10 menit.
  const ipHash = await hmacSha256Base64Url(c.env.WS_TOKEN_SECRET, `ip:${c.req.header("CF-Connecting-IP") ?? "local"}`);
  if ((await repo.loginFailures(ipHash)) >= MAX_LOGIN_FAILURES) {
    return c.html(
      <Layout title="Masuk">
        <section class="card narrow">
          <p class="error">Terlalu banyak percobaan gagal. Coba lagi dalam 10 menit.</p>
        </section>
      </Layout>,
      429,
    );
  }
  const body = await c.req.parseBody();
  const token = typeof body.token === "string" ? body.token : "";
  if (!timingSafeEqual(token, c.env.ADMIN_TOKEN)) {
    await repo.recordLoginFailure(ipHash);
    return c.html(
      <Layout title="Masuk">
        <section class="card narrow">
          <p class="error">Token salah.</p>
          <a href="/login">Coba lagi</a>
        </section>
      </Layout>,
      401,
    );
  }
  setCookie(c, SESSION_COOKIE, await sessionValue(c.env), {
    httpOnly: true,
    secure: c.env.PUBLIC_BASE_URL.startsWith("https"),
    sameSite: "Strict",
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  });
  return c.redirect("/");
});

ui.post("/logout", (c) => {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.redirect("/login");
});

// ---------------- Halaman terlindungi ----------------

ui.use("/", requireUiAuth);
ui.use("/permits/*", requireUiAuth);
ui.use("/permits", requireUiAuth);

ui.get("/", async (c) => {
  const d = makeDeps(c.env);
  const permits = await d.repo.listPermits();
  const live = permits.filter((p) => ["SCHEDULED", "ACTIVE", "ESCALATED"].includes(p.status));
  const done = permits.filter((p) => !live.includes(p)).slice(0, 10);
  const cards = await Promise.all(
    live.map(async (p) => {
      const [checks, tasks, openEsc] = await Promise.all([
        d.repo.listChecks(p.id),
        schedulerStub(c.env, p.id).listTasks(),
        d.repo.openEscalationCount(p.id),
      ]);
      const last = [...checks].reverse().find((k) => k.status !== "SKIPPED");
      const nextTask = tasks.find((t) => t.type === "CHECK");
      return { p, last, nextAt: nextTask?.at, openEsc };
    }),
  );
  return c.html(
    <Layout title="Permit aktif" refresh={10} authed>
      <div class="row between">
        <h1>Permit aktif</h1>
        <a class="btn" href="/permits/new">
          + Permit baru
        </a>
      </div>
      {cards.length === 0 ? <p class="muted">Belum ada permit aktif.</p> : null}
      {cards.map(({ p, last, nextAt, openEsc }) => (
        <a class={`card permit ${openEsc ? "alert" : ""}`} href={`/permits/${p.id}`}>
          <div class="row between">
            <strong>{p.location}</strong>
            <Badge s={p.status} />
          </div>
          <div class="muted small">
            {p.work_type} · watcher {p.watcher_name} · spv {p.supervisor_name}
          </div>
          <div class="row gap small">
            <span>
              Terakhir: {last ? <Badge s={last.status} /> : "—"}{" "}
              {last?.ended_at ? fmtTimeWIB(last.ended_at) : ""}
            </span>
            <span>Berikutnya: {nextAt ? fmtTimeWIB(nextAt) : "—"}</span>
          </div>
          {openEsc ? <div class="banner bad">{openEsc} eskalasi belum dikonfirmasi</div> : null}
        </a>
      ))}
      {done.length ? (
        <>
          <h2>Riwayat</h2>
          {done.map((p) => (
            <a class="card permit slim" href={`/permits/${p.id}`}>
              <div class="row between">
                <span>{p.location}</span>
                <Badge s={p.status} />
              </div>
              <div class="muted small">{fmtDateTimeWIB(p.created_at)}</div>
            </a>
          ))}
        </>
      ) : null}
    </Layout>,
  );
});

const PermitForm: FC<{ values: Record<string, string>; issues?: string[]; demo: boolean }> = ({ values, issues, demo }) => (
  <form method="post" action="/permits" class="stack card">
    {issues?.length ? (
      <ul class="error">
        {issues.map((i) => (
          <li>{i}</li>
        ))}
      </ul>
    ) : null}
    <label>
      Lokasi
      <input name="location" required maxlength={80} value={values.location} placeholder="Pump House B, Lt.2" />
    </label>
    <label>
      Jenis pekerjaan
      <select name="workType">
        {["Pengelasan", "Gerinda", "Cutting", "Lainnya"].map((w) => (
          <option selected={values.workType === w}>{w}</option>
        ))}
      </select>
    </label>
    <fieldset>
      <legend>Fire watcher</legend>
      <input name="watcherName" required maxlength={60} value={values.watcherName} placeholder="Nama" />
      <input name="watcherPhone" required inputmode="tel" value={values.watcherPhone} placeholder="+6281234567890" />
    </fieldset>
    <fieldset>
      <legend>Supervisor</legend>
      <input name="supervisorName" required maxlength={60} value={values.supervisorName} placeholder="Nama" />
      <input name="supervisorPhone" required inputmode="tel" value={values.supervisorPhone} placeholder="+6281234567891" />
    </fieldset>
    <label>
      Hot work selesai (WIB)
      <input type="datetime-local" name="workEndAt" required value={values.workEndAt} />
    </label>
    <div class="row gap">
      <label>
        Durasi pengawasan (menit)
        <input type="number" name="watchMinutes" required min={demo ? 2 : 30} max={240} value={values.watchMinutes} />
      </label>
      <label>
        Interval (menit)
        <input type="number" name="intervalMinutes" required min={demo ? 1 : 10} max={30} value={values.intervalMinutes} />
      </label>
    </div>
    <label class="check">
      <input type="checkbox" name="consent" checked={values.consent === "on"} />
      Watcher sudah setuju ditelepon otomatis dan jawabannya dicatat.
    </label>
    <button type="submit" class="btn">Simpan &amp; jadwalkan</button>
    {demo ? <p class="muted small">Mode demo aktif: durasi dan interval boleh dalam hitungan menit.</p> : null}
  </form>
);

ui.get("/permits/new", (c) => {
  const d = makeDeps(c.env);
  const now = Date.now();
  const values = {
    workType: "Pengelasan",
    workEndAt: toLocalInputWIB(now),
    watchMinutes: d.cfg.demoMode ? "6" : "60",
    intervalMinutes: d.cfg.demoMode ? "2" : "15",
  } as Record<string, string>;
  return c.html(
    <Layout title="Permit baru" authed>
      <h1>Permit fire watch baru</h1>
      <PermitForm values={values} demo={d.cfg.demoMode} />
    </Layout>,
  );
});

ui.post("/permits", async (c) => {
  if (!sameOrigin(c)) return c.text("bad origin", 403);
  const d = makeDeps(c.env);
  const raw = await c.req.parseBody();
  const v: Record<string, string> = {};
  for (const [k, val] of Object.entries(raw)) if (typeof val === "string") v[k] = val.trim();
  const workEndAt = parseLocalWIB(v.workEndAt ?? "");
  const input: PermitInput = {
    location: (v.location ?? "").slice(0, 80),
    workType: (v.workType ?? "Lainnya").slice(0, 40),
    watcherName: (v.watcherName ?? "").slice(0, 60),
    watcherPhone: (v.watcherPhone ?? "").replace(/[\s-]/g, ""),
    supervisorName: (v.supervisorName ?? "").slice(0, 60),
    supervisorPhone: (v.supervisorPhone ?? "").replace(/[\s-]/g, ""),
    workEndAt: workEndAt ?? 0,
    watchMinutes: Number.parseInt(v.watchMinutes ?? "", 10),
    intervalMinutes: Number.parseInt(v.intervalMinutes ?? "", 10),
    consent: v.consent === "on",
  };
  const pre: string[] = [];
  if (!input.location || !input.watcherName || !input.supervisorName) pre.push("Lokasi dan nama wajib diisi.");
  if (workEndAt === null) pre.push("Jam selesai kerja tidak valid.");
  try {
    if (pre.length) throw new ValidationError(pre);
    const permit = await createPermit(d, input);
    return c.redirect(`/permits/${permit.id}`);
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    return c.html(
      <Layout title="Permit baru" authed>
        <h1>Permit fire watch baru</h1>
        <PermitForm values={v} issues={err.issues} demo={d.cfg.demoMode} />
      </Layout>,
      400,
    );
  }
});

async function loadPermit(c: C) {
  const d = makeDeps(c.env);
  const permit = await d.repo.getPermit(c.req.param("id") ?? "");
  if (!permit) return null;
  const [checks, turns, escalations, events] = await Promise.all([
    d.repo.listChecks(permit.id),
    d.repo.listTurns(permit.id),
    d.repo.listEscalations(permit.id),
    d.repo.listEvents(permit.id),
  ]);
  return { d, permit, checks, turns, escalations, events };
}

const CheckRow: FC<{ k: Check; turns: Turn[] }> = ({ k, turns }) => (
  <details class="check" open={["HAZARD", "NONCOMPLIANT", "IN_PROGRESS"].includes(k.status)}>
    <summary>
      <span>
        #{k.seq}
        {k.attempt > 1 ? ` (ulang ${k.attempt})` : ""} {k.kind === "FINAL" ? "· final" : ""}
      </span>
      <span class="muted small">
        jadwal {fmtTimeWIB(k.scheduled_at)}
        {k.ended_at ? ` · selesai ${fmtTimeWIB(k.ended_at)}` : ""}
        {k.answered_via ? ` · via ${k.answered_via === "DTMF" ? "tombol" : "suara"}` : ""}
      </span>
      <Badge s={k.status} />
    </summary>
    {turns.length ? (
      <ol class="turns">
        {turns.map((t) => (
          <li class={t.role}>
            <span class="who">{t.role === "agent" ? "Agent" : t.role === "watcher" ? "Watcher" : "Sistem"}</span>
            <span>
              {t.text ?? (t.dtmf ? `tekan ${t.dtmf}` : "")}
              {t.label ? <em class="muted"> → {t.label}</em> : null}
              {t.latency_ms != null ? <em class="muted"> ({t.latency_ms} ms)</em> : null}
            </span>
          </li>
        ))}
      </ol>
    ) : (
      <p class="muted small">Tidak ada percakapan.</p>
    )}
  </details>
);

const EscRow: FC<{ e: Escalation; canResolve: boolean; permitId: string }> = ({ e, canResolve, permitId }) => (
  <li class="row between">
    <span>
      {REASON[e.reason]} · {e.mode === "LIVE_BRIDGE" ? "sambung langsung" : "telepon alert"} ke {maskPhone(e.target_phone)} ·{" "}
      {fmtTimeWIB(e.created_at)}
      {e.attempt > 1 ? ` · percobaan ${e.attempt}` : ""}
    </span>
    <span class="row gap">
      <Badge s={e.ack_status} />
      {canResolve && ["PENDING", "NO_ACK"].includes(e.ack_status) ? (
        <form method="post" action={`/permits/${permitId}/escalations/${e.id}/resolve`}>
          <button type="submit" class="btn small ghost">Tandai ditangani</button>
        </form>
      ) : null}
    </span>
  </li>
);

ui.get("/permits/:id", async (c) => {
  const data = await loadPermit(c);
  if (!data) return c.notFound();
  const { d, permit: p, checks, turns, escalations } = data;
  const live = ["SCHEDULED", "ACTIVE", "ESCALATED"].includes(p.status);
  const tasks = live ? await schedulerStub(c.env, p.id).listTasks() : [];
  const nextTask = tasks.find((t) => t.type === "CHECK");
  return c.html(
    <Layout title={p.location} refresh={live ? 10 : undefined} authed>
      <a href="/" class="small">
        ← Semua permit
      </a>
      <div class="row between">
        <h1>{p.location}</h1>
        <Badge s={p.status} />
      </div>
      <PermitInfo p={p} />
      <div class="row gap wrap">
        {live && d.cfg.demoMode && nextTask ? (
          <form method="post" action={`/permits/${p.id}/check-now`}>
            <button type="submit" class="btn">Check sekarang</button>
          </form>
        ) : null}
        <a class="btn ghost" href={`/permits/${p.id}/report`}>
          Laporan
        </a>
        {live ? (
          <form method="post" action={`/permits/${p.id}/cancel`}>
            <button type="submit" class="btn ghost danger">Batalkan permit</button>
          </form>
        ) : null}
      </div>
      {live ? <p class="small">Check berikutnya: {nextTask ? `${fmtTimeWIB(nextTask.at)} WIB` : "—"}</p> : null}
      <h2>Eskalasi</h2>
      {escalations.length ? (
        <ul class="list">
          {escalations.map((e) => (
            <EscRow e={e} canResolve={live} permitId={p.id} />
          ))}
        </ul>
      ) : (
        <p class="muted small">Tidak ada.</p>
      )}
      <h2>Timeline check</h2>
      {checks.length ? (
        checks.map((k) => <CheckRow k={k} turns={turns.filter((t) => t.check_id === k.id)} />)
      ) : (
        <p class="muted small">Belum ada check yang berjalan.</p>
      )}
    </Layout>,
  );
});

const PermitInfo: FC<{ p: Permit }> = ({ p }) => {
  const sched = { workEndAt: p.work_end_at, watchMinutes: p.watch_minutes, intervalMinutes: p.interval_minutes };
  return (
    <dl class="info">
      <dt>Pekerjaan</dt>
      <dd>{p.work_type}</dd>
      <dt>Fire watcher</dt>
      <dd>
        {p.watcher_name} ({maskPhone(p.watcher_phone)})
      </dd>
      <dt>Supervisor</dt>
      <dd>
        {p.supervisor_name} ({maskPhone(p.supervisor_phone)})
      </dd>
      <dt>Hot work selesai</dt>
      <dd>{fmtDateTimeWIB(p.work_end_at)} WIB</dd>
      <dt>Pengawasan</dt>
      <dd>
        {p.watch_minutes} menit, sampai {fmtTimeWIB(watchEndAt(sched))} · interval {p.interval_minutes} menit ·{" "}
        {computeSchedule(sched).length} check
      </dd>
      <dt>Persetujuan watcher</dt>
      <dd>{fmtDateTimeWIB(p.consent_at)} WIB</dd>
    </dl>
  );
};

ui.get("/permits/:id/report", async (c) => {
  const data = await loadPermit(c);
  if (!data) return c.notFound();
  const { permit: p, checks, turns, escalations, events } = data;
  const count = (s: string) => checks.filter((k) => k.status === s).length;
  return c.html(
    <Layout title={`Laporan ${p.location}`} authed>
      <article class="report">
        <div class="row between">
          <h1>Laporan Fire Watch</h1>
          <span class="no-print small">
            <a href={`/permits/${p.id}`}>← Kembali</a> · gunakan menu browser “Cetak / Simpan PDF”
          </span>
        </div>
        <p class="small muted">
          ID {p.id} · dibuat {fmtDateTimeWIB(p.created_at)} WIB · status <Badge s={p.status} />
          {p.closed_at ? ` · ditutup ${fmtDateTimeWIB(p.closed_at)} WIB` : ""}
        </p>
        <h2>{p.location}</h2>
        <PermitInfo p={p} />
        <p>
          Ringkasan: {checks.length} panggilan · {count("SAFE")} aman · {count("HAZARD")} bahaya · {count("NONCOMPLIANT")} tidak
          sesuai · {count("NO_RESPONSE") + count("FAILED")} tidak terjawab · {escalations.length} eskalasi
        </p>
        <h2>Check</h2>
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Jadwal</th>
              <th>Selesai</th>
              <th>Hasil</th>
              <th>Via</th>
              <th>Jawaban watcher</th>
            </tr>
          </thead>
          <tbody>
            {checks.map((k) => (
              <tr>
                <td>
                  {k.seq}
                  {k.attempt > 1 ? `.${k.attempt}` : ""}
                  {k.kind === "FINAL" ? " F" : ""}
                </td>
                <td>{fmtTimeWIB(k.scheduled_at)}</td>
                <td>{k.ended_at ? fmtTimeWIB(k.ended_at) : "—"}</td>
                <td>{STATUS_LABEL[k.status]}</td>
                <td>{k.answered_via === "DTMF" ? "tombol" : k.answered_via === "SPEECH" ? "suara" : "—"}</td>
                <td class="small">
                  {turns
                    .filter((t) => t.check_id === k.id && t.role === "watcher")
                    .map((t) => t.text ?? `[${t.dtmf}]`)
                    .join(" / ")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <h2>Eskalasi</h2>
        {escalations.length ? (
          <table>
            <thead>
              <tr>
                <th>Jam</th>
                <th>Alasan</th>
                <th>Mode</th>
                <th>Target</th>
                <th>Status</th>
                <th>Dikonfirmasi</th>
              </tr>
            </thead>
            <tbody>
              {escalations.map((e) => (
                <tr>
                  <td>{fmtTimeWIB(e.created_at)}</td>
                  <td>{REASON[e.reason]}</td>
                  <td>
                    {e.mode === "LIVE_BRIDGE" ? "sambung langsung" : "telepon alert"}
                    {e.attempt > 1 ? ` (${e.attempt}x)` : ""}
                  </td>
                  <td>{maskPhone(e.target_phone)}</td>
                  <td>{STATUS_LABEL[e.ack_status]}</td>
                  <td>{e.acked_at ? fmtTimeWIB(e.acked_at) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p class="small">Tidak ada.</p>
        )}
        <h2>Transkrip</h2>
        {checks.filter((k) => turns.some((t) => t.check_id === k.id)).map((k) => (
          <section class="transcript">
            <h3>
              Check #{k.seq}
              {k.attempt > 1 ? ` (ulang ${k.attempt})` : ""} · {STATUS_LABEL[k.status]}
            </h3>
            <ol class="turns">
              {turns
                .filter((t) => t.check_id === k.id)
                .map((t) => (
                  <li class={t.role}>
                    <span class="who">
                      {fmtTimeWIB(t.created_at)} {t.role === "agent" ? "Agent" : t.role === "watcher" ? "Watcher" : "Sistem"}
                    </span>
                    <span>
                      {t.text ?? (t.dtmf ? `tekan ${t.dtmf}` : "")}
                      {t.label ? ` → ${t.label}` : ""}
                    </span>
                  </li>
                ))}
            </ol>
          </section>
        ))}
        <h2>Audit log</h2>
        <table class="small audit">
          <tbody>
            {events.map((e) => (
              <tr>
                <td>{fmtTimeWIB(e.created_at)}</td>
                <td>{e.type}</td>
                <td class="mono">{e.payload === "{}" ? "" : e.payload}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p class="small muted">Audit log bersifat append-only. Dibuat {fmtDateTimeWIB(Date.now())} WIB oleh FireWatch Line.</p>
      </article>
    </Layout>,
  );
});

ui.post("/permits/:id/check-now", async (c) => {
  if (!sameOrigin(c)) return c.text("bad origin", 403);
  const d = makeDeps(c.env);
  const id = c.req.param("id");
  if (d.cfg.demoMode) await schedulerStub(c.env, id).runNextNow();
  return c.redirect(`/permits/${id}`);
});

ui.post("/permits/:id/cancel", async (c) => {
  if (!sameOrigin(c)) return c.text("bad origin", 403);
  const id = c.req.param("id");
  await cancelPermit(makeDeps(c.env), id);
  return c.redirect(`/permits/${id}`);
});

ui.post("/permits/:id/escalations/:escId/resolve", async (c) => {
  if (!sameOrigin(c)) return c.text("bad origin", 403);
  const d = makeDeps(c.env);
  const esc = await d.repo.getEscalation(c.req.param("escId"));
  if (esc && esc.permit_id === c.req.param("id")) await ackEscalation(d, esc.id, "DASHBOARD");
  return c.redirect(`/permits/${c.req.param("id")}`);
});

export { isAuthed };
