// SPEC-D1 §8 + §11 — migration script tests: seeded Firestore fake ->
// copy into a local D1 (bun:sqlite shim) -> per-table counts, spot
// hashes, the «Ali teams» proof shape, orphan-roomSearch reporting,
// idempotent re-run, delta pass. No live Firestore, no live D1.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { D1ChatStore } from '../functions/api/_lib/d1-store';
import { createSqliteD1 } from '../functions/api/_lib/d1-sqlite-shim';
import {
  firestoreRestListAll,
  type FirestoreDoc,
} from '../functions/api/_lib/firestore-rest';
import {
  makeFakeFetch,
  newFakeDb,
  TEST_PROJECT,
  type FakeDb,
} from './helpers/chatapi-fake';
import {
  migrateCopy,
  migrateMeasure,
  migrateVerify,
  canonicalHash,
  PROOF_ROOM_ID,
  HARD_STOP_READS,
  type MigrationSource,
} from '../scripts/migrate-firestore-to-d1';

// F-QA2-1 (fix round D1-1.0.2): the local DB mirrors the migrated
// production schema — 0001 plus the 0002 messages_version column.
const SCHEMA = readFileSync(
  new URL('../migrations/0001_init.sql', import.meta.url),
  'utf8'
) + readFileSync(new URL('../migrations/0002_messages_version.sql', import.meta.url), 'utf8');
const NOW = new Date('2026-12-10T12:00:00.000Z');
const D = (iso: string) => new Date(iso);

