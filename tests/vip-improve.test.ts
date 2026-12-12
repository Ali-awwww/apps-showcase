// VIP improvements (0014): speaker names visible, 60-minute
// auto-expiry back to normal, explicit Arabic API denial.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { handleSendMessage, isVipActive, VIP_DURATION_MS } from '../functions/api/_lib/room-messages';
import { updateRoomSettings } from '../functions/api/_lib/rooms-api';
import { TEST_ENV, guardDepsFor, makeFakeKv, newFakeDb } from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);
const bot = (uid: string) => 'Bearer chat_' + 'tok-' + uid;

async function seed(vipUntil: number | null) {
  const db = newFakeDb();
  db.docs.set('platformConfig/chatapi', { readApiEnabled: true, writeApiEnabled: true, webhooksEnabled: true });
  db.docs.set('rooms/room1', { name: 'VIP', code: 'CODE1', creatorUid: 'uid1', chatMode: 'vip', vipSpeakers: ['uid2'], vipUntil, createdAt: T0 });
  const member = (id: string, uid: string, name: string, creator = false) =>
    db.docs.set(`rooms/room1/members/${id}`, { name, status: 'approved', userId: uid, roomCode: 'CODE1', isCreator: creator, createdAt: T0, updatedAt: T0 });
  member('mem1', 'uid1', 'Ali', true);
  member('mem2', 'uid2', 'Muadh');
  member('mem4', 'uid4', 'Frame');
  for (const uid of ['uid2', 'uid4']) {
    const hash = await sha256Hex('chat_' + 'tok-' + uid);
    db.docs.set(`botTokens/${hash}`, { uid, tokenId: `tok-${uid}`, rooms: ['room1'], revoked: false, lastUsedAt: null });
  }
  return db;
}

describe('VIP improvements', () => {
  test('active VIP denial names speakers and minutes left', async () => {
    const db = await seed(NOW + 30 * 60000); const { kv } = makeFakeKv();
    const r: any = await handleSendMessage(TEST_ENV, { roomId: 'room1', text: 'hi' }, bot('uid4'), guardDepsFor(db, kv, NOW));
    expect(r.status).toBe(403);
    const msg = JSON.stringify(r.payload ?? r.body ?? r);
    expect(msg).toContain('رفض الإرسال');
    expect(msg).toContain('Muadh');
    expect(msg).toContain('30 دقيقة');
  });
  test('expired VIP is normal again: non-speaker may send', async () => {
    const db = await seed(NOW - 1000); const { kv } = makeFakeKv();
    expect(isVipActive({ chatMode: 'vip', vipUntil: NOW - 1000 }, NOW)).toBe(false);
    const r = await handleSendMessage(TEST_ENV, { roomId: 'room1', text: 'hi' }, bot('uid4'), guardDepsFor(db, kv, NOW));
    expect(r.status).toBe(201);
  });
  test('enabling VIP sets vipUntil +60m; speaker change keeps it; normal clears', async () => {
    const db = await seed(NOW - 1000); const { kv } = makeFakeKv();
    const on: any = await updateRoomSettings(TEST_ENV, 'room1', { chatMode: 'vip', vipSpeakers: ['uid2'] }, 'Bearer id-uid1', guardDepsFor(db, kv, NOW));
    expect(on.status).toBe(200);
    expect(on.payload.vipUntil).toBe(new Date(NOW + VIP_DURATION_MS).toISOString());
    const change: any = await updateRoomSettings(TEST_ENV, 'room1', { chatMode: 'vip', vipSpeakers: ['uid2', 'uid4'] }, 'Bearer id-uid1', guardDepsFor(db, kv, NOW + 10 * 60000));
    expect(change.payload.vipUntil).toBe(new Date(NOW + VIP_DURATION_MS).toISOString());
    const off: any = await updateRoomSettings(TEST_ENV, 'room1', { chatMode: 'normal', vipSpeakers: [] }, 'Bearer id-uid1', guardDepsFor(db, kv, NOW + 11 * 60000));
    expect(off.payload.vipUntil).toBeNull();
  });
  test('null expiry is not permanent VIP; speaker-only patch after expiry stays normal', async () => {
    expect(isVipActive({ chatMode: 'vip', vipUntil: null }, NOW)).toBe(false);
    const db = await seed(NOW - 1000); const { kv } = makeFakeKv();
    const r: any = await updateRoomSettings(TEST_ENV, 'room1', { vipSpeakers: ['uid4'] }, 'Bearer id-uid1', guardDepsFor(db, kv, NOW));
    expect(r.status).toBe(200);
    expect(r.payload.chatMode).toBe('normal');
    expect(r.payload.vipUntil).toBeNull();
    const send = await handleSendMessage(TEST_ENV, { roomId: 'room1', text: 'hi' }, bot('uid2'), guardDepsFor(db, kv, NOW));
    expect(send.status).toBe(201);
  });
  test('header banner shows speaker names + remaining; migration 0014', () => {
    const room = readFileSync('src/pages/RoomPage.tsx', 'utf-8');
    expect(room).toContain('المتكلمون: {vipSpeakerNames');
    expect(room).toContain('ينتهي بعد ${vipRemainingMin} دقيقة');
    const mig = readFileSync('migrations/0014_room_vip_until.sql', 'utf-8');
    expect(mig).toContain('ADD COLUMN vip_until INTEGER');
  });
});
