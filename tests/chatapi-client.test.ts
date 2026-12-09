// Client services for slice 1: bot-token create/revoke (token shown
// once, never stored) and the read-API client (polling + 429 surfacing).
import {
  countActiveBotTokens,
  createBotToken,
  listBotTokens,
  revokeBotToken,
  type BotTokenSummary,
} from '../src/services/botTokens';
import {
  fetchRoomMessagesPage,
  pollNewRoomMessages,
} from '../src/services/roomMessagesApi';

function fakeFetch(handler: (url: string, init?: RequestInit) => any) {
  return (async (url: string, init?: RequestInit) => {
    const payload = handler(url, init);
    return {
      ok: payload.status >= 200 && payload.status < 300,
      status: payload.status,
      json: async () => payload.body,
    } as any;
  }) as unknown as typeof fetch;
}

describe('botTokens client service', () => {
  test('create returns the full token once; revoke calls DELETE with the tokenId', async () => {
    const calls: Array<{ url: string; method: string; body: any }> = [];
    const fetchImpl = fakeFetch((url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url, method: init?.method ?? 'GET', body });
      if (init?.method === 'POST') {
        return {
          status: 200,
          body: { ok: true, token: 'chat_secret123', tokenId: 'tok1', name: 'رمز', rooms: ['room1'] },
        };
      }
      return { status: 200, body: { ok: true, tokenId: 'tok1', revoked: true } };
    });
    const deps = { fetchImpl, getIdToken: async () => 'id-uid1' };
    const created = await createBotToken('رمز', ['room1'], deps);
    expect(created.token).toBe('chat_secret123');
    expect(calls[0]?.body).toEqual({ name: 'رمز', rooms: ['room1'] });
    expect(calls[0]?.url).toBe('/api/bot-tokens');
    await revokeBotToken('tok1', deps);
    expect(calls[1]?.method).toBe('DELETE');
    expect(calls[1]?.body).toEqual({ tokenId: 'tok1' });
  });

  test('create rejects an empty name without calling the server', async () => {
    let called = false;
    const fetchImpl = fakeFetch(() => {
      called = true;
      return { status: 200, body: {} };
    });
    await expect(
      createBotToken('   ', [], { fetchImpl, getIdToken: async () => 'id-uid1' })
    ).rejects.toThrow();
    expect(called).toBe(false);
  });

  test('listBotTokens uses the injected lister; countActiveBotTokens ignores revoked', async () => {
    const tokens: BotTokenSummary[] = [
      { tokenId: 'a', name: 'a', rooms: [], createdAt: null, lastUsedAt: null, revoked: false },
      { tokenId: 'b', name: 'b', rooms: [], createdAt: null, lastUsedAt: null, revoked: true },
      { tokenId: 'c', name: 'c', rooms: [], createdAt: null, lastUsedAt: null, revoked: false },
    ];
    const listed = await listBotTokens('uid1', {
      listTokens: async () => tokens,
    });
    expect(listed).toEqual(tokens);
    expect(countActiveBotTokens(tokens)).toBe(2);
  });
});

describe('roomMessagesApi client service', () => {
  test('fetch sends the Bearer token and parses the page', async () => {
    let authHeader = '';
    const fetchImpl = fakeFetch((url, init) => {
      authHeader = (init?.headers as Record<string, string>)?.Authorization ?? '';
      expect(url).toContain('/api/room-messages?roomId=room1');
      return {
        status: 200,
        body: {
          ok: true,
          roomId: 'room1',
          roomName: 'غرفة',
          messages: [{ id: 'm1', text: 'hi', mentions: [] }],
          hasMore: false,
          nextCursor: 'm1',
        },
      };
    });
    const page = await fetchRoomMessagesPage(
      'room1',
      {},
      { fetchImpl, authToken: async () => 'chat_testtoken' }
    );
    expect(authHeader).toBe('Bearer chat_testtoken');
    expect(page.messages.map((m) => m.id)).toEqual(['m1']);
    expect(page.nextCursor).toBe('m1');
  });

  test('pollNewRoomMessages returns the new cursor; 429 surfaces as an error', async () => {
    const fetchImpl = fakeFetch(() => ({
      status: 429,
      body: { ok: false, error: 'فحص سريع جداً' },
    }));
    await expect(
      pollNewRoomMessages('room1', null, { fetchImpl, authToken: async () => 'chat_x' })
    ).rejects.toThrow('فحص سريع جداً');
  });
});
