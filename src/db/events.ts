/**
 * Audit log append-only (SPEC §5). Satu-satunya jalan menulis ke tabel `events`.
 * Payload disanitasi: field sensitif dihapus, nomor HP disamarkan. Trigger SQL menolak UPDATE/DELETE.
 */
import { redact } from "../lib/log";
import { newId } from "../lib/util";

export type EventType =
  | "PERMIT_CREATED" | "PERMIT_ACTIVATED" | "PERMIT_CANCELLED" | "PERMIT_CLOSED" | "PERMIT_ESCALATED" | "PERMIT_RECOVERED"
  | "CHECK_SCHEDULED" | "CHECK_SKIPPED" | "CHECK_RESULT" | "RETRY_SCHEDULED" | "FINAL_DEFERRED"
  | "CALL_INITIATED" | "CALL_STATUS" | "SESSION_STARTED" | "WS_HANDSHAKE" | "WS_RECONNECT"
  | "UTTERANCE" | "DTMF" | "CLASSIFIED" | "LLM_FALLBACK" | "HAZARD_DETECTED" | "NO_RESPONSE"
  | "ESCALATION_CREATED" | "ESCALATION_DIAL_STARTED" | "ESCALATION_BRIDGED" | "ESCALATION_ACKED"
  | "ESCALATION_FAILED" | "ESCALATION_RETRY_SCHEDULED" | "ESCALATION_CALL_STATUS"
  | "ERROR";

export async function appendEvent(
  db: D1Database,
  permitId: string,
  type: EventType,
  payload: Record<string, unknown> = {},
  checkId?: string | null,
  now = Date.now(),
): Promise<void> {
  await db
    .prepare("INSERT INTO events (id, permit_id, check_id, type, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(newId("evt"), permitId, checkId ?? null, type, JSON.stringify(redact(payload)), now)
    .run();
}