function seedFirestore(db: FakeDb) {
  const put = (path: string, data: Record<string, unknown>) => {
    db.docs.set(path, data);
  };
  put('platformConfig/chatapi', {
    readApiEnabled: true,
    writeApiEnabled: true,
    webhooksEnabled: true,
    updatedAt: D('2026-12-10T11:00:00.000Z'),
  });
  put('platformConfig/developer', { uid: 'uid9' });
  put('users/uid1', {
    uid: 'uid1',
    username: 'alice',
    usernameLower: 'alice',
    displayName: 'Alice',
    isDeveloper: false,
    status: 'active',
    avatarType: 'icon',
    avatarIcon: 'star',
    roomProfileCompleted: true,
    createdAt: D('2026-12-01T10:00:00.000Z'),
    updatedAt: D('2026-12-10T09:00:00.000Z'),
  });
  put('users/uid2', {
    uid: 'uid2',
    username: 'bob',
    usernameLower: 'bob',
    displayName: 'Bob',
    isDeveloper: false,
    status: 'active',
    createdAt: D('2026-12-02T10:00:00.000Z'),
    updatedAt: D('2026-12-10T09:00:00.000Z'),
  });
  put('users/uid9', {
    uid: 'uid9',
    username: 'dev',
    usernameLower: 'dev',
    displayName: 'Dev',
    isDeveloper: true,
    status: 'active',
    createdAt: D('2026-12-01T10:00:00.000Z'),
    updatedAt: D('2026-12-10T09:00:00.000Z'),
  });
  const hash = (s: string) =>
    createHash('sha256').update(s).digest('hex');
  put(`usernames/${hash('alice')}`, {
    uid: 'uid1',
    username: 'alice',
    createdAt: D('2026-12-01T10:00:00.000Z'),
  });
  put(`usernames/${hash('bob')}`, {
    uid: 'uid2',
    username: 'bob',
    createdAt: D('2026-12-02T10:00:00.000Z'),
  });
  put('rooms/room1', {
    name: 'Room One',
    description: 'First room',
    code: '12345678',
    creatorToken: 'ct-room1',
    creatorUid: 'uid1',
    createdAt: D('2026-12-03T10:00:00.000Z'),
    updatedAt: D('2026-12-10T08:00:00.000Z'),
  });
  put('roomSearch/room1', { name: 'Room One', description: 'First room' });
  // Orphan roomSearch row: no rooms/{id} — must be flagged, not lost.
  put('roomSearch/orphan-room', { name: 'Lost Room' });
  put('rooms/room2', {
    name: 'Room Two',
    code: '87654321',
    creatorToken: 'ct-room2',
    creatorUid: 'uid2',
    createdAt: D('2026-12-04T10:00:00.000Z'),
    updatedAt: D('2026-12-10T08:00:00.000Z'),
  });
  put('rooms/room1/members/m1', {
    name: 'Alice',
    status: 'approved',
    roomCode: '12345678',
    isCreator: true,
    userId: 'uid1',
    avatarType: 'icon',
    avatarIcon: 'star',
    createdAt: D('2026-12-03T10:00:00.000Z'),
    updatedAt: D('2026-12-10T08:00:00.000Z'),
  });
  put('rooms/room1/members/m2', {
    name: 'Bob',
    status: 'approved',
    roomCode: '12345678',
    userId: 'uid2',
    avatarType: 'icon',
    avatarIcon: 'moon',
    createdAt: D('2026-12-03T11:00:00.000Z'),
    updatedAt: D('2026-12-10T08:00:00.000Z'),
  });
  put('rooms/room1/messages/msg1', {
    senderName: 'Alice',
    memberId: 'm1',
    senderUid: 'uid1',
    text: 'hello',
    ts: D('2026-12-10T10:00:00.000Z'),
    roomCode: '12345678',
  });
  put('rooms/room1/messages/msg2', {
    senderName: 'Bob',
    memberId: 'm2',
    senderUid: 'uid2',
    text: 'hi there',
    mentions: ['uid1'],
    ts: D('2026-12-10T10:01:00.000Z'),
    roomCode: '12345678',
  });
  put('rooms/room1/messages/msg3', {
    senderName: 'Alice',
    memberId: 'm1',
    senderUid: 'uid1',
    text: 'look',
    mediaType: 'image',
    mediaUrl: 'https://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/uuid-img.jpg',
    ts: D('2026-12-10T10:02:00.000Z'),
    roomCode: '12345678',
  });
  // Ts-less docs (S1): copied as ts=0 (schema NOT NULL) but never
  // surfaced by D1 reads — the Firestore orderBy contract excluded
  // them, and the D1 read queries must too.
  put('rooms/room1/messages/msg-nots', {
    senderName: 'Bob',
    memberId: 'm2',
    senderUid: 'uid2',
    text: 'no ts',
    roomCode: '12345678',
  });
  put('rooms/room1/decisions/req-nots', {
    memberId: 'm3',
    name: 'Carol',
    status: 'approved',
    uid: 'uid3',
    proofId: 'proof-1',
  });
  put('rooms/room1/memberHistory/h-nots', {
    memberId: 'm2',
    memberName: 'Bob',
    eventType: 'joined',
    roomCode: '12345678',
    proofId: 'proof-1',
  });
  put('rooms/room1/creatorProofs/proof-nots', {
    creatorToken: 'ct-room1',
    action: 'approve',
    targetId: 'req1',
  });
  put(`rooms/${PROOF_ROOM_ID}`, {
    name: 'Ali teams',
    code: '11111111',
    creatorToken: 'ct-proof',
    creatorUid: 'uid1',
    createdAt: D('2026-12-05T10:00:00.000Z'),
    updatedAt: D('2026-12-10T08:00:00.000Z'),
  });
  put(`rooms/${PROOF_ROOM_ID}/members/pm1`, {
    name: 'Alice',
    status: 'approved',
    roomCode: '11111111',
    isCreator: true,
    userId: 'uid1',
    createdAt: D('2026-12-05T10:00:00.000Z'),
    updatedAt: D('2026-12-10T08:00:00.000Z'),
  });
  put(`rooms/${PROOF_ROOM_ID}/members/pm2`, {
    name: 'Bob',
    status: 'approved',
    roomCode: '11111111',
    userId: 'uid2',
    createdAt: D('2026-12-05T10:00:00.000Z'),
    updatedAt: D('2026-12-10T08:00:00.000Z'),
  });
  put(`rooms/${PROOF_ROOM_ID}/messages/pmsg1`, {
    senderName: 'Alice',
    memberId: 'pm1',
    senderUid: 'uid1',
    text: 'proof one',
    ts: D('2026-12-10T09:00:00.000Z'),
    roomCode: '11111111',
  });
  put(`rooms/${PROOF_ROOM_ID}/messages/pmsg2`, {
    senderName: 'Bob',
    memberId: 'pm2',
    senderUid: 'uid2',
    text: 'proof two',
    ts: D('2026-12-10T09:01:00.000Z'),
    roomCode: '11111111',
  });
  put('rooms/room1/joinRequests/req1', {
    name: 'Carol',
    roomCode: '12345678',
    createdAt: D('2026-12-10T09:30:00.000Z'),
  });
  put('rooms/room1/decisions/req1', {
    memberId: 'm3',
    name: 'Carol',
    status: 'approved',
    uid: 'uid3',
    proofId: 'proof-1',
    ts: D('2026-12-10T09:35:00.000Z'),
  });
  put('rooms/room1/memberHistory/h1', {
    memberId: 'm2',
    memberName: 'Bob',
    eventType: 'joined',
    roomCode: '12345678',
    proofId: 'proof-1',
    ts: D('2026-12-10T09:35:00.000Z'),
  });
  put('rooms/room1/creatorProofs/proof-1', {
    creatorToken: 'ct-room1',
    action: 'approve',
    targetId: 'req1',
    ts: D('2026-12-10T09:35:00.000Z'),
  });
  put('rooms/room1/iconClaims/star', {
    memberId: 'm1',
    userId: 'uid1',
    createdAt: D('2026-12-10T08:00:00.000Z'),
  });
  put('rooms/room1/presence/m1', {
    uid: 'uid1',
    name: 'Alice',
    isCreator: true,
    isOnline: true,
    roomCode: '12345678',
    lastSeen: D('2026-12-10T11:59:00.000Z'),
  });
  put('users/uid1/rooms/room1', {
    roomId: 'room1',
    roomName: 'Room One',
    role: 'creator',
    roomCode: '12345678',
    creatorToken: 'ct-room1',
    memberId: 'm1',
    memberName: 'Alice',
    updatedAt: D('2026-12-10T08:00:00.000Z'),
  });
  put('users/uid2/rooms/room1', {
    roomId: 'room1',
    roomName: 'Room One',
    role: 'member',
    roomCode: '12345678',
    memberId: 'm2',
    memberName: 'Bob',
    updatedAt: D('2026-12-10T08:00:00.000Z'),
  });
  const tokenHash = hash('some-token-text');
  put(`botTokens/${tokenHash}`, {
    tokenId: 'tok1',
    uid: 'uid1',
    rooms: ['room1'],
    revoked: false,
    createdAt: D('2026-12-06T10:00:00.000Z'),
  });
  put('users/uid1/botTokens/tok1', {
    name: 'Agent token',
    rooms: ['room1'],
    tokenHash,
    revoked: false,
    createdAt: D('2026-12-06T10:00:00.000Z'),
  });
  put('users/uid1/webhooks/wh1', {
    url: 'https://example.com/hook',
    rooms: ['room1'],
    name: 'Hook One',
    enabled: true,
    status: 'active',
    consecutiveFailures: 0,
    createdAt: D('2026-12-07T10:00:00.000Z'),
  });
  put('webhookSecrets/wh1', {
    ownerUid: 'uid1',
    secret: 'whsec_TEST-SECRET-VALUE',
    secretHash: hash('whsec_TEST-SECRET-VALUE'),
    createdAt: D('2026-12-07T10:00:00.000Z'),
  });
  put('developerLogs/log1', {
    developerUid: 'uid9',
    developerUsername: 'dev',
    action: 'delete_room',
    targetType: 'room',
    targetId: 'room2',
    targetLabel: 'Room Two',
    details: 'removed by developer',
    ts: D('2026-12-09T10:00:00.000Z'),
  });
  put('developerLogs/log2', {
    developerUid: 'uid9',
    developerUsername: 'dev',
    action: 'dev-message-deleted',
    targetType: 'message',
    targetId: 'msg9',
    targetLabel: 'Bob',
    ts: D('2026-12-09T11:00:00.000Z'),
  });
}

