-- Antrian panggilan untuk TELEPHONY_MODE=sim. Simulator mengambil panggilan dari sini
-- lalu memainkan peran Twilio (webhook + WebSocket ConversationRelay).
CREATE TABLE sim_calls (
  sid              TEXT PRIMARY KEY,
  to_number        TEXT NOT NULL,
  url              TEXT NOT NULL,
  status_callback  TEXT NOT NULL,
  consumed         INTEGER NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL
);

-- Penghitung harian: kuota LLM (free tier ~20 RPD) dan batas panggilan keluar.
CREATE TABLE usage_counters (
  day     TEXT NOT NULL,      -- YYYY-MM-DD (WIB)
  name    TEXT NOT NULL,      -- 'llm' | 'calls'
  count   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, name)
);
