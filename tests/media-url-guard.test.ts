// SPEC-MEDIAURL-1.0.0 — room media URLs are pinned to the platform
// storage bucket (host + public room-media path) on write, on server
// read, and on client render. A foreign https URL must never make a
// viewer's browser load media from a member's own server.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import { sanitizeRoomMediaUrl } from '../functions/api/_lib/room-media';
import {
  fetchRoomMessagesPage,
  handleSendMessage,
} from '../functions/api/_lib/room-messages';
import { RoomMessageMedia } from '../src/components/RoomMessageMedia';
import { sanitizeRoomMediaUrl as clientSanitizeRoomMediaUrl } from '../src/lib/media';
import { extractMessageMediaFields } from '../src/services/rooms';
import {
  TEST_ENV,
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);
const TOK1 = 'chat_tok-uid1';
const HOST = 'https://rfielbpyvgcpqqebmtgd.supabase.co';
const PREFIX = `${HOST}/storage/v1/object/public/room-media`;
const GOOD_IMG = `${PREFIX}/room1/uuid-pic.jpg`;
const GOOD_VID = `${PREFIX}/room1/uuid-vid.mp4`;
const GOOD_THUMB = `${PREFIX}/room1/uuid-thumb.jpg`;

async function seedWorld() {
  const db: FakeDb = newFakeDb();
  db.docs.set('platformConfig/chatapi', {
    readApiEnabled: true,
    webhooksEnabled: true,
    writeApiEnabled: true,
  });
  db.docs.set('rooms/room1', {
    name: 'غرفة الاختبار',
    code: 'CODE1',
    creatorUid: 'uid1',
    createdAt: T0,
  });
  db.docs.set('rooms/room1/members/mem1', {
    name: 'معاذ',
    status: 'approved',
    userId: 'uid1',
    roomCode: 'CODE1',
    isCreator: true,
    createdAt: T0,
    updatedAt: T0,
  });
  db.docs.set('users/uid1/rooms/room1', {
    roomId: 'room1',
    memberId: 'mem1',
    memberName: 'معاذ',
    roomCode: 'CODE1',
    updatedAt: T0,
  });
  db.docs.set('users/uid1', { username: 'muadh', status: 'active' });
  const hash = await sha256Hex(TOK1);
  db.docs.set(`botTokens/${hash}`, {
    uid: 'uid1',
    tokenId: 'tok-uid1',
    rooms: ['room1'],
    revoked: false,
    lastUsedAt: null,
  });
  const fake = makeFakeKv();
  return { db, ...fake };
}

type World = Awaited<ReturnType<typeof seedWorld>>;

function depsFor(world: World, nowMs: number) {
  return {
    ...guardDepsFor(world.db, world.kv, nowMs),
    deliverFetch: (async () => ({ status: 200 })) as unknown as typeof fetch,
    sleep: async () => {},
  } as any;
}

