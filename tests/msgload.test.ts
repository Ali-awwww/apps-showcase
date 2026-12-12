// Msgload fix: cache seed, latest-first load, quiet error + backoff.
import { describe, expect, test } from 'bun:test';
import {
  readCachedRoomMessages,
  writeCachedRoomMessages,
  type RoomMessageRecord,
} from '../src/services/rooms';
import { fetchRoomMessagesPage } from '../src/services/roomMessagesApi';

function stubLocalStorage() {
  const map = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
  return () => delete (globalThis as any).localStorage;
}

const msg = (i: number): RoomMessageRecord => ({
  id: `m${i}`,
  senderName: 'A',
  memberId: null,
  text: `t${i}`,
  ts: new Date(1700000000000 + i * 1000),
});

describe('msgload cache', () => {
  test('keeps only the last 50 and round-trips dates', () => {
    const restore = stubLocalStorage();
    try {
      writeCachedRoomMessages('r1', Array.from({ length: 80 }, (_, i) => msg(i)));
      const back = readCachedRoomMessages('r1');
      expect(back).toHaveLength(50);
      expect(back[0]?.id).toBe('m30');
      expect(back[49]?.ts instanceof Date).toBe(true);
      expect(readCachedRoomMessages('other')).toEqual([]);
    } finally {
      restore();
    }
  });
});

describe('msgload latest load', () => {
  test('latest=1 travels in the query', async () => {
    let url = '';
    const page = await fetchRoomMessagesPage(
      'room1',
      { limit: 100, latest: true },
      {
        authToken: async () => 'tok',
        fetchImpl: (async (u: string) => {
          url = String(u);
          return new Response(
            JSON.stringify({ roomId: 'room1', roomName: 'R', messages: [], hasMore: false, nextCursor: null }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }) as typeof fetch,
      }
    );
    expect(url).toContain('latest=1');
    expect(page.messages).toEqual([]);
  });
});

