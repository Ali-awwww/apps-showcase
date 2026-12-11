// SPEC-TYPING-1.0.0 §7 — typing indicator, client side.
// Pure helpers in src/lib/presence.ts plus the presence service seam
// (upsertRoomPresence carries isTyping through the API path).
import { describe, expect, test } from 'bun:test';
import {
  formatTypingText,
  isTypingActive,
  TYPING_HEARTBEAT_MS,
  TYPING_MAX_NAMES,
  TYPING_TTL_MS,
  typingBeatDue,
  visibleTypingNames,
  type TypingEntry,
} from '../src/lib/presence';
import {
  getRoomVersion,
  markRoomPresenceOffline,
  upsertRoomPresence,
} from '../src/services/rooms';

const BASE_PAYLOAD = {
  memberId: 'mem_1',
  name: 'علي',
  isCreator: false,
  isOnline: true,
};

// Minimal fetch stub for apiFetch: records the request, answers {ok:true}.
function makeFetchStub() {
  const calls: Array<{ path: string; init: any }> = [];
  const fetchImpl = (async (path: string, init: any) => {
    calls.push({ path, init });
    return {
      ok: true,
      json: async () => ({ ok: true }),
    };
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

function bodyOf(call: { init: any }): Record<string, unknown> {
  return JSON.parse(call.init.body as string) as Record<string, unknown>;
}

describe('typing helpers (src/lib/presence.ts)', () => {
  test('constants are the spec values', () => {
    expect(TYPING_TTL_MS).toBe(5000);
    expect(TYPING_HEARTBEAT_MS).toBe(3000);
    expect(TYPING_MAX_NAMES).toBe(2);
  });

  test('isTypingActive: only a future typingUntil counts', () => {
    const now = 1780000000000;
    expect(isTypingActive(new Date(now + 4000).toISOString(), now)).toBe(true);
    expect(isTypingActive(new Date(now - 1).toISOString(), now)).toBe(false);
    expect(isTypingActive(new Date(now).toISOString(), now)).toBe(false);
    expect(isTypingActive(null, now)).toBe(false);
    expect(isTypingActive(new Date(now + 4000), now)).toBe(true);
  });

  test('formatTypingText: one / two / three-or-more typists', () => {
    expect(formatTypingText([])).toBe('');
    expect(formatTypingText(['فلان'])).toBe('فلان يكتب...');
    expect(formatTypingText(['فلان', 'علان'])).toBe('فلان وعلان يكتبان...');
    expect(formatTypingText(['فلان', 'علان', 'زيد'])).toBe(
      'فلان وعلان وآخرون يكتبون...'
    );
    expect(formatTypingText(['فلان', 'علان', 'زيد', 'عمرو'])).toBe(
      'فلان وعلان وآخرون يكتبون...'
    );
  });

  test('typingBeatDue: first beat immediate, then one per heartbeat', () => {
    expect(typingBeatDue(null, 1000)).toBe(true);
    expect(typingBeatDue(1000, 1000)).toBe(false);
    expect(typingBeatDue(1000, 3999)).toBe(false);
    expect(typingBeatDue(1000, 4000)).toBe(true);
    expect(typingBeatDue(1000, 5000)).toBe(true);
  });

  test('10 s of continuous typing sends at most 4 beats, never closer than 3 s', () => {
    let lastSent: number | null = null;
    const sentAt: number[] = [];
    for (let t = 0; t <= 10_000; t += 1000) {
      if (typingBeatDue(lastSent, t)) {
        sentAt.push(t);
        lastSent = t;
      }
    }
    expect(sentAt).toEqual([0, 3000, 6000, 9000]);
    for (let i = 1; i < sentAt.length; i++) {
      expect(sentAt[i] - sentAt[i - 1]).toBeGreaterThanOrEqual(3000);
    }
  });

  test('visibleTypingNames: self excluded, expired excluded, order kept', () => {
    const now = 1780000000000;
    const entries: TypingEntry[] = [
      { memberId: 'm1', name: 'فلان', typingUntil: new Date(now + 4000).toISOString() },
      { memberId: 'm2', name: 'أنا', typingUntil: new Date(now + 4000).toISOString() },
      { memberId: 'm3', name: 'منتهي', typingUntil: new Date(now - 1000).toISOString() },
      { memberId: 'm4', name: 'علان', typingUntil: new Date(now + 1000).toISOString() },
    ];
    expect(visibleTypingNames(entries, 'm2', now)).toEqual(['فلان', 'علان']);
    expect(visibleTypingNames(entries, null, now)).toEqual([
      'فلان',
      'أنا',
      'علان',
    ]);
    expect(visibleTypingNames([], 'm2', now)).toEqual([]);
  });
});

describe('typing beat through the presence service', () => {
  test('upsertRoomPresence sends isTyping:true on the API path', async () => {
    const { calls, fetchImpl } = makeFetchStub();
    await upsertRoomPresence('room_1', 'ROOM99', { ...BASE_PAYLOAD, isTyping: true }, {
      getUid: () => 'uid_1',
      fetchImpl,
      getIdToken: async () => 'tok',
    });
    expect(calls.length).toBe(1);
    expect(calls[0].path).toBe('/api/rooms/room_1/presence');
    expect(calls[0].init.method).toBe('POST');
    expect(bodyOf(calls[0])).toEqual({ isOnline: true, isTyping: true });
  });

  test('a heartbeat without isTyping omits the field (server keeps typing_until)', async () => {
    const { calls, fetchImpl } = makeFetchStub();
    await upsertRoomPresence('room_1', 'ROOM99', { ...BASE_PAYLOAD }, {
      getUid: () => 'uid_1',
      fetchImpl,
      getIdToken: async () => 'tok',
    });
    expect(bodyOf(calls[0])).toEqual({ isOnline: true });
    expect('isTyping' in bodyOf(calls[0])).toBe(false);
  });

  test('markRoomPresenceOffline can carry isTyping:false (leave clears typing)', async () => {
    const { calls, fetchImpl } = makeFetchStub();
    await markRoomPresenceOffline(
      'room_1',
      'ROOM99',
      { memberId: 'mem_1', name: 'علي', isCreator: false, isTyping: false },
      {
        getUid: () => 'uid_1',
        fetchImpl,
        getIdToken: async () => 'tok',
      }
    );
    expect(bodyOf(calls[0])).toEqual({ isOnline: false, isTyping: false });
  });

  test('a failed beat rejects (the caller swallows it — typing never blocks writing)', async () => {
    const failingFetch = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    await expect(
      upsertRoomPresence('room_1', 'ROOM99', { ...BASE_PAYLOAD, isTyping: true }, {
        getUid: () => 'uid_1',
        fetchImpl: failingFetch,
        getIdToken: async () => 'tok',
      })
    ).rejects.toThrow('offline');
  });

  test('getRoomVersion maps the typing list, defaulting to [] when absent', async () => {
    const withTyping = makeFetchStub();
    (withTyping.fetchImpl as any) = (async () => ({
      ok: true,
      json: async () => ({
        roomId: 'room_1',
        membersVersion: 3,
        messagesVersion: 7,
        latestMessageId: 'msg1',
        latestMessageTs: '2026-12-11T00:00:00.000Z',
        typing: [
          { memberId: 'm1', name: 'فلان', typingUntil: '2026-12-11T00:00:05.000Z' },
        ],
      }),
    })) as unknown as typeof fetch;
    const version = await getRoomVersion('room_1', {
      fetchImpl: withTyping.fetchImpl,
      getIdToken: async () => 'tok',
    });
    expect(version.typing).toEqual([
      { memberId: 'm1', name: 'فلان', typingUntil: '2026-12-11T00:00:05.000Z' },
    ]);
    expect(version.membersVersion).toBe(3);

    const withoutTyping = makeFetchStub();
    (withoutTyping.fetchImpl as any) = (async () => ({
      ok: true,
      json: async () => ({
        roomId: 'room_1',
        membersVersion: 0,
        messagesVersion: 0,
        latestMessageId: null,
        latestMessageTs: null,
      }),
    })) as unknown as typeof fetch;
    const oldVersion = await getRoomVersion('room_1', {
      fetchImpl: withoutTyping.fetchImpl,
      getIdToken: async () => 'tok',
    });
    expect(oldVersion.typing).toEqual([]);
  });
});
