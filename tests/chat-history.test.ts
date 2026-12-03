// Cycle 6 — chat history persistence (backlog 279/297): the session id
// is stable per browser and the displayed transcript survives reload.
import {
  CHAT_HISTORY_STORAGE_KEY,
  CHAT_SESSION_STORAGE_KEY,
  CHAT_TRANSCRIPT_TTL_MS,
  clearStoredMessages,
  loadOrCreateSessionId,
  loadStoredMessages,
  rotateSessionId,
  saveStoredMessages,
  type ChatMessage,
} from '../src/services/chatHistory';

const SESSION_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

type FakeStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function fakeStorage(): { storage: FakeStorage; store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    storage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
}

const MESSAGES: ChatMessage[] = [
  { id: 'welcome', role: 'assistant', text: 'أهلاً بك!' },
  { id: 'user-1', role: 'user', text: 'ما آخر إصدار؟' },
  { id: 'assistant-1', role: 'assistant', text: 'مساعد المسلم v1.3.9.' },
];

describe('loadOrCreateSessionId', () => {
  test('creates an id, stores it, and reuses it on the next load', () => {
    const { storage, store } = fakeStorage();
    const first = loadOrCreateSessionId(storage);
    expect(SESSION_ID_RE.test(first)).toBeTruthy();
    expect(store.get(CHAT_SESSION_STORAGE_KEY)).toBe(first);
    const second = loadOrCreateSessionId(storage);
    expect(second).toBe(first);
  });

  test('a tampered stored id is replaced, not trusted', () => {
    const { storage } = fakeStorage();
    storage.setItem(CHAT_SESSION_STORAGE_KEY, '!!!not-an-id!!!');
    const id = loadOrCreateSessionId(storage);
    expect(SESSION_ID_RE.test(id)).toBeTruthy();
    expect(id).toBe(storage.getItem(CHAT_SESSION_STORAGE_KEY));
  });

  test('null storage still returns a valid id without throwing', () => {
    const id = loadOrCreateSessionId(null);
    expect(SESSION_ID_RE.test(id)).toBeTruthy();
  });
});

