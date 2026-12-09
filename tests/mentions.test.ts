// SPEC-CHATAPI-1.0.0 §9 F3 / §10 — mentions: token extraction,
// resolution (username first, display name fallback), self/non-member
// exclusion, 10-cap, unread counts, composer picker.
import {
  applyMentionChoice,
  countUnreadMentions,
  extractMentionTokens,
  fetchUnreadMentionCounts,
  filterMentionPickerMembers,
  findFirstUnreadMentionId,
  getMentionPickerQuery,
  resolveMentions,
  resolveRoomMentions,
  shouldMarkRoomAsRead,
  type MentionCandidate,
} from '../src/services/mentions';

const MEMBERS: MentionCandidate[] = [
  { uid: 'uid_ali', username: 'ali', displayName: 'علي أبو معاذ', status: 'approved' },
  { uid: 'uid_khalid', username: 'khalid', displayName: 'خالد', status: 'approved' },
  { uid: 'uid_frame', username: 'Frame', displayName: 'فريم', status: 'approved' },
  { uid: 'uid_gone', username: 'gone', displayName: 'مغادر', status: 'removed' },
];

describe('extractMentionTokens', () => {
  test('finds @tokens in order, deduped, case preserved', () => {
    expect(extractMentionTokens('مرحباً @khalid و @Frame و @khalid')).toEqual([
      'khalid',
      'Frame',
    ]);
  });

  test('ignores a bare @ and an @ glued to a word (email-like)', () => {
    expect(extractMentionTokens('راسلني @ على a@b.com')).toEqual([]);
    expect(extractMentionTokens('hello@world')).toEqual([]);
  });

  test('accepts @ at the start and after punctuation', () => {
    expect(extractMentionTokens('@ali، كيف حالك؟ (@khalid)')).toEqual([
      'ali',
      'khalid',
    ]);
  });

  // QA-B2 regression: the Arabic comma ، (U+060C), semicolon ؛
  // (U+061B) and question mark ؟ (U+061F) are separators before @ —
  // «مرحبا،@فريم» is ordinary Arabic writing, not an email address.
  test('accepts @ after Arabic punctuation ، ؛ ؟ (QA-B2)', () => {
    expect(extractMentionTokens('مرحبا،@فريم كيف حالك')).toEqual(['فريم']);
    expect(extractMentionTokens('مرحبا؛@فريم')).toEqual(['فريم']);
    expect(extractMentionTokens('من؟@فريم')).toEqual(['فريم']);
  });
});

describe('resolveMentions', () => {
  test('resolves @username to the right uid', () => {
    expect(resolveMentions('مرحباً @khalid', MEMBERS, 'uid_ali')).toEqual([
      'uid_khalid',
    ]);
  });

  test('@Frame resolves by username even when the case differs', () => {
    expect(resolveMentions('يا @frame', MEMBERS, 'uid_ali')).toEqual([
      'uid_frame',
    ]);
  });

  test('display name is the fallback when no username matches', () => {
    expect(resolveMentions('يا @فريم', MEMBERS, 'uid_ali')).toEqual([
      'uid_frame',
    ]);
  });

  test('username wins over display name', () => {
    const members: MentionCandidate[] = [
      { uid: 'u1', username: 'sami', displayName: 'خالد', status: 'approved' },
      { uid: 'u2', username: 'khalid', displayName: 'سامي', status: 'approved' },
    ];
    expect(resolveMentions('@khalid', members, 'uid_ali')).toEqual(['u2']);
  });

  test('never the sender, never a removed member, unknown stays plain text', () => {
    expect(
      resolveMentions('@ali @gone @nobody @khalid', MEMBERS, 'uid_ali')
    ).toEqual(['uid_khalid']);
  });

  // QA-B2 regression: a mention after Arabic punctuation resolves.
  test('resolves a mention after Arabic punctuation ، ؛ ؟ (QA-B2)', () => {
    expect(resolveMentions('مرحبا،@فريم كيف حالك', MEMBERS, 'uid_ali')).toEqual([
      'uid_frame',
    ]);
    expect(resolveMentions('مرحبا؛@فريم', MEMBERS, 'uid_ali')).toEqual([
      'uid_frame',
    ]);
    expect(resolveMentions('من؟@فريم', MEMBERS, 'uid_ali')).toEqual([
      'uid_frame',
    ]);
  });

  test('caps at 10 mentions', () => {
    const members: MentionCandidate[] = Array.from({ length: 12 }, (_, i) => ({
      uid: `u${i}`,
      username: `user${i}`,
      status: 'approved' as const,
    }));
    const text = members.map((m) => `@${m.username}`).join(' ');
    expect(resolveMentions(text, members, 'self').length).toBe(10);
  });
});

describe('unread mention counts', () => {
  const T0 = new Date('2026-01-01T00:00:00Z');
  const T1 = new Date('2026-01-01T01:00:00Z');
  const T2 = new Date('2026-01-01T02:00:00Z');
  const MSGS = [
    { id: 'm1', mentions: ['uid_khalid'], ts: T0 },
    { id: 'm2', mentions: ['uid_khalid', 'uid_ali'], ts: T1 },
    { id: 'm3', mentions: ['uid_ali'], ts: T2 },
    { id: 'm4', mentions: undefined, ts: T2 },
  ];

  test('counts only mentions after lastReadAt', () => {
    expect(countUnreadMentions(MSGS, 'uid_khalid', T0)).toBe(1);
    expect(countUnreadMentions(MSGS, 'uid_khalid', null)).toBe(2);
    expect(countUnreadMentions(MSGS, 'uid_ali', T1)).toBe(1);
    expect(countUnreadMentions(MSGS, 'uid_ali', T2)).toBe(0);
  });

  test('findFirstUnreadMentionId returns the earliest unread mention', () => {
    expect(findFirstUnreadMentionId(MSGS, 'uid_khalid', T0)).toBe('m2');
    expect(findFirstUnreadMentionId(MSGS, 'uid_khalid', T2)).toBe(null);
    expect(findFirstUnreadMentionId([...MSGS].reverse(), 'uid_ali', null)).toBe('m2');
  });
});

