/** HMAC dan perbandingan constant-time memakai WebCrypto (tersedia di Workers dan Node). */

const enc = new TextEncoder();

function toBase64(buf: ArrayBuffer): string {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s);
}

function toBase64Url(buf: ArrayBuffer): string {
  return toBase64(buf).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(algo: "SHA-1" | "SHA-256", key: string, data: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: algo }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}

export async function hmacSha1Base64(key: string, data: string): Promise<string> {
  return toBase64(await hmac("SHA-1", key, data));
}

export async function hmacSha256Base64Url(key: string, data: string): Promise<string> {
  return toBase64Url(await hmac("SHA-256", key, data));
}

/** Bandingkan dua string tanpa bocor timing (panjang tetap bisa bocor, itu wajar untuk HMAC). */
export function timingSafeEqual(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length);
  for (let i = 0; i < len; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}
