// Requirement E — member list shows conflicting groups and a wrong count
// (SPEC-SCR §3.6). TDD RED: written against the intended API before the fix.
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RoomMembersPanel } from '../src/components/RoomMembersPanel';
import {
  buildMemberPanelEntries,
  compareMembersForDisplay,
  dedupeRoomMembers,
  partitionRoomMembersForPanel,
  type RoomMemberPanelEntry,
  type RoomPresenceRecord,
} from '../src/lib/presence';
import type { RoomMemberRecord } from '../src/services/rooms';
import { FirestoreRulesEvaluator, simTimestamp } from './helpers/rulesEvaluator';

const ROOM_RANKS = ['قائد', 'نائب', 'مشرف', 'عضو'];
const baseNow = Date.now();

function makeMember(
  overrides: Partial<RoomMemberRecord> & { id: string; name: string }
): RoomMemberRecord {
  return {
    rank: 'عضو',
    status: 'approved',
    roomCode: '99',
    preAllowed: false,
    isCreator: false,
    createdAt: new Date(baseNow - 100_000),
    updatedAt: new Date(baseNow - 100_000),
    ...overrides,
  };
}

function makePresence(
  overrides: Partial<RoomPresenceRecord> & { memberId: string }
): RoomPresenceRecord {
  return {
    id: overrides.memberId,
    uid: 'uid_x',
    name: 'عضو',
    rank: 'عضو',
    isCreator: false,
    isOnline: true,
    roomCode: '99',
    lastSeen: new Date(baseNow - 30_000),
    ...overrides,
  };
}

// The live «Ali teams» shape (SPEC-SCR §3.6.1): five distinct people,
// علي with TWO member docs (the B duplicate).
function aliTeamsMembers(): RoomMemberRecord[] {
  return [
    makeMember({
      id: 'm_ali_creator',
      name: 'علي',
      rank: 'قائد',
      isCreator: true,
      userId: 'uid_ali',
      createdAt: new Date(baseNow - 500_000),
    }),
    makeMember({
      id: 'm_ali_dup',
      name: 'علي',
      rank: 'قائد',
      isCreator: false,
      userId: 'uid_ali',
      createdAt: new Date(baseNow - 400_000),
    }),
    makeMember({ id: 'm_mouadh', name: 'معاذ', userId: 'uid_mouadh' }),
    makeMember({ id: 'm_fareem', name: 'فريم', userId: 'uid_fareem' }),
    makeMember({ id: 'm_munaffidh', name: 'المنفذ', userId: 'uid_munaffidh' }),
    makeMember({ id: 'm_sanad', name: 'سند', userId: 'uid_sanad' }),
  ];
}

describe('dedupeRoomMembers (SPEC-SCR §3.6.3.3)', () => {
  test('a duplicated member record counts as ONE person, creator doc preferred', () => {
    const deduped = dedupeRoomMembers(aliTeamsMembers());
    expect(deduped).toHaveLength(5);
    const ali = deduped.filter((m) => m.name === 'علي');
    expect(ali).toHaveLength(1);
    expect(ali[0]?.id).toBe('m_ali_creator');
    expect(ali[0]?.isCreator).toBe(true);
    expect(deduped.map((m) => m.name).sort()).toEqual([
      'المنفذ',
      'سند',
      'علي',
      'فريم',
      'معاذ',
    ]);
  });

  test('docs without a userId dedupe by normalized name; removed docs never survive', () => {
    const docs = [
      makeMember({ id: 'a', name: '  خالد  ' }),
      makeMember({ id: 'b', name: 'خالد' }),
      makeMember({ id: 'c', name: 'طارق', status: 'removed' }),
      makeMember({ id: 'd', name: 'سعيد' }),
    ];
    const deduped = dedupeRoomMembers(docs);
    expect(deduped.map((m) => m.id).sort()).toEqual(['a', 'd']);
  });

  test('two different people with the same name but different userIds stay separate', () => {
    const docs = [
      makeMember({ id: 'a', name: 'خالد', userId: 'uid_1' }),
      makeMember({ id: 'b', name: 'خالد', userId: 'uid_2' }),
    ];
    expect(dedupeRoomMembers(docs)).toHaveLength(2);
  });
});

