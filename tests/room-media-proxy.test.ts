import { describe, expect, test } from 'bun:test';
import {
  handleRoomMediaUpload,
  ROOM_MEDIA_UPLOAD_LIMIT_PER_HOUR,
} from '../functions/api/_lib/room-media.ts';
import { MAX_IMAGE_WIDTH, DEFAULT_IMAGE_QUALITY } from '../src/lib/media.ts';

const store = (member: boolean) => ({
  kind: 'd1',
  getRoom: async () => ({ id: 'room1', data: { creatorUid: 'creator' } }),
  getUserRoomEntry: async () => null,
  getRoomMember: async () => null,
  findRoomMemberByUser: async () =>
    member ? { id: 'm1', data: { status: 'approved', userId: 'u1' } } : null,
}) as any;

function form(file: File, roomId = 'room1') {
  const fd = new FormData();
  fd.append('roomId', roomId);
  fd.append('fileName', file.name);
  fd.append('file', file, file.name);
  return fd;
}

const env = { SUPABASE_URL: 'https://proj.supabase.co', SUPABASE_ANON_KEY: 'anon-key' };

describe('room media proxy', () => {
  test('member upload forwards to Supabase bucket and returns public URL', async () => {
    let seen: any = null;
    const res = await handleRoomMediaUpload(env, {
      authHeader: 'Bearer idtoken',
      formData: form(new File(['img'], 'photo.jpg', { type: 'image/jpeg' })),
    }, {
      store: store(true),
      verifyIdToken: async () => 'u1',
      uuid: () => 'uuid-1',
      fetchImpl: (async (url: string, init: any) => {
        seen = { url, init };
        return new Response('{}', { status: 200 });
      }) as any,
    });
    expect(res.status).toBe(201);
    expect(res.payload.url).toBe(
      'https://proj.supabase.co/storage/v1/object/public/room-media/room1/uuid-1-photo.jpg'
    );
    expect(seen.url).toBe(
      'https://proj.supabase.co/storage/v1/object/room-media/room1/uuid-1-photo.jpg'
    );
    expect(seen.init.headers.apikey).toBe('anon-key');
    expect(seen.init.headers['Content-Type']).toBe('image/jpeg');
  });

  test('non-member and unauthenticated are rejected before storage', async () => {
    let fetched = false;
    const fetchImpl = (async () => { fetched = true; return new Response('{}'); }) as any;
    const nonMember = await handleRoomMediaUpload(env, {
      authHeader: 'Bearer x',
      formData: form(new File(['i'], 'a.jpg', { type: 'image/jpeg' })),
    }, { store: store(false), verifyIdToken: async () => 'u2', fetchImpl });
    expect(nonMember.status).toBe(403);
    const anon = await handleRoomMediaUpload(env, {
      authHeader: null,
      formData: form(new File(['i'], 'a.jpg', { type: 'image/jpeg' })),
    }, { store: store(true), verifyIdToken: async () => null, fetchImpl });
    expect(anon.status).toBe(401);
    expect(fetched).toBe(false);
  });

  test('type and size limits kept', async () => {
    const bad = await handleRoomMediaUpload(env, {
      authHeader: 'Bearer x',
      formData: form(new File(['x'], 'a.exe')),
    }, { store: store(true), verifyIdToken: async () => 'u1' });
    expect(bad.status).toBe(400);
    const big = await handleRoomMediaUpload(env, {
      authHeader: 'Bearer x',
      formData: form(new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'a.jpg', { type: 'image/jpeg' })),
    }, { store: store(true), verifyIdToken: async () => 'u1' });
    expect(big.status).toBe(413);
  });

  test('missing anon key is a clear 503, storage failure a 502', async () => {
    const noKey = await handleRoomMediaUpload({}, {
      authHeader: 'Bearer x',
      formData: form(new File(['i'], 'a.jpg', { type: 'image/jpeg' })),
    }, { store: store(true), verifyIdToken: async () => 'u1' });
    expect(noKey.status).toBe(503);
    const failed = await handleRoomMediaUpload(env, {
      authHeader: 'Bearer x',
      formData: form(new File(['i'], 'a.jpg', { type: 'image/jpeg' })),
    }, {
      store: store(true), verifyIdToken: async () => 'u1',
      fetchImpl: (async () => new Response('no', { status: 500 })) as any,
    });
    expect(failed.status).toBe(502);
  });

  test('stored Content-Type derives from extension, client type ignored', async () => {
    const cases: Array<[string, string, string]> = [
      // [fileName, client-supplied type, expected stored type]
      ['photo.jpg', 'text/html', 'image/jpeg'],
      ['photo.png', '', 'image/png'],
      ['clip.mov', 'image/png', 'video/quicktime'],
      ['voice.mp3', 'application/octet-stream', 'audio/mpeg'],
      ['voice.wav', 'text/html; charset=utf-8', 'audio/wav'],
    ];
    for (const [name, clientType, expected] of cases) {
      let seenType: string | undefined;
      const res = await handleRoomMediaUpload(env, {
        authHeader: 'Bearer idtoken',
        formData: form(new File(['x'], name, { type: clientType })),
      }, {
        store: store(true),
        verifyIdToken: async () => 'u1',
        uuid: () => 'uuid-ct',
        fetchImpl: (async (_url: string, init: any) => {
          seenType = init.headers['Content-Type'];
          return new Response('{}', { status: 200 });
        }) as any,
      });
      expect(res.status).toBe(201);
      expect(seenType).toBe(expected);
    }
  });

  test('uploads are rate limited per user per hour', async () => {
    const kvData = new Map<string, string>();
    const kv = {
      get: async (key: string) => kvData.get(key) ?? null,
      put: async (key: string, value: string) => { kvData.set(key, value); },
    };
    let fetched = 0;
    let uid = 'u1';
    let n = 0;
    const deps = {
      store: store(true),
      verifyIdToken: async () => uid,
      uuid: () => `uuid-${++n}`,
      kv,
      nowMs: 1_700_000_000_000,
      fetchImpl: (async () => {
        fetched++;
        return new Response('{}', { status: 200 });
      }) as any,
    };
    for (let i = 0; i < ROOM_MEDIA_UPLOAD_LIMIT_PER_HOUR; i++) {
      const res = await handleRoomMediaUpload(env, {
        authHeader: 'Bearer idtoken',
        formData: form(new File(['i'], 'a.jpg', { type: 'image/jpeg' })),
      }, deps);
      expect(res.status).toBe(201);
    }
    const over = await handleRoomMediaUpload(env, {
      authHeader: 'Bearer idtoken',
      formData: form(new File(['i'], 'a.jpg', { type: 'image/jpeg' })),
    }, deps);
    expect(over.status).toBe(429);
    expect(over.retryAfterSeconds).toBeGreaterThan(0);
    expect(fetched).toBe(ROOM_MEDIA_UPLOAD_LIMIT_PER_HOUR);
    // A different user has their own quota.
    uid = 'u2';
    const other = await handleRoomMediaUpload(env, {
      authHeader: 'Bearer idtoken',
      formData: form(new File(['i'], 'a.jpg', { type: 'image/jpeg' })),
    }, deps);
    expect(other.status).toBe(201);
  });

  test('rate limiter fails open when the KV store errors', async () => {
    const res = await handleRoomMediaUpload(env, {
      authHeader: 'Bearer idtoken',
      formData: form(new File(['i'], 'a.jpg', { type: 'image/jpeg' })),
    }, {
      store: store(true),
      verifyIdToken: async () => 'u1',
      uuid: () => 'uuid-open',
      kv: {
        get: async () => { throw new Error('kv down'); },
        put: async () => { throw new Error('kv down'); },
      },
      fetchImpl: (async () => new Response('{}', { status: 200 })) as any,
    });
    expect(res.status).toBe(201);
  });

  test('image compression targets 1920px JPEG q0.85', () => {
    expect(MAX_IMAGE_WIDTH).toBe(1920);
    expect(DEFAULT_IMAGE_QUALITY).toBe(0.85);
  });
});