describe('composer @-picker', () => {
  test('getMentionPickerQuery returns the trailing partial only', () => {
    expect(getMentionPickerQuery('مرحباً @kh')).toBe('kh');
    expect(getMentionPickerQuery('مرحباً @')).toBe('');
    expect(getMentionPickerQuery('مرحباً @khalid ')).toBe(null);
    expect(getMentionPickerQuery('مرحباً')).toBe(null);
    expect(getMentionPickerQuery('a@b')).toBe(null);
  });

  // QA-B2 regression: the composer @-picker also opens after Arabic
  // punctuation ، ؛ ؟.
  test('picker opens after Arabic punctuation ، ؛ ؟ (QA-B2)', () => {
    expect(getMentionPickerQuery('مرحبا،@فر')).toBe('فر');
    expect(getMentionPickerQuery('مرحبا؛@فر')).toBe('فر');
    expect(getMentionPickerQuery('من؟@فر')).toBe('فر');
  });

  test('filterMentionPickerMembers filters by prefix, excludes self and removed', () => {
    const all = filterMentionPickerMembers(MEMBERS, '', 'uid_ali');
    expect(all.map((m) => m.uid)).toEqual(['uid_khalid', 'uid_frame']);
    expect(
      filterMentionPickerMembers(MEMBERS, 'kh', 'uid_ali').map((m) => m.uid)
    ).toEqual(['uid_khalid']);
    expect(
      filterMentionPickerMembers(MEMBERS, 'فر', 'uid_ali').map((m) => m.uid)
    ).toEqual(['uid_frame']);
  });

  test('applyMentionChoice replaces the trailing @partial', () => {
    expect(applyMentionChoice('مرحباً @kh', 'khalid')).toBe('مرحباً @khalid ');
    expect(applyMentionChoice('مرحباً @', 'khalid')).toBe('مرحباً @khalid ');
  });
});

describe('resolveRoomMentions (async, username claim + display-name fallback)', () => {
  const ROOM_MEMBERS = [
    { userId: 'uid_ali', name: 'علي أبو معاذ', status: 'approved' as const },
    { userId: 'uid_khalid', name: 'خالد', status: 'approved' as const },
    { userId: 'uid_frame', name: 'فريم', status: 'approved' as const },
    { userId: 'uid_gone', name: 'مغادر', status: 'removed' as const },
  ];
  const readUsernameUid = async (name: string) =>
    name === 'khalid'
      ? 'uid_khalid'
      : name === 'frame'
        ? 'uid_frame'
        : name === 'gone'
          ? 'uid_gone'
          : null;

  test('@username resolves through the claim, even when the name differs', async () => {
    expect(
      await resolveRoomMentions('مرحباً @khalid', ROOM_MEMBERS, 'uid_ali', {
        readUsernameUid,
      })
    ).toEqual(['uid_khalid']);
  });

  test('a claimed uid who is not a room member is not mentioned', async () => {
    const members = ROOM_MEMBERS.filter((m) => m.userId !== 'uid_frame');
    expect(
      await resolveRoomMentions('@frame', members, 'uid_ali', { readUsernameUid })
    ).toEqual([]);
  });

  test('display name fallback when the username claim misses', async () => {
    expect(
      await resolveRoomMentions('يا @فريم', ROOM_MEMBERS, 'uid_ali', {
        readUsernameUid: async () => null,
      })
    ).toEqual(['uid_frame']);
  });

  test('self is never mentioned; removed members are not mentioned', async () => {
    expect(
      await resolveRoomMentions('@ali @gone @khalid', ROOM_MEMBERS, 'uid_ali', {
        readUsernameUid,
      })
    ).toEqual(['uid_khalid']);
  });
});

describe('fetchUnreadMentionCounts', () => {
  test('counts per room from the injected query, 0 on query failure', async () => {
    const T0 = new Date('2026-01-01T00:00:00Z');
    const T1 = new Date('2026-01-01T01:00:00Z');
    const counts = await fetchUnreadMentionCounts(
      'uid_khalid',
      [
        { roomId: 'room1', roomCode: 'CODE1', lastReadAt: T0 },
        { roomId: 'room2', roomCode: 'CODE2', lastReadAt: null },
        { roomId: 'room3', roomCode: '', lastReadAt: null },
      ],
      {
        queryMentions: async (roomId) => {
          if (roomId === 'room1') {
            return [
              { id: 'm1', mentions: ['uid_khalid'], ts: T0 },
              { id: 'm2', mentions: ['uid_khalid'], ts: T1 },
            ];
          }
          if (roomId === 'room2') throw new Error('offline');
          return [];
        },
      }
    );
    expect(counts.get('room1')).toBe(1);
    expect(counts.get('room2')).toBe(0);
    expect(counts.get('room3')).toBe(0);
  });
});

describe('shouldMarkRoomAsRead throttle', () => {
  test('first write allowed; within 30s skipped; after 30s allowed', () => {
    expect(shouldMarkRoomAsRead(null, 1000)).toBe(true);
    expect(shouldMarkRoomAsRead(1000, 1000 + 29_999)).toBe(false);
    expect(shouldMarkRoomAsRead(1000, 1000 + 30_000)).toBe(true);
  });
});
