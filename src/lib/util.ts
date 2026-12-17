/** Utilitas kecil tanpa dependensi: ID, waktu WIB, masking nomor, escaping. */

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000; // Indonesia (WIB) tidak memakai DST.

export function newId(prefix: string): string {
  const time = Date.now().toString(36).padStart(9, "0");
  const rand = new Uint8Array(10);
  crypto.getRandomValues(rand);
  const r = Array.from(rand, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 14);
  return `${prefix}_${time}${r}`;
}

/** "14.30" dalam WIB. */
export function fmtTimeWIB(ms: number): string {
  const d = new Date(ms + WIB_OFFSET_MS);
  return `${String(d.getUTCHours()).padStart(2, "0")}.${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** "17 Des 2026 14.30" dalam WIB. */
export function fmtDateTimeWIB(ms: number): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  const d = new Date(ms + WIB_OFFSET_MS);
  return `${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()} ${fmtTimeWIB(ms)}`;
}

/** "2026-12-17" dalam WIB, untuk counter harian. */
export function dayKeyWIB(ms: number): string {
  return new Date(ms + WIB_OFFSET_MS).toISOString().slice(0, 10);
}

/** Parse "2026-12-17T14:00" (input datetime-local) sebagai waktu WIB. */
export function parseLocalWIB(value: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m.map(Number) as [number, number, number, number, number, number];
  return Date.UTC(y, mo - 1, d, h, mi) - WIB_OFFSET_MS;
}

export function toLocalInputWIB(ms: number): string {
  return new Date(ms + WIB_OFFSET_MS).toISOString().slice(0, 16);
}

/** +6281234567890 → +62812****890 */
export function maskPhone(phone: string): string {
  if (phone.length < 9) return "****";
  return `${phone.slice(0, 6)}****${phone.slice(-3)}`;
}

export function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export const E164 = /^\+[1-9]\d{7,14}$/;
