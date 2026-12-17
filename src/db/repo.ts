/** Akses D1. Semua query memakai prepare().bind(); tidak ada string concat untuk nilai. */
import type {
  AckStatus,
  AnsweredVia,
  Check,
  CheckKind,
  CheckStatus,
  Escalation,
  EscalationMode,
  EscalationReason,
  EventRow,
  Permit,
  PermitStatus,
  Turn,
} from "../domain/types";
import { dayKeyWIB, newId } from "../lib/util";
import { appendEvent, type EventType } from "./events";

export interface NewPermit {
  location: string;
  workType: string;
  watcherName: string;
  watcherPhone: string;
  supervisorName: string;
  supervisorPhone: string;
  workEndAt: number;
  watchMinutes: number;
  intervalMinutes: number;
}

export class Repo {
  constructor(readonly db: D1Database) {}

  // ---------- events (append-only) ----------
  event(permitId: string, type: EventType, payload: Record<string, unknown> = {}, checkId?: string | null) {
    return appendEvent(this.db, permitId, type, payload, checkId);
  }

  async listEvents(permitId: string): Promise<EventRow[]> {
    const r = await this.db
      .prepare("SELECT * FROM events WHERE permit_id = ? ORDER BY created_at, id")
      .bind(permitId)
      .all<EventRow>();
    return r.results;
  }

