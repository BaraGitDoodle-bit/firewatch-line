export type PermitStatus = "SCHEDULED" | "ACTIVE" | "ESCALATED" | "CLOSED" | "CANCELLED";
export type CheckKind = "ROUTINE" | "FINAL";
export type CheckStatus =
  | "PENDING"
  | "CALLING"
  | "IN_PROGRESS"
  | "SAFE"
  | "HAZARD"
  | "NONCOMPLIANT"
  | "NO_RESPONSE"
  | "FAILED"
  | "SKIPPED";
export type AnsweredVia = "SPEECH" | "DTMF";
export type EscalationReason = "HAZARD" | "NO_RESPONSE" | "NONCOMPLIANT" | "CALL_FAILED";
export type EscalationMode = "LIVE_BRIDGE" | "ALERT_CALL";
export type AckStatus = "PENDING" | "ACKED" | "BRIDGED" | "NO_ACK" | "FAILED";

/** Pertanyaan yang sedang aktif dalam percakapan. */
export type Step = "Q_CONDITION" | "Q_PRESENCE" | "Q_FINAL_SWEEP";

export type Label = "SAFE" | "HAZARD" | "UNCLEAR" | "QUESTION" | "YES" | "NO";

/** Hasil akhir satu sesi percakapan. */
export type Outcome = "SAFE" | "HAZARD" | "NONCOMPLIANT" | "NO_RESPONSE" | "ERROR";

export interface Permit {
  id: string;
  location: string;
  work_type: string;
  watcher_name: string;
  watcher_phone: string;
  supervisor_name: string;
  supervisor_phone: string;
  work_end_at: number;
  watch_minutes: number;
  interval_minutes: number;
  consent_at: number;
  status: PermitStatus;
  created_at: number;
  closed_at: number | null;
}

export interface Check {
  id: string;
  permit_id: string;
  seq: number;
  kind: CheckKind;
  scheduled_at: number;
  attempt: number;
  call_sid: string | null;
  status: CheckStatus;
  answered_via: AnsweredVia | null;
  started_at: number | null;
  ended_at: number | null;
}

export interface Turn {
  id: string;
  check_id: string;
  role: "agent" | "watcher" | "system";
  step: string;
  text: string | null;
  dtmf: string | null;
  label: string | null;
  latency_ms: number | null;
  created_at: number;
}

export interface Escalation {
  id: string;
  permit_id: string;
  check_id: string | null;
  reason: EscalationReason;
  mode: EscalationMode;
  target_phone: string;
  call_sid: string | null;
  attempt: number;
  ack_status: AckStatus;
  created_at: number;
  acked_at: number | null;
}

export interface EventRow {
  id: string;
  permit_id: string;
  check_id: string | null;
  type: string;
  payload: string;
  created_at: number;
}
