-- users: one row per account. Carries the profile, the developer flag,
-- suspension, avatar, single-session id (D7) and the username (unique).
CREATE TABLE users (
  uid            TEXT PRIMARY KEY,
  username       TEXT NOT NULL,
  username_lower TEXT NOT NULL UNIQUE,
  display_name   TEXT NOT NULL,
  is_developer   INTEGER NOT NULL DEFAULT 0,
  status         TEXT,              -- 'active' | 'suspended' | NULL (= active)
  avatar_type    TEXT,              -- 'icon' | 'image'
  avatar_icon    TEXT,
  avatar_url     TEXT,
  room_profile_completed INTEGER,
  active_session_id TEXT,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX idx_users_username_lower ON users(username_lower);

-- usernames: the public claim registry (hash -> uid). The hash is
-- sha256Hex(lowercased username), exactly as today. UNIQUE(uid) keeps
-- one claim per account (the Firestore transaction enforced this).
CREATE TABLE usernames (
  username_hash TEXT PRIMARY KEY,
  uid           TEXT NOT NULL UNIQUE,
  username      TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);
CREATE INDEX idx_usernames_uid ON usernames(uid);

-- user_rooms: the per-user room membership pointer (owner-writable shape
-- preserved; the server treats it as a pointer only — membership truth
-- is room_members + rooms.creator_uid, exactly as membership.ts legs).
CREATE TABLE user_rooms (
  uid          TEXT NOT NULL,
  room_id      TEXT NOT NULL,
  room_name    TEXT NOT NULL,
  role         TEXT NOT NULL,       -- creator|member|pending|rejected|removed
  room_code    TEXT NOT NULL,
  creator_token TEXT,
  member_id    TEXT,
  request_id   TEXT,
  member_name  TEXT NOT NULL,
  rank         TEXT,
  last_read_at INTEGER,             -- mention-badge marker (SPEC-CHATAPI F3)
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (uid, room_id)
);
CREATE INDEX idx_user_rooms_room ON user_rooms(room_id);
CREATE INDEX idx_user_rooms_uid_role ON user_rooms(uid, role);

-- rooms: the room doc. room_search is MERGED here (D5): name/description
-- are the searchable public fields; code/creator_token never leave the
-- server except to the creator. members_version bumps on any member
-- change (join/approve/remove/profile) so clients can poll cheaply (§7).
CREATE TABLE rooms (
  room_id         TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  description     TEXT,
  code            TEXT NOT NULL,
  creator_token   TEXT NOT NULL,
  creator_uid     TEXT,
  ranks           TEXT,              -- JSON array (kept, rarely used)
  proof_id        TEXT,
  members_version INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER
);
CREATE INDEX idx_rooms_code ON rooms(code);
CREATE INDEX idx_rooms_name ON rooms(name);
CREATE INDEX idx_rooms_created ON rooms(created_at DESC);

-- room_members: one row per member doc. status 'approved'|'removed'.
-- (room_id, user_id) serves the userId fallback leg; (room_id, room_code)
-- serves the client's roomCode-scoped member queries.
CREATE TABLE room_members (
  member_id     TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  rank          TEXT,
  status        TEXT NOT NULL,       -- approved | removed
  room_code     TEXT NOT NULL,
  pre_allowed   INTEGER,
  is_creator    INTEGER NOT NULL DEFAULT 0,
  user_id       TEXT,                -- NULL on unclaimed legacy docs (kept!)
  avatar_type   TEXT,
  avatar_icon   TEXT,
  avatar_url    TEXT,
  proof_id      TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX idx_members_room_status ON room_members(room_id, status);
CREATE INDEX idx_members_room_user ON room_members(room_id, user_id);
CREATE INDEX idx_members_room_code ON room_members(room_id, room_code);

-- room_messages: the hot table. (room_id, ts, message_id) serves the
-- read path exactly: range on ts, tiebreak on id, cursor = last id.
-- ts-less docs are EXCLUDED from reads (carried-over orderBy contract).
CREATE TABLE room_messages (
  message_id          TEXT PRIMARY KEY,
  room_id             TEXT NOT NULL,
  sender_name         TEXT NOT NULL,
  sender_rank         TEXT,
  member_id           TEXT NOT NULL,
  sender_uid          TEXT,
  sender_avatar_type  TEXT,
  sender_avatar_icon  TEXT,
  sender_avatar_url   TEXT,
  text                TEXT,
  media_type          TEXT,          -- image | video
  media_url           TEXT,
  media_thumb_url     TEXT,
  reply_to_message_id TEXT,
  edited              INTEGER,
  mentions            TEXT,          -- JSON array of uids, max 10
  via_api             INTEGER,
  ts                  INTEGER NOT NULL,
  room_code           TEXT NOT NULL
);
CREATE INDEX idx_messages_room_ts ON room_messages(room_id, ts, message_id);
CREATE INDEX idx_messages_room_sender ON room_messages(room_id, sender_uid);

-- join_requests: pending join asks. Decisions live in `decisions`.
CREATE TABLE join_requests (
  request_id     TEXT PRIMARY KEY,
  room_id        TEXT NOT NULL,
  name           TEXT NOT NULL,
  requested_rank TEXT,
  room_code      TEXT NOT NULL,
  uid            TEXT,
  avatar_type    TEXT,
  avatar_icon    TEXT,
  avatar_url     TEXT,
  created_at     INTEGER NOT NULL
);
CREATE INDEX idx_joinreq_room_created ON join_requests(room_id, created_at);

-- decisions: approve/reject outcomes, one row per request.
CREATE TABLE decisions (
  request_id TEXT PRIMARY KEY,
  room_id    TEXT NOT NULL,
  member_id  TEXT,
  name       TEXT NOT NULL,
  status     TEXT NOT NULL,          -- approved | rejected
  uid        TEXT NOT NULL,
  proof_id   TEXT NOT NULL,
  ts         INTEGER NOT NULL
);
CREATE INDEX idx_decisions_room_ts ON decisions(room_id, ts);

-- member_history: joined / rank_changed / removed events.
CREATE TABLE member_history (
  history_id    TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL,
  member_id     TEXT NOT NULL,
  member_name   TEXT NOT NULL,
  event_type    TEXT NOT NULL,       -- joined | rank_changed | removed
  rank          TEXT,
  previous_rank TEXT,
  room_code     TEXT NOT NULL,
  proof_id      TEXT NOT NULL,
  ts            INTEGER NOT NULL
);
CREATE INDEX idx_history_room_ts ON member_history(room_id, ts);

-- creator_proofs: creator-token action proofs (approve/reject/add/remove/
-- update_room_settings). proof_id 'initial_room_creation' appears as a
-- VALUE on members/history (D4: no FK, it need not have a row here).
CREATE TABLE creator_proofs (
  proof_id      TEXT PRIMARY KEY,
  room_id       TEXT NOT NULL,
  creator_token TEXT NOT NULL,
  action        TEXT NOT NULL,
  target_id     TEXT NOT NULL,
  ts            INTEGER NOT NULL
);
CREATE INDEX idx_proofs_room_ts ON creator_proofs(room_id, ts);

-- icon_claims: per-room unique avatar icons (doc id IS the icon id).
-- PRIMARY KEY (room_id, icon_id) makes the claim atomic.
CREATE TABLE icon_claims (
  room_id    TEXT NOT NULL,
  icon_id    TEXT NOT NULL,
  member_id  TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, icon_id)
);
CREATE INDEX idx_iconclaims_room_user ON icon_claims(room_id, user_id);

-- presence: ephemeral online state. UPSERT on heartbeat (D8).
-- Rows older than the 120 s timeout are treated offline by the reader;
-- a periodic cleanup deletes rows with last_seen older than 1 day.
CREATE TABLE presence (
  room_id     TEXT NOT NULL,
  member_id   TEXT NOT NULL,
  uid         TEXT NOT NULL,
  name        TEXT NOT NULL,
  rank        TEXT,
  is_creator  INTEGER NOT NULL DEFAULT 0,
  is_online   INTEGER NOT NULL DEFAULT 0,
  avatar_type TEXT,
  avatar_icon TEXT,
  avatar_url  TEXT,
  room_code   TEXT NOT NULL,
  last_seen   INTEGER NOT NULL,
  PRIMARY KEY (room_id, member_id)
);
CREATE INDEX idx_presence_room_seen ON presence(room_id, last_seen);

-- bot_tokens: server-side lookup by hash (verifyBotToken). rooms is JSON.
-- created_by/created_via are NULL for owner-created tokens.
CREATE TABLE bot_tokens (
  token_hash   TEXT PRIMARY KEY,
  token_id     TEXT NOT NULL UNIQUE,
  uid          TEXT NOT NULL,
  rooms        TEXT NOT NULL,         -- JSON array
  revoked      INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  created_by   TEXT,
  created_via  TEXT                  -- 'developer' | NULL
);
CREATE INDEX idx_bottokens_uid_created ON bot_tokens(uid, created_at);

-- user_bot_tokens: owner-visible metadata (list/revoke). Mirrors
-- bot_tokens; both rows are written/revoked in ONE batch() (D10).
CREATE TABLE user_bot_tokens (
  token_id     TEXT PRIMARY KEY,
  uid          TEXT NOT NULL,
  name         TEXT NOT NULL,
  rooms        TEXT NOT NULL,         -- JSON array
  token_hash   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked      INTEGER NOT NULL DEFAULT 0,
  created_by   TEXT,
  created_via  TEXT
);
CREATE INDEX idx_userbottokens_uid_created ON user_bot_tokens(uid, created_at);

-- webhooks: owner-visible webhook registrations.
CREATE TABLE webhooks (
  webhook_id           TEXT PRIMARY KEY,
  uid                  TEXT NOT NULL,
  url                  TEXT NOT NULL,
  rooms                TEXT NOT NULL, -- JSON array
  name                 TEXT NOT NULL,
  enabled              INTEGER NOT NULL DEFAULT 1,
  status               TEXT NOT NULL, -- active | paused
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_delivered_at    INTEGER,
  created_at           INTEGER NOT NULL
);
CREATE INDEX idx_webhooks_uid_created ON webhooks(uid, created_at);

-- webhook_secrets: server-only. Raw secret (D9) + hash + owner.
-- NEVER selected by any client-facing query; only the HMAC verify path
-- and the one-time creation response touch `secret`.
CREATE TABLE webhook_secrets (
  webhook_id TEXT PRIMARY KEY,
  owner_uid  TEXT NOT NULL,
  secret     TEXT NOT NULL,
  secret_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- developer_logs: canonical shape (D20). Developer-panel actions AND
-- dev-token audits both land here.
CREATE TABLE developer_logs (
  log_id             TEXT PRIMARY KEY,
  developer_uid      TEXT NOT NULL,
  developer_username TEXT NOT NULL,
  action             TEXT NOT NULL,
  target_type        TEXT NOT NULL,   -- room | message | user
  target_id          TEXT NOT NULL,
  target_label       TEXT NOT NULL,
  details            TEXT,
  ts                 INTEGER NOT NULL
);
CREATE INDEX idx_devlogs_ts ON developer_logs(ts DESC);
CREATE INDEX idx_devlogs_dev_ts ON developer_logs(developer_uid, ts DESC);

-- platform_config: one row per config doc, whole doc as JSON.
-- chatapi: {readApiEnabled, writeApiEnabled, webhooksEnabled}.
-- developer: {uid}. Missing row / missing flag = OFF (fail closed).
CREATE TABLE platform_config (
  config_id  TEXT PRIMARY KEY,        -- 'chatapi' | 'developer'
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
