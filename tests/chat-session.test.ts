// Cycle 7 — server-side chat-session clear (backlog item 2): «محادثة
// جديدة» deletes the KV session, not just localStorage.
import { clearChatSession, onRequestPost } from '../functions/api/chat-session';
import { clearServerSession } from '../src/services/chatHistory';

function fakeKv() {
  const deleted: string[] = [];
  return {
    deleted,
    kv: {
      delete: async (key: string) => {
        deleted.push(key);
      },
    },
  };
}

function postContext(sessionId: unknown, env: any) {
  return {
    request: new Request('https://example.invalid/api/chat-session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    }),
    env,
  };
}

describe('clearChatSession', () => {
  test('deletes exactly the chat-session key for a valid id', async () => {
    const { kv, deleted } = fakeKv();
    expect(await clearChatSession(kv, 'sess-abc-123')).toBe(true);
    expect(deleted).toEqual(['chat-session:sess-abc-123']);
  });

  test('an invalid id deletes nothing', async () => {
    const { kv, deleted } = fakeKv();
    expect(await clearChatSession(kv, '!!!bad!!!')).toBe(false);
    expect(await clearChatSession(kv, '')).toBe(false);
    expect(deleted).toEqual([]);
  });

  test('missing KV binding or delete method returns false', async () => {
    expect(await clearChatSession(null, 'sess-abc-123')).toBe(false);
    expect(await clearChatSession({}, 'sess-abc-123')).toBe(false);
  });

  test('a KV delete failure returns false instead of throwing', async () => {
    const kv = {
      delete: async () => {
        throw new Error('KV down');
      },
    };
    expect(await clearChatSession(kv, 'sess-abc-123')).toBe(false);
  });
});

describe('onRequestPost /api/chat-session', () => {
  test('valid session id → 200 { ok: true } and the KV entry is gone', async () => {
    const { kv, deleted } = fakeKv();
    const res = await onRequestPost(
      postContext('sess-abc-123', { VISITS_KV: kv })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(deleted).toEqual(['chat-session:sess-abc-123']);
  });

  test('invalid session id → 400, nothing deleted', async () => {
    const { kv, deleted } = fakeKv();
    const res = await onRequestPost(
      postContext('not an id!!', { VISITS_KV: kv })
    );
    expect(res.status).toBe(400);
    expect(deleted).toEqual([]);
  });

  test('no KV binding → 503', async () => {
    const res = await onRequestPost(postContext('sess-abc-123', {}));
    expect(res.status).toBe(503);
  });
});

describe('clearServerSession (client)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('posts the session id and returns true on { ok: true }', async () => {
    let seenUrl = '';
    let seenBody: any = null;
    globalThis.fetch = (async (url: any, init: any) => {
      seenUrl = String(url);
      seenBody = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({ ok: true }),
      };
    }) as any;
    expect(await clearServerSession('sess-abc-123')).toBe(true);
    expect(seenUrl).toBe('/api/chat-session');
    expect(seenBody).toEqual({ sessionId: 'sess-abc-123' });
  });

  test('returns false on a non-ok response, ok:false, or a network error', async () => {
    globalThis.fetch = (async () => ({
      ok: false,
      json: async () => ({ ok: false }),
    })) as any;
    expect(await clearServerSession('sess-abc-123')).toBe(false);

    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({ ok: false }),
    })) as any;
    expect(await clearServerSession('sess-abc-123')).toBe(false);

    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as any;
    expect(await clearServerSession('sess-abc-123')).toBe(false);
  });
});