function makeSource(db: FakeDb): MigrationSource {
  const fetchImpl = makeFakeFetch(db) as unknown as typeof fetch;
  return {
    list: (path: string) =>
      firestoreRestListAll(
        { fetchImpl, accessToken: 'test', projectId: TEST_PROJECT },
        path
      ),
  };
}

describe('migration script (SPEC-D1 §8)', () => {
  test('measure counts every collection and projects the budget', async () => {
    const db = newFakeDb();
    seedFirestore(db);
    const manifest = await migrateMeasure(makeSource(db));
    expect(manifest.totalDocs).toBe(39);
    expect(manifest.docsPerCollection['users']).toBe(3);
    expect(manifest.docsPerCollection['rooms/room1/messages']).toBe(4);
    expect(
      manifest.docsPerCollection[`rooms/${PROOF_ROOM_ID}/messages`]
    ).toBe(2);
    expect(manifest.projectedReads).toBe(2 * 39 + 500);
    expect(manifest.hardStop).toBe(false);
    expect(manifest.orphanSearchRows).toEqual(['orphan-room']);
    // S1: step 0 counts ts-less docs per ts-bearing subcollection.
    expect(manifest.tsLess).toEqual({
      messages: 1,
      memberHistory: 1,
      decisions: 1,
      creatorProofs: 1,
    });
  });

  test('copy fills every D1 table and the store reads it back', async () => {
    const db = newFakeDb();
    seedFirestore(db);
    const source = makeSource(db);
    const manifest = await migrateMeasure(source);
    const d1 = createSqliteD1(SCHEMA);
    const result = await migrateCopy(source, d1, { manifest });
    expect(result.copiedPerTable['users']).toBe(3);
    expect(result.copiedPerTable['room_messages']).toBe(6);
    // 3 real rooms + the orphan roomSearch row (copied, flagged).
    expect(result.copiedPerTable['rooms']).toBe(4);
    expect(result.orphanSearchRows).toEqual(['orphan-room']);
    const store = new D1ChatStore(d1);
    const room = await store.getRoom('room1');
    expect(room?.data.name).toBe('Room One');
    expect(room?.data.code).toBe('12345678');
    const user = await store.getUser('uid1');
    expect(user?.data.displayName).toBe('Alice');
    const msgs = await store.listRoomMessages('room1', 50);
    expect(msgs.map((m) => m.id).sort()).toEqual([
      'msg1',
      'msg2',
      'msg3',
    ]);
    // S1: the ts-less doc IS copied (ts=0 — the schema is NOT NULL)
    // but the D1 read queries exclude ts<=0 rows, so it can never
    // surface as a 1970 message.
    const { results: rawRows } = await d1
      .prepare('SELECT message_id AS id, ts FROM room_messages WHERE room_id = ?')
      .bind('room1')
      .all<{ id: string; ts: number }>();
    expect(rawRows.length).toBe(4);
    expect(rawRows.find((r) => r.id === 'msg-nots')?.ts).toBe(0);
    const token = await store.getBotTokenByHash(
      createHash('sha256').update('some-token-text').digest('hex')
    );
    expect(token?.data.tokenId).toBe('tok1');
    const secret = await store.getWebhookSecret('wh1');
    expect(secret?.data.ownerUid).toBe('uid1');
    const logs = await store.listDeveloperLogs(10);
    expect(logs.length).toBe(2);
  });

  test('verify passes: counts + spot hashes + Ali-teams proof', async () => {
    const db = newFakeDb();
    seedFirestore(db);
    const source = makeSource(db);
    const manifest = await migrateMeasure(source);
    const d1 = createSqliteD1(SCHEMA);
    await migrateCopy(source, d1, { manifest });
    const report = await migrateVerify(source, d1, manifest);
    expect(report.ok).toBe(true);
    expect(report.countMismatches).toEqual([]);
    expect(report.hashMismatches).toEqual([]);
    // S1: verify passes WITH the ts-less count reported (not silently).
    expect(report.tsLess).toEqual({
      messages: 1,
      memberHistory: 1,
      decisions: 1,
      creatorProofs: 1,
    });
    expect(report.proof.roomId).toBe(PROOF_ROOM_ID);
    expect(report.proof.messages).toBe(2);
    expect(report.proof.ok).toBe(true);
    // No secret ever lands in the report.
    expect(JSON.stringify(report)).not.toContain('whsec_TEST-SECRET-VALUE');
    expect(JSON.stringify(report)).not.toContain('some-token-text');
  });

  test('re-running the copy changes nothing (idempotent)', async () => {
    const db = newFakeDb();
    seedFirestore(db);
    const source = makeSource(db);
    const manifest = await migrateMeasure(source);
    const d1 = createSqliteD1(SCHEMA);
    await migrateCopy(source, d1, { manifest });
    const before = await migrateVerify(source, d1, manifest);
    expect(before.ok).toBe(true);
    const second = await migrateCopy(source, d1, { manifest });
    expect(second.copiedPerTable['room_messages']).toBe(6);
    const after = await migrateVerify(source, d1, manifest);
    expect(after.ok).toBe(true);
    const { results } = await d1
      .prepare('SELECT COUNT(*) AS n FROM room_messages')
      .all<{ n: number }>();
    expect(results[0].n).toBe(6);
  });

  test('delta pass copies only docs changed after the watermark', async () => {
    const db = newFakeDb();
    seedFirestore(db);
    const source = makeSource(db);
    const manifest = await migrateMeasure(source);
    const d1 = createSqliteD1(SCHEMA);
    await migrateCopy(source, d1, { manifest });
    const watermark = manifest.watermarkMs;
    // Change one message (newer ts) + add one + rename a room (newer updatedAt).
    db.docs.set('rooms/room1/messages/msg2', {
      senderName: 'Bob',
      memberId: 'm2',
      senderUid: 'uid2',
      text: 'hi there (edited)',
      mentions: ['uid1'],
      ts: new Date(watermark + 60_000),
      roomCode: '12345678',
    });
    db.docs.set('rooms/room1/messages/msg4', {
      senderName: 'Alice',
      memberId: 'm1',
      senderUid: 'uid1',
      text: 'new after watermark',
      ts: new Date(watermark + 120_000),
      roomCode: '12345678',
    });
    db.docs.set('rooms/room1', {
      name: 'Room One Renamed',
      description: 'First room',
      code: '12345678',
      creatorToken: 'ct-room1',
      creatorUid: 'uid1',
      createdAt: D('2026-12-03T10:00:00.000Z'),
      updatedAt: new Date(watermark + 30_000),
    });
    const delta = await migrateCopy(source, d1, { sinceMs: watermark });
    // Edited + new + the always-copied ts-less doc (no timestamp).
    expect(delta.copiedPerTable['room_messages']).toBe(3);
    // Renamed room1 + the timestamp-less orphan search row (docs with
    // no timestamp field are always re-copied — idempotent either way).
    expect(delta.copiedPerTable['rooms']).toBe(2);
    expect(delta.copiedPerTable['users'] ?? 0).toBe(0);
    const store = new D1ChatStore(d1);
    const msgs = await store.listRoomMessages('room1', 50);
    expect(msgs.find((m) => m.id === 'msg2')?.data.text).toBe(
      'hi there (edited)'
    );
    expect(msgs.find((m) => m.id === 'msg4')).not.toBe(undefined);
    expect((await store.getRoom('room1'))?.data.name).toBe(
      'Room One Renamed'
    );
  });

  test('measure hard-stops above 40K projected reads and copy refuses', async () => {
    const big: MigrationSource = {
      list: async (path: string) => {
        if (path === 'rooms') {
          return Array.from({ length: 20000 }, (_, i) => ({
            id: `r${i}`,
            data: { name: `R${i}` },
          }));
        }
        return [];
      },
    };
    const manifest = await migrateMeasure(big);
    expect(manifest.totalDocs).toBe(20000);
    expect(manifest.projectedReads).toBe(2 * 20000 + 500);
    expect(manifest.hardStop).toBe(true);
    const d1 = createSqliteD1(SCHEMA);
    await expect(migrateCopy(big, d1, { manifest })).rejects.toThrow(
      /hard stop/i
    );
  });

  test('canonicalHash is stable, key-order independent, and redacts secrets', () => {
    const a = canonicalHash({ id: 'x', data: { b: 1, a: 'v' } });
    const b = canonicalHash({ id: 'x', data: { a: 'v', b: 1 } });
    expect(a).toBe(b);
    const withSecret = canonicalHash({
      id: 'wh1',
      data: { secret: 'whsec_TEST-SECRET-VALUE', url: 'https://x' },
    });
    expect(withSecret).not.toContain('whsec_TEST-SECRET-VALUE');
    const redacted = canonicalHash({
      id: 'wh1',
      data: { secret: 'OTHER', url: 'https://x' },
    });
    expect(withSecret).toBe(redacted);
  });
});
