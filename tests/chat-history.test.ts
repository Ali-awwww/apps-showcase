// Cycle 6 — chat history persistence (backlog 279/297): the session id
// is stable per browser and the displayed transcript survives reload.
import {
  CHAT_HISTORY_STORAGE_KEY,
  CHAT_SESSION_STORAGE_KEY,
  clearStoredMessages,
  loadOrCreateSessionId,
  loadStoredMessages,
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
  test('round-trips the transcript across a reload', () => {
    const { storage } = fakeStorage();
    saveStoredMessages(storage, MESSAGES);
    expect(loadStoredMessages(storage)).toEqual(MESSAGES);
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