describe('SPEC-MEDIAURL — sanitizeRoomMediaUrl (server unit)', () => {
  test('accepts a platform storage URL; env override moves the origin', () => {
    expect(sanitizeRoomMediaUrl({}, GOOD_IMG)).toBe(GOOD_IMG);
    expect(sanitizeRoomMediaUrl(undefined, GOOD_VID)).toBe(GOOD_VID);
    const env = { SUPABASE_URL: 'https://proj.supabase.co/' };
    expect(
      sanitizeRoomMediaUrl(
        env,
        'https://proj.supabase.co/storage/v1/object/public/room-media/room1/a.jpg'
      )
    ).toBe(
      'https://proj.supabase.co/storage/v1/object/public/room-media/room1/a.jpg'
    );
    // With an override set, the default host is no longer the origin.
    expect(sanitizeRoomMediaUrl(env, GOOD_IMG)).toBeUndefined();
    // No anon key is required for validation.
    expect(
      sanitizeRoomMediaUrl({ SUPABASE_URL: 'https://proj.supabase.co' }, GOOD_IMG)
    ).toBeUndefined();
  });

  test('rejects foreign host, other bucket, http, credentials, traversal', () => {
    const bad = [
      'https://evil.example.com/pic.jpg',
      'https://example.supabase.co/storage/v1/object/public/room-media/room1/a.jpg',
      `${HOST}/storage/v1/object/public/other-bucket/room1/a.jpg`,
      `${HOST}/storage/v1/object/room-media/room1/a.jpg`,
      `http://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/a.jpg`,
      `https://user:pass@rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/a.jpg`,
      `${PREFIX}/`,
      `${PREFIX}/room1/..%2fsecret.jpg`,
      `${PREFIX}/room1/%2e%2e%2fsecret.jpg`,
      `${PREFIX}/../other-bucket/a.jpg`,
      'javascript:alert(1)',
      '',
      'not a url',
      `${GOOD_IMG} `,
      // (trailing space is trimmed and accepted — covered below)
    ];
    for (const url of bad.slice(0, -1)) {
      expect(sanitizeRoomMediaUrl({}, url)).toBeUndefined();
    }
    expect(sanitizeRoomMediaUrl({}, `${GOOD_IMG} `)).toBe(GOOD_IMG);
    expect(sanitizeRoomMediaUrl({}, undefined)).toBeUndefined();
    expect(sanitizeRoomMediaUrl({}, 42)).toBeUndefined();
    expect(
      sanitizeRoomMediaUrl({}, `${PREFIX}/${'a'.repeat(1000)}.jpg`)
    ).toBeUndefined();
  });
});

describe('SPEC-MEDIAURL — send path (handleSendMessage)', () => {
  test('valid storage image/video+thumb accepted and stored', async () => {
    const world = await seedWorld();
    const img = await handleSendMessage(
      TEST_ENV,
      { roomId: 'room1', mediaType: 'image', mediaUrl: GOOD_IMG },
      `Bearer ${TOK1}`,
      depsFor(world, NOW)
    );
    expect(img.status).toBe(201);
    expect((img.payload as any).message.media).toEqual({
      mediaType: 'image',
      mediaUrl: GOOD_IMG,
    });
    const vid = await handleSendMessage(
      TEST_ENV,
      {
        roomId: 'room1',
        mediaType: 'video',
        mediaUrl: GOOD_VID,
        mediaThumbUrl: GOOD_THUMB,
      },
      `Bearer ${TOK1}`,
      depsFor(world, NOW + 3000)
    );
    expect(vid.status).toBe(201);
    expect((vid.payload as any).message.media).toEqual({
      mediaType: 'video',
      mediaUrl: GOOD_VID,
      mediaThumbUrl: GOOD_THUMB,
    });
  });

  test('foreign host / other bucket / http storage host rejected, nothing written', async () => {
    const world = await seedWorld();
    let now = NOW;
    for (const mediaUrl of [
      'https://evil.example.com/pic.jpg',
      `${HOST}/storage/v1/object/public/other-bucket/room1/a.jpg`,
      'http://rfielbpyvgcpqqebmtgd.supabase.co/storage/v1/object/public/room-media/room1/a.jpg',
    ]) {
      now += 3000;
      const res = await handleSendMessage(
        TEST_ENV,
        { roomId: 'room1', mediaType: 'image', mediaUrl },
        `Bearer ${TOK1}`,
        depsFor(world, now)
      );
      expect(res.status).toBe(400);
      expect((res.payload as any).error).toContain('تخزين المنصة');
    }
    expect(world.db.creates.length).toBe(0);
  });

  test('foreign thumbnail with a valid video is rejected', async () => {
    const world = await seedWorld();
    const res = await handleSendMessage(
      TEST_ENV,
      {
        roomId: 'room1',
        mediaType: 'video',
        mediaUrl: GOOD_VID,
        mediaThumbUrl: 'https://evil.example.com/thumb.jpg',
      },
      `Bearer ${TOK1}`,
      depsFor(world, NOW)
    );
    expect(res.status).toBe(400);
    expect((res.payload as any).error).toContain('تخزين المنصة');
    expect(world.db.creates.length).toBe(0);
  });

  test('env SUPABASE_URL override: its host accepted, default host rejected', async () => {
    const world = await seedWorld();
    const env = { ...TEST_ENV, SUPABASE_URL: 'https://proj.supabase.co' };
    const ok = await handleSendMessage(
      env,
      {
        roomId: 'room1',
        mediaType: 'image',
        mediaUrl:
          'https://proj.supabase.co/storage/v1/object/public/room-media/room1/a.jpg',
      },
      `Bearer ${TOK1}`,
      depsFor(world, NOW)
    );
    expect(ok.status).toBe(201);
    const bad = await handleSendMessage(
      env,
      { roomId: 'room1', mediaType: 'image', mediaUrl: GOOD_IMG },
      `Bearer ${TOK1}`,
      depsFor(world, NOW + 3000)
    );
    expect(bad.status).toBe(400);
  });
});

