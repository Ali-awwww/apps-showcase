-- Room tasks (2026-12-12, Ali): the room creator designates one
-- member as the task source (rooms.task_source_uid, NULL = feature
-- off). That member's messages that mention (@) other approved
-- members become one task per mentioned member; the assignee marks
-- each done/pending, and the creator + task source see the status
-- of every task. Text/names are snapshots of the source message so
-- the task stays readable even if the message is later edited.
ALTER TABLE rooms ADD COLUMN task_source_uid TEXT;

CREATE TABLE room_tasks (
  task_id       TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL,
  message_id    TEXT NOT NULL,
  source_uid    TEXT NOT NULL,
  source_name   TEXT NOT NULL,
  assignee_uid  TEXT NOT NULL,
  assignee_name TEXT NOT NULL,
  text          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending', -- pending | done
  created_at    INTEGER NOT NULL,
  done_at       INTEGER,                          -- epoch ms, NULL while pending
  updated_at    INTEGER NOT NULL,
  UNIQUE (room_id, message_id, assignee_uid)
);
CREATE INDEX idx_room_tasks_room_created ON room_tasks(room_id, created_at DESC);
CREATE INDEX idx_room_tasks_assignee ON room_tasks(room_id, assignee_uid, status);
