// Room chat modes (0012): VIP read-all, creator-chosen speakers only.
import { describe, expect, test } from 'bun:test';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { handleSendMessage } from '../functions/api/_lib/room-messages';
import { updateRoomSettings } from '../functions/api/_lib/rooms-api';
import { TEST_ENV, guardDepsFor, makeFakeKv, newFakeDb } from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);

async function seed() {
  const db = newFakeDb();
  db.docs.set('platformConfig/chatapi', { readApiEnabled: true, writeApiEnabled: true, webhooksEnabled: true });
  db.docs.set('rooms/room1', { name: 'VIP', code: 'CODE1', creatorUid: 'uid1', chatMode: 'vip', vipSpeakers: ['uid2'], vipUntil: NOW + 3600000, createdAt: T0 });
  db.docs.set('rooms/room2', { name: 'Normal', code: 'CODE2', creatorUid: 'uid1', createdAt: T0 });
  const member = (room: string, id: string, uid: string, creator = false) =>
    db.docs.set(`rooms/${room}/members/${id}`, { name: uid, status: 'approved', userId: uid, roomCode: 'CODE1', isCreator: creator, createdAt: T0, updatedAt: T0 });
  member('room1', 'mem1', 'uid1', true);
  member('room1', 'mem2', 'uid2');
  member('room1', 'mem4', 'uid4');
  member('room1', 'mem9', 'uid9');
  member('room2', 'mem9b', 'uid9');
  for (const uid of ['uid2', 'uid4']) {
    const hash = await sha256Hex(`chat_tok-${uid}`);
    db.docs.set(`botTokens/${hash}`, { uid, tokenId: `tok-${uid}`, rooms: ['room1'], revoked: false, lastUsedAt: null });
  }
  return db;
}

describe('room VIP mode', () => {
  test('non-speaker rejected web + bot, speaker + creator allowed', async () => {
    const db = await seed(); const { kv } = makeFakeKv();
    const send = (auth: string, t: number) =>
      handleSendMessage(TEST_ENV, { roomId: 'room1', text: 'hi' }, auth, guardDepsFor(db, kv, NOW + t));
    expect((await send('Bearer id-uid9', 0)).status).toBe(403);
    expect((await send('Bearer chat_tok-uid4', 3000)).status).toBe(403);
    expect((await send('Bearer chat_tok-uid2', 6000)).status).toBe(201);
    expect((await send('Bearer id-uid1', 9000)).status).toBe(201);
  });
  test('normal mode unchanged', async () => {
    const db = await seed(); const { kv } = makeFakeKv();
    const r = await handleSendMessage(TEST_ENV, { roomId: 'room2', text: 'hi' }, 'Bearer id-uid9', guardDepsFor(db, kv, NOW));
    expect(r.status).toBe(201);
  });
  test('only creator switches mode', async () => {
    const db = await seed(); const { kv } = makeFakeKv();
    const bad = await updateRoomSettings(TEST_ENV, 'room1', { chatMode: 'normal' }, 'Bearer id-uid2', guardDepsFor(db, kv, NOW));
    expect(bad.status).toBe(403);
    const ok = await updateRoomSettings(TEST_ENV, 'room1', { chatMode: 'vip', vipSpeakers: ['uid4'] }, 'Bearer id-uid1', guardDepsFor(db, kv, NOW + 3000));
    expect(ok.status).toBe(200);
    const badSpeaker = await updateRoomSettings(TEST_ENV, 'room1', { vipSpeakers: ['uid7'] }, 'Bearer id-uid1', guardDepsFor(db, kv, NOW + 6000));
    expect(badSpeaker.status).toBe(400);
  });
});
