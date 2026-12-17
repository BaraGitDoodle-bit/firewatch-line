import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { Env } from "../env";
import { hmacSha256Base64Url, timingSafeEqual } from "../lib/crypto";

export const SESSION_COOKIE = "fw_admin";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/**
 * Cookie sesi = `<exp>.<HMAC(ADMIN_TOKEN, exp)>`. Token asli tidak pernah disimpan di browser,
 * dan sesi kedaluwarsa di server setelah 12 jam (tidak bergantung pada maxAge di browser).
 */
export async function sessionValue(env: Env, now = Date.now()): Promise<string> {
  const exp = now + SESSION_TTL_MS;
  return `${exp}.${await hmacSha256Base64Url(env.ADMIN_TOKEN, `fw-session-v2.${exp}`)}`;
}

export async function verifySession(env: Env, value: string | undefined, now = Date.now()): Promise<boolean> {
  if (!value) return false;
  const dot = value.indexOf(".");
  const exp = Number(value.slice(0, dot));
  if (dot < 1 || !Number.isFinite(exp) || exp < now || exp > now + SESSION_TTL_MS) return false;
  return timingSafeEqual(value.slice(dot + 1), await hmacSha256Base64Url(env.ADMIN_TOKEN, `fw-session-v2.${exp}`));
}

type AuthMethod = "bearer" | "cookie" | null;

async function authMethod(c: Context<{ Bindings: Env }>): Promise<AuthMethod> {
  const auth = c.req.header("Authorization");
  if (auth?.startsWith("Bearer ")) return timingSafeEqual(auth.slice(7), c.env.ADMIN_TOKEN) ? "bearer" : null;
  return (await verifySession(c.env, getCookie(c, SESSION_COOKIE))) ? "cookie" : null;
}

export async function isAuthed(c: Context<{ Bindings: Env }>): Promise<boolean> {
  return (await authMethod(c)) !== null;
}

/**
 * Cek CSRF untuk request yang mengubah data dan diautentikasi lewat cookie.
 * Origin kosong diterima (beberapa browser tidak mengirimnya untuk form same-origin; cookie SameSite=Strict
 * sudah mencegah pengiriman lintas situs). Origin "null" dan origin asing ditolak.
 */
export function sameOrigin(c: Context<{ Bindings: Env }>): boolean {
  const origin = c.req.header("Origin");
  if (!origin) return true;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  if (!originHost) return false;
  const allowed = new Set([new URL(c.req.url).host, new URL(c.env.PUBLIC_BASE_URL).host]);
  const host = c.req.header("Host");
  if (host) allowed.add(host);
  return allowed.has(originHost);
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export const requireApiAuth: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const method = await authMethod(c);
  if (!method) return c.json({ ok: false, error: "unauthorized" }, 401);
  if (method === "cookie" && !SAFE_METHODS.has(c.req.method) && !sameOrigin(c)) {
    return c.json({ ok: false, error: "bad_origin" }, 403);
  }
  await next();
};

export const requireUiAuth: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (!(await isAuthed(c))) return c.redirect("/login");
  await next();
};