describe('load/saveStoredMessages', () => {
  test('round-trips the transcript across a reload (with timestamps)', () => {
    const { storage } = fakeStorage();
    saveStoredMessages(storage, MESSAGES);
    const loaded = loadStoredMessages(storage);
    expect(loaded?.length).toBe(MESSAGES.length);
    loaded?.forEach((m, i) => {
      expect(m.id).toBe(MESSAGES[i].id);
      expect(m.role).toBe(MESSAGES[i].role);
      expect(m.text).toBe(MESSAGES[i].text);
      // Saved turns are stamped, so they age from the save.
      expect(typeof m.ts).toBe('number');
    });
  });

  test('empty, missing and corrupt entries load as null', () => {
    const { storage } = fakeStorage();
    expect(loadStoredMessages(storage)).toBeNull();
    storage.setItem(CHAT_HISTORY_STORAGE_KEY, 'not json{');
    expect(loadStoredMessages(storage)).toBeNull();
    storage.setItem(CHAT_HISTORY_STORAGE_KEY, JSON.stringify([]));
    expect(loadStoredMessages(storage)).toBeNull();
  });

  test('malformed turns are dropped, well-formed ones survive', () => {
    const { storage } = fakeStorage();
    storage.setItem(
      CHAT_HISTORY_STORAGE_KEY,
      JSON.stringify([
        { id: 'a', role: 'assistant', text: 'ok' },
        { role: 'assistant', text: 'no id' },
        { id: 'b', role: 'model', text: 'wrong role' },
        { id: 'c', role: 'user', text: '' },
        'not an object',
      ])
    );
    expect(loadStoredMessages(storage)).toEqual([
      { id: 'a', role: 'assistant', text: 'ok' },
    ]);
  });

  test('only the last 20 turns are kept', () => {
    const { storage } = fakeStorage();
    const many: ChatMessage[] = Array.from({ length: 25 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `msg ${i}`,
    }));
    saveStoredMessages(storage, many);
    const loaded = loadStoredMessages(storage);
    expect(loaded?.length).toBe(20);
    expect(loaded?.[0].id).toBe('m-5');
    expect(loaded?.[19].id).toBe('m-24');
  });

  test('the 20-message cap also applies on the LOAD path (cycle 7, M4a)', () => {
    // The save path was tested above; this stores 25 turns RAW, the way
    // an older client (or a tampered entry) could have left them, and
    // loads them back. The load must still cap at 20.
    const { storage } = fakeStorage();
    const many: ChatMessage[] = Array.from({ length: 25 }, (_, i) => ({
      id: `m-${i}`,
      role: i % 2 === 0 ? ('user' as const) : ('assistant' as const),
      text: `msg ${i}`,
    }));
    storage.setItem(CHAT_HISTORY_STORAGE_KEY, JSON.stringify(many));
    const loaded = loadStoredMessages(storage);
    expect(loaded?.length).toBe(20);
    expect(loaded?.[0].id).toBe('m-5');
    expect(loaded?.[19].id).toBe('m-24');
  });

  test('turns older than 24h are dropped on load (cycle 7, QA M4a-a)', () => {
    const { storage } = fakeStorage();
    const now = Date.now();
    const old: ChatMessage = {
      id: 'old',
      role: 'user',
      text: 'yesterday',
      ts: now - 25 * 60 * 60 * 1000,
    };
    const fresh: ChatMessage = {
      id: 'fresh',
      role: 'assistant',
      text: 'today',
      ts: now - 60 * 1000,
    };
    storage.setItem(
      CHAT_HISTORY_STORAGE_KEY,
      JSON.stringify([old, fresh])
    );
    expect(loadStoredMessages(storage)?.map((m) => m.id)).toEqual(['fresh']);
  });

  test('an all-expired transcript loads as null (fresh conversation)', () => {
    const { storage } = fakeStorage();
    const old: ChatMessage = {
      id: 'old',
      role: 'user',
      text: 'yesterday',
      ts: Date.now() - 48 * 60 * 60 * 1000,
    };
    storage.setItem(CHAT_HISTORY_STORAGE_KEY, JSON.stringify([old]));
    expect(loadStoredMessages(storage)).toBeNull();
  });

  test('turns without a timestamp are kept once (legacy, pre-TTL format)', () => {
    const { storage } = fakeStorage();
    storage.setItem(
      CHAT_HISTORY_STORAGE_KEY,
      JSON.stringify([{ id: 'legacy', role: 'user', text: 'old format' }])
    );
    const loaded = loadStoredMessages(storage);
    expect(loaded?.map((m) => m.id)).toEqual(['legacy']);
    // …and the next save stamps them, so they age from then on.
    saveStoredMessages(storage, loaded ?? []);
    const restamped = loadStoredMessages(storage);
    expect(typeof restamped?.[0].ts).toBe('number');
  });

  test('clear removes the stored transcript', () => {
    const { storage, store } = fakeStorage();
    saveStoredMessages(storage, MESSAGES);
    clearStoredMessages(storage);
    expect(store.has(CHAT_HISTORY_STORAGE_KEY)).toBeFalsy();
    expect(loadStoredMessages(storage)).toBeNull();
  });

  test('null storage is a safe no-op', () => {
    saveStoredMessages(null, MESSAGES);
    clearStoredMessages(null);
    expect(loadStoredMessages(null)).toBeNull();
  });
});

describe('session TTL + rotation (cycle 7)', () => {
  test('the transcript TTL is exactly the server session TTL (24h)', () => {
    expect(CHAT_TRANSCRIPT_TTL_MS).toBe(24 * 60 * 60 * 1000);
  });

  test('rotateSessionId stores a fresh, different, valid id', () => {
    const { storage, store } = fakeStorage();
    const first = loadOrCreateSessionId(storage);
    const rotated = rotateSessionId(storage);
    expect(rotated).not.toBe(first);
    expect(SESSION_ID_RE.test(rotated)).toBeTruthy();
    expect(store.get(CHAT_SESSION_STORAGE_KEY)).toBe(rotated);
    // The rotated id is reused on the next load.
    expect(loadOrCreateSessionId(storage)).toBe(rotated);
  });

  test('rotateSessionId works with null storage (visit-only id)', () => {
    const id = rotateSessionId(null);
    expect(SESSION_ID_RE.test(id)).toBeTruthy();
  });
});
