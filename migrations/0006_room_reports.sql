-- 0006_room_reports.sql — SPEC-LAUNCH-ITEM2 §4 شريحة 1
-- Message reports: a member reports a message; only the room creator
-- ever lists them. Reporter identity lives here (reporter_uid) but
-- the list endpoint never returns it — the creator sees the reporter
-- NAME only. Numbered 0006 on purpose: the parallel typing-indicator
-- cycle took 0005.
CREATE TABLE room_reports (
  report_id     TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL,
  message_id    TEXT NOT NULL,
  reporter_uid  TEXT NOT NULL,
  reporter_name TEXT NOT NULL,
  reason        TEXT NOT NULL,       -- spam | abuse | inappropriate | other
  details       TEXT,
  created_at    INTEGER NOT NULL
);
CREATE INDEX idx_reports_room_created ON room_reports(room_id, created_at);
CREATE INDEX idx_reports_room_message_reporter ON room_reports(room_id, message_id, reporter_uid);