describe('member order: creator first, then rank, then name (SPEC-SCR §3.6.3.6)', () => {
  test('compareMembersForDisplay follows the room rank list, not alphabetical rank names', () => {
    const members = [
      makeMember({ id: 'a', name: 'طارق', rank: 'عضو' }),
      makeMember({ id: 'b', name: 'خالد', rank: 'مشرف' }),
      makeMember({ id: 'c', name: 'علي', rank: 'قائد', isCreator: true }),
      makeMember({ id: 'd', name: 'سعيد', rank: 'عضو' }),
    ];
    const sorted = [...members].sort((x, y) =>
      compareMembersForDisplay(x, y, ROOM_RANKS)
    );
    expect(sorted.map((m) => m.name)).toEqual([
      'علي',
      'خالد',
      'سعيد',
      'طارق',
    ]);
    // Without a rank list the order falls back to creator first, then name.
    const sortedNoRanks = [...members].sort((x, y) =>
      compareMembersForDisplay(x, y)
    );
    expect(sortedNoRanks[0]?.name).toBe('علي');
  });
});

describe('partitionRoomMembersForPanel: one set, one order (SPEC-SCR §3.6.3.1-3)', () => {
  test('the Ali-teams room counts FIVE distinct people; online is a filtered view of the same ordered list', () => {
    const members = aliTeamsMembers();
    const presences = [
      makePresence({ memberId: 'm_ali_creator', uid: 'uid_ali', name: 'علي', rank: 'قائد', isCreator: true }),
      makePresence({ memberId: 'm_fareem', uid: 'uid_fareem', name: 'فريم' }),
      makePresence({ memberId: 'm_sanad', uid: 'uid_sanad', name: 'سند' }),
      makePresence({ memberId: 'm_mouadh', uid: 'uid_mouadh', name: 'معاذ' }),
    ];
    const partitioned = partitionRoomMembersForPanel(
      members,
      presences,
      baseNow,
      undefined,
      ROOM_RANKS
    );
    expect(partitioned.all).toHaveLength(5);
    expect(partitioned.all.map((e) => e.name)).toEqual([
      'علي',
      'المنفذ',
      'سند',
      'فريم',
      'معاذ',
    ]);
    // Online is the same ordered list filtered to who is online.
    expect(partitioned.online.map((e) => e.name)).toEqual([
      'علي',
      'سند',
      'فريم',
      'معاذ',
    ]);
    expect(partitioned.others.map((e) => e.name)).toEqual(['المنفذ']);
    // Union, no duplicates; each section keeps the full list's relative order.
    const allIds = partitioned.all.map((e) => e.memberId);
    expect(partitioned.online.length + partitioned.others.length).toBe(5);
    expect(
      new Set([
        ...partitioned.online.map((e) => e.memberId),
        ...partitioned.others.map((e) => e.memberId),
      ])
    ).toEqual(new Set(allIds));
    const isSubsequence = (sub: string[]) => {
      let i = 0;
      for (const id of allIds) {
        if (id === sub[i]) i++;
      }
      return i === sub.length;
    };
    expect(
      isSubsequence(partitioned.online.map((e) => e.memberId))
    ).toBe(true);
    expect(
      isSubsequence(partitioned.others.map((e) => e.memberId))
    ).toBe(true);
    // علي appears exactly once, online (creator doc), with the creator flag.
    const ali = partitioned.all.filter((e) => e.name === 'علي');
    expect(ali).toHaveLength(1);
    expect(ali[0]?.isCreator).toBe(true);
    expect(ali[0]?.isOnline).toBe(true);
  });

  test('a stale presence with no approved member doc conjures nothing; a removed member never appears', () => {
    const members = [
      makeMember({ id: 'm_ali', name: 'علي', isCreator: true, userId: 'uid_ali' }),
      makeMember({ id: 'm_gone', name: 'راحل', status: 'removed', userId: 'uid_gone' }),
    ];
    const presences = [
      makePresence({ memberId: 'm_ghost', uid: 'uid_ghost', name: 'شبح' }),
      makePresence({ memberId: 'm_gone', uid: 'uid_gone', name: 'راحل' }),
    ];
    const partitioned = partitionRoomMembersForPanel(members, presences, baseNow);
    expect(partitioned.all.map((e) => e.name)).toEqual(['علي']);
    expect(partitioned.online.map((e) => e.name)).toEqual([]);
  });

  test('presence attached to the duplicate doc id still marks the surviving entry online', () => {
    const members = aliTeamsMembers();
    const presences = [
      makePresence({ memberId: 'm_ali_dup', uid: 'uid_ali', name: 'علي', rank: 'قائد' }),
    ];
    const entries = buildMemberPanelEntries(members, presences, baseNow);
    const ali = entries.filter((e) => e.name === 'علي');
    expect(ali).toHaveLength(1);
    expect(ali[0]?.isOnline).toBe(true);
    expect(ali[0]?.memberId).toBe('m_ali_creator');
  });
});