describe('SPEC-MEDIAURL — read path hides stored foreign media', () => {
  test('stored foreign mediaUrl/thumb do not surface; valid media does', async () => {
    const world = await seedWorld();
    world.db.docs.set('rooms/room1/messages/m-foreign', {
      senderName: 'علي',
      memberId: 'mem1',
      senderUid: 'uid1',
      text: 'صورة غريبة',
      mediaType: 'image',
      mediaUrl: 'https://evil.example.com/pic.jpg',
      roomCode: 'CODE1',
      ts: new Date(NOW - 30000),
    });
    world.db.docs.set('rooms/room1/messages/m-thumb', {
      senderName: 'علي',
      memberId: 'mem1',
      senderUid: 'uid1',
      text: '',
      mediaType: 'video',
      mediaUrl: GOOD_VID,
      mediaThumbUrl: 'https://evil.example.com/thumb.jpg',
      roomCode: 'CODE1',
      ts: new Date(NOW - 20000),
    });
    world.db.docs.set('rooms/room1/messages/m-good', {
      senderName: 'علي',
      memberId: 'mem1',
      senderUid: 'uid1',
      text: 'صورة',
      mediaType: 'image',
      mediaUrl: GOOD_IMG,
      roomCode: 'CODE1',
      ts: new Date(NOW - 10000),
    });
    const res = await fetchRoomMessagesPage(
      TEST_ENV,
      { roomId: 'room1', limit: 50 },
      `Bearer ${TOK1}`,
      depsFor(world, NOW)
    );
    expect(res.status).toBe(200);
    const byId = new Map<string, any>(
      ((res.payload as any).messages as any[]).map((m: any) => [m.id, m])
    );
    expect(byId.get('m-foreign').media).toBeUndefined();
    expect(byId.get('m-foreign').text).toBe('صورة غريبة');
    expect(byId.get('m-thumb').media).toEqual({
      mediaType: 'video',
      mediaUrl: GOOD_VID,
    });
    expect(byId.get('m-good').media).toEqual({
      mediaType: 'image',
      mediaUrl: GOOD_IMG,
    });
  });

  test('client: extract + render drop foreign media, keep platform media', () => {
    expect(clientSanitizeRoomMediaUrl(GOOD_IMG)).toBe(GOOD_IMG);
    expect(
      clientSanitizeRoomMediaUrl('https://evil.example.com/pic.jpg')
    ).toBeUndefined();
    expect(
      extractMessageMediaFields({
        mediaType: 'image',
        mediaUrl: 'https://evil.example.com/pic.jpg',
      })
    ).toEqual({});
    expect(
      extractMessageMediaFields({ mediaType: 'image', mediaUrl: GOOD_IMG })
    ).toEqual({ mediaType: 'image', mediaUrl: GOOD_IMG });
    const foreignHtml = renderToStaticMarkup(
      createElement(RoomMessageMedia, {
        mediaType: 'image',
        mediaUrl: 'https://evil.example.com/pic.jpg',
      })
    );
    expect(foreignHtml).toBe('');
    const goodHtml = renderToStaticMarkup(
      createElement(RoomMessageMedia, {
        mediaType: 'image',
        mediaUrl: GOOD_IMG,
      })
    );
    expect(goodHtml).toContain('<img');
    expect(goodHtml).toContain('uuid-pic.jpg');
  });
});
