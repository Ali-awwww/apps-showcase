-- 0004_push_subscriptions.sql — SPEC-NOTIF-1.1.0 §8
-- Web Push subscriptions, transport-neutral: endpoint + p256dh + auth + uid,
-- with an fcm_token column reserved for a later FCM upgrade (§3.4) — NULL in v1.
-- No Firestore rows ever; Firestore is an untouched archive.

CREATE TABLE push_subscriptions (
  endpoint     TEXT PRIMARY KEY,       -- push service endpoint (the device, in practice)
  uid          TEXT NOT NULL,          -- subscription owner (Firebase uid)
  p256dh       TEXT NOT NULL,          -- subscription ECDH public key (base64url)
  auth         TEXT NOT NULL,          -- subscription auth secret (base64url)
  fcm_token    TEXT,                   -- reserved for the FCM upgrade; NULL in v1
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX idx_push_subs_uid ON push_subscriptions(uid);

-- Per-room mute: one member's own decision, never the room creator's.
CREATE TABLE push_mutes (
  uid        TEXT NOT NULL,
  room_id    TEXT NOT NULL,
  muted      INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (uid, room_id)
);

-- Per-user master switch: a missing row means enabled (subscribing
-- itself means consent); a row with enabled=0 means stopped.
-- A standalone table — no new column on users.
CREATE TABLE push_settings (
  uid        TEXT PRIMARY KEY,
  enabled    INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
