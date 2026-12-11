// SPEC-D1-1.0.0 S1 (RED first) — the bun:sqlite D1 shim implements the
// Cloudflare D1 binding surface (prepare/bind/all/first/run/batch)
// over the real migration schema, so local dev + tests exercise real SQL
// with zero Cloudflare auth. Dev-only: never imported by functions/.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';

// F-QA2-1 (fix round D1-1.0.2): the local DB mirrors the migrated
// production schema — 0001 plus the 0002 messages_version column.
const SCHEMA = readFileSync(
  new URL('../migrations/0001_init.sql', import.meta.url),
  'utf-8'
) + readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf-8');

describe('d1-sqlite-shim', () => {
  test('applies the migration schema and round-trips a row', async () => {
    const d1 = createSqliteD1(SCHEMA);
    await d1
      .prepare(
        'INSERT INTO rooms (room_id, name, description, code, creator_token, creator_uid, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind('room1', 'Room One', 'desc', '12345678', 'tok1', 'uid1', 1000, 1000)
      .run();
    const row = await d1
      .prepare('SELECT room_id, name FROM rooms WHERE room_id = ?')
      .bind('room1')
      .first<{ room_id: string; name: string }>();
    expect(row?.name).toBe('Room One');
    const all = await d1
      .prepare('SELECT room_id FROM rooms ORDER BY room_id')
      .all<{ room_id: string }>();
    expect(all.results.map((r) => r.room_id)).toEqual(['room1']);
  });

  test('batch() is transactional: one failing statement rolls all back', async () => {
    const d1 = createSqliteD1(SCHEMA);
    const ok = d1
      .prepare('INSERT INTO users (uid, username, username_lower, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind('u1', 'Alice', 'alice', 'Alice', 1, 1);
    const dup = d1
      .prepare('INSERT INTO users (uid, username, username_lower, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind('u1', 'Alice', 'alice', 'Alice', 1, 1);
    let threw = false;
    try {
      await d1.batch([ok, dup]);
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
    const count = await d1
      .prepare('SELECT COUNT(*) AS n FROM users')
      .first<{ n: number }>();
    expect(count?.n).toBe(0);
  });

  test('UNIQUE(username_lower) is enforced by the schema', async () => {
    const d1 = createSqliteD1(SCHEMA);
    await d1
      .prepare('INSERT INTO users (uid, username, username_lower, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind('u1', 'Alice', 'alice', 'Alice', 1, 1)
      .run();
    let threw = false;
    try {
      await d1
        .prepare('INSERT INTO users (uid, username, username_lower, display_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind('u2', 'ALICE', 'alice', 'Alice', 1, 1)
        .run();
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
  });
});