describe('RoomMembersPanel: one list, creator tag (SPEC-SCR §3.6.3.2/4)', () => {
  test('the panel lists every person once, in order, with the creator tag and online dots', () => {
    const entries: RoomMemberPanelEntry[] = partitionRoomMembersForPanel(
      aliTeamsMembers(),
      [
        makePresence({ memberId: 'm_ali_creator', uid: 'uid_ali', name: 'علي', rank: 'قائد', isCreator: true }),
        makePresence({ memberId: 'm_sanad', uid: 'uid_sanad', name: 'سند' }),
      ],
      baseNow,
      undefined,
      ROOM_RANKS
    ).all;
    const html = renderToStaticMarkup(
      React.createElement(RoomMembersPanel, { entries, onClose: () => {} })
    );
    expect(html).toContain('كل الأعضاء');
    expect(html).toContain('متواجدون الآن');
    for (const name of ['علي', 'معاذ', 'فريم', 'المنفذ', 'سند']) {
      expect(html.split(name).length - 1).toBe(1);
    }
    expect(html).toContain('منشئ الغرفة');
    expect(html.split('منشئ الغرفة').length - 1).toBe(1);
    expect(html).toContain('data-online-dot="true"');
  });
});

describe('RoomPage drops the ownerUserId scoping (SPEC-SCR §3.6.3.5)', () => {
  test('RoomPage subscribes to the full member list, not only the viewer’s own docs', () => {
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, '../src/pages/RoomPage.tsx'),
      'utf-8'
    );
    expect(src).not.toContain('ownerUserId');
    expect(src).toContain('partitionedMembers.all');
  });

  test('a stale synced entry code is re-synced with the live code before the member unlocks', () => {
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, '../src/pages/RoomPage.tsx'),
      'utf-8'
    );
    // The member hydration branch compares the synced entry code with the
    // live member-doc code and upserts the entry with the live code.
    expect(src).toContain(
      'normalizeRoomCode(syncedUserRoom.roomCode) !== liveCode'
    );
    const memberBranch = src.slice(
      src.indexOf("syncedUserRoom.role === 'member'"),
      src.indexOf("syncedUserRoom.role === 'pending'")
    );
    expect(memberBranch).toContain('await upsertUserRoomEntry');
    expect(memberBranch).toContain("role: 'member'");
    expect(memberBranch).toContain('roomCode: liveCode');
  });
});

