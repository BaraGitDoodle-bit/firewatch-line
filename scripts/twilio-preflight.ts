/**
 * Preflight konfigurasi Twilio + Cloudflare, sepenuhnya offline (tidak memanggil Twilio, tidak ada biaya).
 * Memeriksa format var di wrangler.jsonc (env tertentu) dan secret di file dotenv, lalu mencetak URL yang
 * akan dipakai Twilio. Nilai secret TIDAK pernah dicetak, hanya panjang/format.
 *
 *   node scripts/twilio-preflight.ts --env staging --secrets .dev.vars.staging
 *   node scripts/twilio-preflight.ts --env local   --secrets .dev.vars        (mode sim)
 *
 * Exit code 1 kalau ada item FAIL.
 */
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i]!.replace(/^--/, ""), process.argv[i + 1] ?? "");
const envName = args.get("env") ?? "staging";
const secretsPath = args.get("secrets") ?? `.dev.vars.${envName}`;

/** Hapus komentar // dan /* *\/ di luar string (wrangler.jsonc). */
function stripJsonc(src: string): string {
  let out = "";
  let inStr = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    const nx = src[i + 1];
    if (inStr) {
      out += ch;
      if (ch === "\\") out += src[++i] ?? "";
      else if (ch === '"') inStr = false;
    } else if (ch === '"') {
      inStr = true;
      out += ch;
    } else if (ch === "/" && nx === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && nx === "*") {
      i += 2;
      while (i < src.length && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i++;
    } else out += ch;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

function parseDotenv(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  return Object.fromEntries(
    readFileSync(path, "utf8")
      .split("\n")
      .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
      .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
  );
}

const wrangler = JSON.parse(stripJsonc(readFileSync("wrangler.jsonc", "utf8")));
const scope = envName === "local" ? wrangler : wrangler.env?.[envName];
if (!scope) {
  console.error(`env '${envName}' tidak ada di wrangler.jsonc`);
  process.exit(1);
}
const vars: Record<string, string> = scope.vars ?? {};
const secrets = parseDotenv(secretsPath);
const isSim = vars.TELEPHONY_MODE === "sim";

type Status = "OK" | "FAIL" | "WARN" | "BARA";
const rows: [Status, string, string][] = [];
const check = (ok: boolean, item: string, detail: string, failAs: Status = "FAIL") => rows.push([ok ? "OK" : failAs, item, detail]);
const masked = (v: string | undefined) => (v ? `${v.length} karakter` : "kosong");
const placeholder = (v: string | undefined) => !v || /REPLACE|change-me|^0{8}-/i.test(v);

// ---- Cloudflare ----
const d1 = scope.d1_databases?.[0];
check(!!d1 && d1.binding === "DB", "D1 binding DB", d1 ? d1.database_name : "tidak ada");
check(envName === "local" || !placeholder(d1?.database_id), "D1 database_id", envName === "local" ? "lokal" : d1?.database_id ?? "-", "BARA");
const doNames = (scope.durable_objects?.bindings ?? []).map((b: { class_name: string }) => b.class_name).sort().join(",");
check(doNames === "CallSession,PermitScheduler", "Durable Objects", doNames || "tidak ada");

// ---- Var ----
const base = vars.PUBLIC_BASE_URL ?? "";
check(isSim || /^https:\/\/[^/]+$/.test(base), "PUBLIC_BASE_URL https tanpa path/slash", base || "kosong");
check(!placeholder(base), "PUBLIC_BASE_URL sudah diisi", base, "BARA");
check(isSim || /^\+[1-9]\d{7,14}$/.test(vars.TWILIO_FROM_NUMBER ?? ""), "TWILIO_FROM_NUMBER E.164", vars.TWILIO_FROM_NUMBER ?? "kosong", placeholder(vars.TWILIO_FROM_NUMBER) ? "BARA" : "FAIL");
check(vars.TELEPHONY_MODE === "twilio" || envName === "local", "TELEPHONY_MODE", vars.TELEPHONY_MODE ?? "kosong");
check(!(envName === "production" && (vars.TELEPHONY_MODE === "sim" || vars.LLM_MODE === "fail")), "mode tes dimatikan di production", `${vars.TELEPHONY_MODE}/${vars.LLM_MODE}`);
check((vars.ALLOWED_PREFIXES ?? "+62").split(",").every((p) => /^\+\d+$/.test(p.trim())), "ALLOWED_PREFIXES", vars.ALLOWED_PREFIXES ?? "+62 (default)");
check(Number(vars.MAX_CALLS_PER_DAY ?? 60) <= 60, "MAX_CALLS_PER_DAY ≤ 60 (budget)", vars.MAX_CALLS_PER_DAY ?? "60", "WARN");
check(vars.LLM_MODE !== "gemini" || vars.DEMO_MODE === "true", "Gemini hanya di DEMO_MODE", vars.LLM_MODE ?? "off");

// ---- Secret (format saja) ----
const s = secrets;
check(existsSync(secretsPath), `file secret ${secretsPath}`, existsSync(secretsPath) ? "ada" : "tidak ada", "BARA");
check((s.ADMIN_TOKEN ?? "").length >= 32 && !placeholder(s.ADMIN_TOKEN), "ADMIN_TOKEN ≥ 32, bukan contoh", masked(s.ADMIN_TOKEN), isSim ? "WARN" : "FAIL");
check((s.WS_TOKEN_SECRET ?? "").length >= 16 && !placeholder(s.WS_TOKEN_SECRET), "WS_TOKEN_SECRET ≥ 16, bukan contoh", masked(s.WS_TOKEN_SECRET), isSim ? "WARN" : "FAIL");
const real = (re: RegExp, v: string | undefined) => !!v && re.test(v);
check(isSim || real(/^AC[0-9a-f]{32}$/, s.TWILIO_ACCOUNT_SID), "TWILIO_ACCOUNT_SID AC + 32 hex", masked(s.TWILIO_ACCOUNT_SID), "BARA");
check(isSim || real(/^[0-9a-f]{32}$/, s.TWILIO_AUTH_TOKEN), "TWILIO_AUTH_TOKEN 32 hex", masked(s.TWILIO_AUTH_TOKEN), "BARA");
check(isSim || real(/^SK[0-9a-f]{32}$/, s.TWILIO_API_KEY_SID), "TWILIO_API_KEY_SID SK + 32 hex", masked(s.TWILIO_API_KEY_SID), "BARA");
check(isSim || (s.TWILIO_API_KEY_SECRET ?? "").length >= 32, "TWILIO_API_KEY_SECRET", masked(s.TWILIO_API_KEY_SECRET), "BARA");
check(vars.LLM_MODE !== "gemini" || !!s.GEMINI_API_KEY, "GEMINI_API_KEY (kalau LLM_MODE=gemini)", masked(s.GEMINI_API_KEY), "BARA");

console.log(`\nPreflight FireWatch Line — env: ${envName}, secret: ${secretsPath}${isSim ? " (mode simulator)" : ""}\n`);
for (const [st, item, detail] of rows) console.log(`${st.padEnd(4)} ${item.padEnd(42)} ${detail}`);

// ---- URL untuk Twilio ----
const wsBase = base.replace(/^https:/, "wss:").replace(/^http:/, "ws:");
console.log(`
URL yang dipakai Twilio (dibangun server per panggilan; tidak perlu diisi di Console kecuali "inbound"):
  TwiML check           POST ${base}/twilio/voice/check?checkId=<chk_…>
  Status callback check POST ${base}/twilio/status/check?checkId=<chk_…>
  ConversationRelay WS  GET  ${wsBase}/twilio/ws?checkId=<chk_…>&t=<token>
  Connect action        POST ${base}/twilio/connect-action?checkId=<chk_…>
  Dial action           POST ${base}/twilio/dial-action?escId=<esc_…>
  TwiML alert           POST ${base}/twilio/escalation/voice?escId=<esc_…>
  Gather alert          POST ${base}/twilio/escalation/gather?escId=<esc_…>
  Status callback alert POST ${base}/twilio/status/escalation?escId=<esc_…>
  Inbound (Console)     POST ${base}/twilio/voice/inbound   ← isi di nomor Twilio: "A call comes in"`);

// Contoh signature dengan token dummy: membuktikan algoritma tanpa memakai secret asli.
const demoUrl = `${base || "https://example.workers.dev"}/twilio/status/check?checkId=chk_demo`;
const demoSig = createHmac("sha1", "0".repeat(32)).update(`${demoUrl}CallStatuscompleted`).digest("base64");
console.log(`\nContoh X-Twilio-Signature (token dummy 000…0): ${demoSig}`);

const fails = rows.filter(([st]) => st === "FAIL").length;
const bara = rows.filter(([st]) => st === "BARA").length;
console.log(`\nRingkasan: ${rows.filter(([st]) => st === "OK").length} OK, ${fails} FAIL, ${bara} butuh akun/akses Bara, ${rows.filter(([st]) => st === "WARN").length} WARN`);
process.exit(fails ? 1 : 0);
