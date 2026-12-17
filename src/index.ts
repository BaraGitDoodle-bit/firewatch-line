import { Hono } from "hono";
import type { Env } from "./env";
import { config } from "./env";
import { api } from "./routes/api";
import { requireApiAuth } from "./routes/auth";
import { twilio } from "./routes/twilio";
import { ui } from "./routes/ui";
import { log } from "./lib/log";

export { PermitScheduler } from "./do/permit-scheduler";
export { CallSession } from "./do/call-session";

const VERSION = "0.1.0";

const app = new Hono<{ Bindings: Env }>();

// Fail fast kalau secret wajib kosong / konfigurasi berbahaya (mis. sim di production).
app.use("*", async (c, next) => {
  try {
    config(c.env);
  } catch (err) {
    log.error("config error", { error: String(err) });
    return c.text("server misconfigured", 500);
  }
  await next();
});

// §10.4: hanya {ok, version}. Mode environment/telephony tidak diumumkan ke publik.
app.get("/health", (c) => c.json({ ok: true, version: VERSION }));

app.route("/twilio", twilio);
app.route("/api", api);

// Simulator: ambil antrian panggilan palsu. Hanya ada kalau TELEPHONY_MODE=sim.
app.get("/sim/calls", requireApiAuth, async (c) => {
  if (c.env.TELEPHONY_MODE !== "sim") return c.json({ ok: false, error: "not_found" }, 404);
  const rows = await c.env.DB.prepare("UPDATE sim_calls SET consumed = 1 WHERE consumed = 0 RETURNING *").all();
  return c.json({ ok: true, data: rows.results });
});

// Header keamanan untuk halaman UI.
app.use("*", async (c, next) => {
  await next();
  if (c.res.headers.get("Content-Type")?.startsWith("text/html")) {
    c.res.headers.set("Content-Security-Policy", "default-src 'self'; style-src 'self'; form-action 'self'; frame-ancestors 'none'");
    c.res.headers.set("X-Frame-Options", "DENY");
    c.res.headers.set("Referrer-Policy", "same-origin");
    c.res.headers.set("X-Content-Type-Options", "nosniff");
  }
});
app.route("/", ui);

app.notFound((c) =>
  c.req.path.startsWith("/api/") ? c.json({ ok: false, error: "not_found" }, 404) : c.text("Not found", 404),
);

app.onError((err, c) => {
  log.error("unhandled", { path: c.req.path, error: err instanceof Error ? err.message : String(err) });
  return c.req.path.startsWith("/twilio/")
    ? c.body('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>', 500, { "Content-Type": "text/xml" })
    : c.json({ ok: false, error: "internal_error" }, 500);
});

export default app;
