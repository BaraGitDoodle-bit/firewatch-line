-- FireWatch Line: skema inti. Waktu = epoch milidetik UTC.

CREATE TABLE permits (
  id                TEXT PRIMARY KEY,
  location          TEXT NOT NULL,
  work_type         TEXT NOT NULL,
  watcher_name      TEXT NOT NULL,
  watcher_phone     TEXT NOT NULL,
  supervisor_name   TEXT NOT NULL,
  supervisor_phone  TEXT NOT NULL,
  work_end_at       INTEGER NOT NULL,
  watch_minutes     INTEGER NOT NULL,
  interval_minutes  INTEGER NOT NULL,
  consent_at        INTEGER NOT NULL,
  status            TEXT NOT NULL CHECK (status IN
                      ('SCHEDULED','ACTIVE','ESCALATED','CLOSED','CANCELLED')),
  created_at        INTEGER NOT NULL,
  closed_at         INTEGER
);
CREATE INDEX idx_permits_status ON permits(status, created_at);

CREATE TABLE checks (
  id              TEXT PRIMARY KEY,
  permit_id       TEXT NOT NULL REFERENCES permits(id),
  seq             INTEGER NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('ROUTINE','FINAL')),
  scheduled_at    INTEGER NOT NULL,
  attempt         INTEGER NOT NULL DEFAULT 1,
  call_sid        TEXT,
  status          TEXT NOT NULL CHECK (status IN
                    ('PENDING','CALLING','IN_PROGRESS','SAFE','HAZARD',
                     'NONCOMPLIANT','NO_RESPONSE','FAILED','SKIPPED')),
  answered_via    TEXT CHECK (answered_via IN ('SPEECH','DTMF')),
  started_at      INTEGER,
  ended_at        INTEGER,
  UNIQUE (permit_id, seq, attempt)
);
CREATE INDEX idx_checks_permit ON checks(permit_id, seq);

CREATE TABLE turns (
  id          TEXT PRIMARY KEY,
  check_id    TEXT NOT NULL REFERENCES checks(id),
  role        TEXT NOT NULL CHECK (role IN ('agent','watcher','system')),
  step        TEXT NOT NULL,
  text        TEXT,
  dtmf        TEXT,
  label       TEXT,
  latency_ms  INTEGER,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_turns_check ON turns(check_id, created_at);

CREATE TABLE escalations (
  id            TEXT PRIMARY KEY,
  permit_id     TEXT NOT NULL REFERENCES permits(id),
  check_id      TEXT REFERENCES checks(id),
  reason        TEXT NOT NULL CHECK (reason IN
                  ('HAZARD','NO_RESPONSE','NONCOMPLIANT','CALL_FAILED')),
  mode          TEXT NOT NULL CHECK (mode IN ('LIVE_BRIDGE','ALERT_CALL')),
  target_phone  TEXT NOT NULL,
  call_sid      TEXT,
  attempt       INTEGER NOT NULL DEFAULT 1,
  ack_status    TEXT NOT NULL CHECK (ack_status IN
                  ('PENDING','ACKED','BRIDGED','NO_ACK','FAILED')),
  created_at    INTEGER NOT NULL,
  acked_at      INTEGER
);
CREATE INDEX idx_escalations_permit ON escalations(permit_id, created_at);

-- Append-only audit log. Kode aplikasi hanya melakukan INSERT.
CREATE TABLE events (
  id          TEXT PRIMARY KEY,
  permit_id   TEXT NOT NULL,
  check_id    TEXT,
  type        TEXT NOT NULL,
  payload     TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_events_permit ON events(permit_id, created_at);
CREATE INDEX idx_events_type ON events(type, created_at);

-- Tolak UPDATE/DELETE di level database juga.
CREATE TRIGGER events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
CREATE TRIGGER events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events is append-only'); END;