  // ---------- permits ----------
  async createPermit(p: NewPermit, now = Date.now()): Promise<Permit> {
    const permit: Permit = {
      id: newId("pmt"),
      location: p.location,
      work_type: p.workType,
      watcher_name: p.watcherName,
      watcher_phone: p.watcherPhone,
      supervisor_name: p.supervisorName,
      supervisor_phone: p.supervisorPhone,
      work_end_at: p.workEndAt,
      watch_minutes: p.watchMinutes,
      interval_minutes: p.intervalMinutes,
      consent_at: now,
      status: "SCHEDULED",
      created_at: now,
      closed_at: null,
    };
    await this.db
      .prepare(
        `INSERT INTO permits (id, location, work_type, watcher_name, watcher_phone, supervisor_name, supervisor_phone,
          work_end_at, watch_minutes, interval_minutes, consent_at, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        permit.id, permit.location, permit.work_type, permit.watcher_name, permit.watcher_phone,
        permit.supervisor_name, permit.supervisor_phone, permit.work_end_at, permit.watch_minutes,
        permit.interval_minutes, permit.consent_at, permit.status, permit.created_at,
      )
      .run();
    return permit;
  }

  getPermit(id: string) {
    return this.db.prepare("SELECT * FROM permits WHERE id = ?").bind(id).first<Permit>();
  }

  async listPermits(status?: PermitStatus): Promise<Permit[]> {
    const q = status
      ? this.db.prepare("SELECT * FROM permits WHERE status = ? ORDER BY created_at DESC LIMIT 100").bind(status)
      : this.db.prepare("SELECT * FROM permits ORDER BY created_at DESC LIMIT 100");
    return (await q.all<Permit>()).results;
  }

  async countActivePermits(): Promise<number> {
    const r = await this.db
      .prepare("SELECT COUNT(*) AS n FROM permits WHERE status IN ('SCHEDULED','ACTIVE','ESCALATED')")
      .first<{ n: number }>();
    return r?.n ?? 0;
  }

  /** Update status dengan guard `from` supaya transisi tidak mundur. Return true kalau baris berubah. */
  async setPermitStatus(id: string, to: PermitStatus, from: PermitStatus[]): Promise<boolean> {
    const placeholders = from.map(() => "?").join(",");
    const closedAt = to === "CLOSED" || to === "CANCELLED" ? Date.now() : null;
    const r = await this.db
      .prepare(
        `UPDATE permits SET status = ?, closed_at = COALESCE(?, closed_at) WHERE id = ? AND status IN (${placeholders})`,
      )
      .bind(to, closedAt, id, ...from)
      .run();
    return (r.meta.changes ?? 0) > 0;
  }

  // ---------- checks ----------
  async createCheck(c: { permitId: string; seq: number; kind: CheckKind; scheduledAt: number; attempt: number }): Promise<Check> {
    const check: Check = {
      id: newId("chk"),
      permit_id: c.permitId,
      seq: c.seq,
      kind: c.kind,
      scheduled_at: c.scheduledAt,
      attempt: c.attempt,
      call_sid: null,
      status: "PENDING",
      answered_via: null,
      started_at: null,
      ended_at: null,
    };
    await this.db
      .prepare(
        "INSERT INTO checks (id, permit_id, seq, kind, scheduled_at, attempt, status) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(check.id, check.permit_id, check.seq, check.kind, check.scheduled_at, check.attempt, check.status)
      .run();
    return check;
  }

  getCheck(id: string) {
    return this.db.prepare("SELECT * FROM checks WHERE id = ?").bind(id).first<Check>();
  }

  async listChecks(permitId: string): Promise<Check[]> {
    return (
      await this.db.prepare("SELECT * FROM checks WHERE permit_id = ? ORDER BY seq, attempt").bind(permitId).all<Check>()
    ).results;
  }

  async maxSeq(permitId: string): Promise<number> {
    const r = await this.db.prepare("SELECT MAX(seq) AS m FROM checks WHERE permit_id = ?").bind(permitId).first<{ m: number | null }>();
    return r?.m ?? 0;
  }

  /** Tandai FAILED check live yang dimulai/dijadwalkan sebelum `olderThan`. Return check yang diubah. */
  async expireStaleChecks(permitId: string, exceptCheckId: string, olderThan: number, now: number): Promise<Check[]> {
    const r = await this.db
      .prepare(
        `UPDATE checks SET status = 'FAILED', ended_at = ?
         WHERE permit_id = ? AND id != ? AND status IN ('PENDING','CALLING','IN_PROGRESS')
           AND COALESCE(started_at, scheduled_at) < ?
         RETURNING *`,
      )
      .bind(now, permitId, exceptCheckId, olderThan)
      .all<Check>();
    return r.results;
  }

  async hasLiveCheckExcept(permitId: string, exceptCheckId: string): Promise<boolean> {
    const r = await this.db
      .prepare(
        "SELECT 1 AS x FROM checks WHERE permit_id = ? AND id != ? AND status IN ('PENDING','CALLING','IN_PROGRESS') LIMIT 1",
      )
      .bind(permitId, exceptCheckId)
      .first();
    return !!r;
  }

  async lastSafeCheck(permitId: string): Promise<Check | null> {
    return this.db
      .prepare("SELECT * FROM checks WHERE permit_id = ? AND status = 'SAFE' ORDER BY ended_at DESC LIMIT 1")
      .bind(permitId)
      .first<Check>();
  }

  /** Transisi status check yang idempoten: hanya berubah kalau status sekarang ada di `from`. */
  async transitionCheck(
    id: string,
    to: CheckStatus,
    from: CheckStatus[],
    extra: { callSid?: string; answeredVia?: AnsweredVia; startedAt?: number; endedAt?: number } = {},
  ): Promise<boolean> {
    const placeholders = from.map(() => "?").join(",");
    const r = await this.db
      .prepare(
        `UPDATE checks SET status = ?,
           call_sid = COALESCE(?, call_sid),
           answered_via = COALESCE(?, answered_via),
           started_at = COALESCE(?, started_at),
           ended_at = COALESCE(?, ended_at)
         WHERE id = ? AND status IN (${placeholders})`,
      )
      .bind(to, extra.callSid ?? null, extra.answeredVia ?? null, extra.startedAt ?? null, extra.endedAt ?? null, id, ...from)
      .run();
    return (r.meta.changes ?? 0) > 0;
  }

  // ---------- turns ----------
  async addTurn(t: Omit<Turn, "id" | "created_at">) {
    await this.db
      .prepare(
        "INSERT INTO turns (id, check_id, role, step, text, dtmf, label, latency_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(newId("trn"), t.check_id, t.role, t.step, t.text, t.dtmf, t.label, t.latency_ms, Date.now())
      .run();
  }

  async listTurns(permitId: string): Promise<Turn[]> {
    return (
      await this.db
        .prepare(
          "SELECT t.* FROM turns t JOIN checks c ON c.id = t.check_id WHERE c.permit_id = ? ORDER BY t.created_at, t.id",
        )
        .bind(permitId)
        .all<Turn>()
    ).results;
  }

  // ---------- escalations ----------
  async createEscalation(e: {
    permitId: string;
    checkId: string | null;
    reason: EscalationReason;
    mode: EscalationMode;
    targetPhone: string;
  }): Promise<Escalation> {
    const esc: Escalation = {
      id: newId("esc"),
      permit_id: e.permitId,
      check_id: e.checkId,
      reason: e.reason,
      mode: e.mode,
      target_phone: e.targetPhone,
      call_sid: null,
      attempt: 1,
      ack_status: "PENDING",
      created_at: Date.now(),
      acked_at: null,
    };
    await this.db
      .prepare(
        `INSERT INTO escalations (id, permit_id, check_id, reason, mode, target_phone, attempt, ack_status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(esc.id, esc.permit_id, esc.check_id, esc.reason, esc.mode, esc.target_phone, esc.attempt, esc.ack_status, esc.created_at)
      .run();
    return esc;
  }

  getEscalation(id: string) {
    return this.db.prepare("SELECT * FROM escalations WHERE id = ?").bind(id).first<Escalation>();
  }

  async listEscalations(permitId: string): Promise<Escalation[]> {
    return (
      await this.db.prepare("SELECT * FROM escalations WHERE permit_id = ? ORDER BY created_at").bind(permitId).all<Escalation>()
    ).results;
  }

  async listEscalationsForCheck(checkId: string): Promise<Escalation[]> {
    return (
      await this.db.prepare("SELECT * FROM escalations WHERE check_id = ? ORDER BY created_at").bind(checkId).all<Escalation>()
    ).results;
  }

  /** Klaim hasil panggilan alert sekali saja: kosongkan call_sid kalau masih sama (compare-and-set). */
  async releaseEscalationCall(escId: string, callSid: string): Promise<boolean> {
    const r = await this.db
      .prepare("UPDATE escalations SET call_sid = NULL WHERE id = ? AND call_sid = ? AND ack_status = 'PENDING'")
      .bind(escId, callSid)
      .run();
    return (r.meta.changes ?? 0) > 0;
  }

  async openEscalationCount(permitId: string): Promise<number> {
    const r = await this.db
      .prepare("SELECT COUNT(*) AS n FROM escalations WHERE permit_id = ? AND ack_status IN ('PENDING','NO_ACK')")
      .bind(permitId)
      .first<{ n: number }>();
    return r?.n ?? 0;
  }

  async updateEscalation(
    id: string,
    to: AckStatus,
    from: AckStatus[],
    extra: { callSid?: string; attempt?: number } = {},
  ): Promise<boolean> {
    const placeholders = from.map(() => "?").join(",");
    const ackedAt = to === "ACKED" || to === "BRIDGED" ? Date.now() : null;
    const r = await this.db
      .prepare(
        `UPDATE escalations SET ack_status = ?, call_sid = COALESCE(?, call_sid), attempt = COALESCE(?, attempt),
           acked_at = COALESCE(?, acked_at)
         WHERE id = ? AND ack_status IN (${placeholders})`,
      )
      .bind(to, extra.callSid ?? null, extra.attempt ?? null, ackedAt, id, ...from)
      .run();
    return (r.meta.changes ?? 0) > 0;
  }

  // ---------- rate limit login (5 gagal / 10 menit per IP, §11) ----------
  private loginKey(ipHash: string, now: number) {
    return { day: `login-${Math.floor(now / 600_000)}`, name: ipHash };
  }

  async loginFailures(ipHash: string, now = Date.now()): Promise<number> {
    const k = this.loginKey(ipHash, now);
    const r = await this.db
      .prepare("SELECT count FROM usage_counters WHERE day = ? AND name = ?")
      .bind(k.day, k.name)
      .first<{ count: number }>();
    return r?.count ?? 0;
  }

  async recordLoginFailure(ipHash: string, now = Date.now()): Promise<void> {
    const k = this.loginKey(ipHash, now);
    await this.db
      .prepare(
        "INSERT INTO usage_counters (day, name, count) VALUES (?, ?, 1) ON CONFLICT(day, name) DO UPDATE SET count = count + 1",
      )
      .bind(k.day, k.name)
      .run();
  }

  // ---------- counters ----------
  /** Naikkan counter harian; return true kalau masih di bawah limit (dan sudah dinaikkan). */
  async takeDaily(name: "llm" | "calls", limit: number, now = Date.now()): Promise<boolean> {
    const day = dayKeyWIB(now);
    const r = await this.db
      .prepare(
        `INSERT INTO usage_counters (day, name, count) VALUES (?, ?, 1)
         ON CONFLICT(day, name) DO UPDATE SET count = count + 1 WHERE count < ?
         RETURNING count`,
      )
      .bind(day, name, limit)
      .first<{ count: number }>();
    return !!r && r.count <= limit;
  }
}
