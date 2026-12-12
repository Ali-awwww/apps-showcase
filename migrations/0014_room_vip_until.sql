-- VIP auto-expiry (2026-12-12, Qannas suggestion, Ali ordered):
-- VIP returns to normal automatically 60 minutes after enabling.
-- vip_until is epoch ms; NULL = normal mode / no expiry stored.
ALTER TABLE rooms ADD COLUMN vip_until INTEGER;
-- Rooms already in VIP get a fresh 60 minutes from migration time,
-- so none stays in VIP forever.
UPDATE rooms SET vip_until = CAST(strftime('%s','now') AS INTEGER) * 1000 + 3600000 WHERE chat_mode = 'vip';