describe('members list rules: approved members can list, others cannot (SPEC-SCR §3.6.3.5)', () => {
  const rulesPath = path.resolve(import.meta.dirname, '..', 'firestore.rules');
  const evaluator = new FirestoreRulesEvaluator(rulesPath);
  const NOW = 1700000000000;
  const TS_NOW = simTimestamp(NOW);
  const TS_OLD = simTimestamp(NOW - 60000);
  const ROOM_ID = 'room_99';
  const ROOM_CODE = 'LIVE99';
  const CREATOR_UID = 'uid_creator_1';
  const MEMBER_UID = 'uid_member_2';
  const VISITOR_UID = 'uid_visitor_3';
  const SUSPENDED_UID = 'uid_suspended_5';
  const DEVELOPER_UID = 'uid_dev_0';

  function buildDb(): Map<string, Record<string, unknown>> {
    const db = new Map<string, Record<string, unknown>>();
    db.set('platformConfig/developer', {
      uid: DEVELOPER_UID,
      username: 'ali_dev',
      createdAt: TS_OLD,
    });
    for (const [uid, uname, status, isDev] of [
      [DEVELOPER_UID, 'ali_dev', 'active', true],
      [CREATOR_UID, 'creator1', 'active', false],
      [MEMBER_UID, 'member2', 'active', false],
      [VISITOR_UID, 'visitor3', 'active', false],
      [SUSPENDED_UID, 'suspended5', 'suspended', false],
    ] as const) {
      db.set(`users/${uid}`, {
        uid,
        username: uname,
        usernameLower: uname,
        displayName: uname,
        isDeveloper: isDev,
        status,
        createdAt: TS_OLD,
        updatedAt: TS_OLD,
      });
    }
    db.set(`rooms/${ROOM_ID}`, {
      name: 'غرفة الاختبار',
      code: ROOM_CODE,
      creatorToken: 'CREATOR_TOKEN_1234567890ABCD',
      creatorUid: CREATOR_UID,
      ranks: ['قائد', 'مشرف', 'عضو'],
      createdAt: TS_OLD,
    });
    db.set(`rooms/${ROOM_ID}/members/mem_creator`, {
      name: 'المنشئ',
      rank: 'قائد',
      status: 'approved',
      roomCode: ROOM_CODE,
      preAllowed: true,
      isCreator: true,
      userId: CREATOR_UID,
      proofId: 'init_proof',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    db.set(`rooms/${ROOM_ID}/members/mem_member2`, {
      name: 'خالد',
      rank: 'عضو',
      status: 'approved',
      roomCode: ROOM_CODE,
      preAllowed: false,
      isCreator: false,
      userId: MEMBER_UID,
      proofId: 'approve_proof_1',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    return db;
  }

  function withUserRoom(
    db: Map<string, Record<string, unknown>>,
    uid: string,
    entry: Record<string, unknown>
  ) {
    db.set(`users/${uid}/rooms/${ROOM_ID}`, {
      roomId: ROOM_ID,
      roomName: 'غرفة الاختبار',
      role: 'member',
      roomCode: ROOM_CODE,
      memberName: 'عضو',
      updatedAt: TS_OLD,
      ...entry,
    });
    return db;
  }

  test('an approved member with a synced entry lists the full member list', () => {
    // Fix round (REVIEW F1): the entry must point at the member's real
    // approved member doc — the memberId is the unforgeable anchor.
    const db = withUserRoom(buildDb(), MEMBER_UID, { memberId: 'mem_member2' });
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/members`,
        { roomCode: ROOM_CODE },
        { uid: MEMBER_UID },
        NOW
      )
    ).toBe(true);
  });

  test('REVIEW F1: a non-member with a self-written role member + live-code entry must NOT list (forged entry)', () => {
    const db = buildDb();
    // The forgery itself is owner-writable with shape-only validation —
    // what must fail is the list it used to unlock.
    const forgedEntry = {
      roomId: ROOM_ID,
      roomName: 'غرفة الاختبار',
      role: 'member',
      roomCode: ROOM_CODE,
      memberName: 'visitor3',
      updatedAt: TS_NOW,
    };
    expect(
      evaluator.canCreate(
        db,
        `users/${VISITOR_UID}/rooms/${ROOM_ID}`,
        forgedEntry,
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(true);
    withUserRoom(db, VISITOR_UID, {});
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/members`,
        { roomCode: ROOM_CODE },
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(false);
    // And with no filter at all — including removed member docs.
    expect(
      evaluator.canList(db, `rooms/${ROOM_ID}/members`, {}, { uid: VISITOR_UID }, NOW)
    ).toBe(false);
  });

  test('an entry whose memberId points at another user’s approved doc must NOT list', () => {
    const db = withUserRoom(buildDb(), VISITOR_UID, { memberId: 'mem_member2' });
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/members`,
        { roomCode: ROOM_CODE },
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(false);
  });

  test('an entry whose memberId points at a removed doc must NOT list', () => {
    const db = buildDb();
    db.set(`rooms/${ROOM_ID}/members/mem_removed`, {
      name: 'مطرود',
      rank: 'عضو',
      status: 'removed',
      roomCode: ROOM_CODE,
      preAllowed: false,
      isCreator: false,
      userId: VISITOR_UID,
      proofId: 'p2',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    withUserRoom(db, VISITOR_UID, { memberId: 'mem_removed' });
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/members`,
        { roomCode: ROOM_CODE },
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(false);
  });

  test('a non-member (no synced entry) cannot list members', () => {
    const db = buildDb();
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/members`,
        { roomCode: ROOM_CODE },
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(false);
  });

  test('pending / removed / stale-code entries cannot list members', () => {
    const pending = withUserRoom(buildDb(), MEMBER_UID, { role: 'pending' });
    expect(
      evaluator.canList(pending, `rooms/${ROOM_ID}/members`, { roomCode: ROOM_CODE }, { uid: MEMBER_UID }, NOW)
    ).toBe(false);
    const removed = withUserRoom(buildDb(), MEMBER_UID, { role: 'removed' });
    expect(
      evaluator.canList(removed, `rooms/${ROOM_ID}/members`, { roomCode: ROOM_CODE }, { uid: MEMBER_UID }, NOW)
    ).toBe(false);
    const staleCode = withUserRoom(buildDb(), MEMBER_UID, { roomCode: 'OLDCODE' });
    expect(
      evaluator.canList(staleCode, `rooms/${ROOM_ID}/members`, { roomCode: ROOM_CODE }, { uid: MEMBER_UID }, NOW)
    ).toBe(false);
  });

  test('a suspended member cannot list members; creator and developer still can', () => {
    const suspended = withUserRoom(buildDb(), SUSPENDED_UID, {});
    expect(
      evaluator.canList(suspended, `rooms/${ROOM_ID}/members`, { roomCode: ROOM_CODE }, { uid: SUSPENDED_UID }, NOW)
    ).toBe(false);
    const db = buildDb();
    expect(
      evaluator.canList(db, `rooms/${ROOM_ID}/members`, { roomCode: ROOM_CODE }, { uid: CREATOR_UID }, NOW)
    ).toBe(true);
    expect(
      evaluator.canList(db, `rooms/${ROOM_ID}/members`, { roomCode: ROOM_CODE }, { uid: DEVELOPER_UID }, NOW)
    ).toBe(true);
  });
});
