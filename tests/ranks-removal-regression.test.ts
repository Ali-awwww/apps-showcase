// RANKS-REMOVAL §7.3 regression tests (SPEC-RANKS-REMOVAL-1.0.0).
// One test per item; each asserts the rank-free behaviour end to end.
import { afterAll, describe, expect, mock, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CreateRoomPage } from '../src/pages/CreateRoomPage';
import { JoinRequestsPage } from '../src/pages/JoinRequestsPage';
import { RoomSettingsPage } from '../src/pages/RoomSettingsPage';
import { RoomsPage } from '../src/pages/RoomsPage';
import { RoomMembersPanel } from '../src/components/RoomMembersPanel';
import { buildWebhookPayload } from '../functions/api/_lib/webhook-deliver';
import type { AuthSessionState } from '../src/services/auth';
import type {
  RoomMemberRecord,
  RoomSettingsBatchOp,
} from '../src/services/rooms';
import type { RoomMemberPanelEntry } from '../src/lib/presence';
import {
  FirestoreRulesEvaluator,
  simTimestamp,
  type BatchWriteSpec,
} from './helpers/rulesEvaluator';

// ---- Firestore fake (tests 1 + 3 only) ------------------------------------
// Mock pattern follows tests/chatapi-fix1-client-auth.test.ts: snapshot the
// real modules first, register the mocks, restore in afterAll
// (mock.module is process-global and mock.restore() does not un-mock).
const realFirebase: Record<string, unknown> = {
  ...(await import('../src/lib/firebase')),
};
const realFirestore: Record<string, unknown> = {
  ...(await import('firebase/firestore')),
};

const fakeAuth = {
  currentUser: { uid: 'uid_creator', getIdToken: async () => 'tok' } as unknown as {
    uid: string;
    getIdToken: () => Promise<string>;
  },
  authStateReady: async () => {},
};

type FakeRef = { path: string; id: string };
type FakeColl = { __coll: true; path: string };
const batchWrites: Array<{ path: string; data: Record<string, unknown> }> =
  [];
const fakeDocData = new Map<string, Record<string, unknown> | null>();
let autoIdSeq = 0;

function fakeCollection(_db: unknown, ...segments: string[]): FakeColl {
  return { __coll: true, path: segments.join('/') };
}
function fakeDoc(first: unknown, ...rest: string[]): FakeRef {
  if (typeof first === 'object' && first !== null && '__coll' in first) {
    const coll = first as FakeColl;
    const id = rest[0] ?? `auto_${++autoIdSeq}`;
    return { path: `${coll.path}/${id}`, id };
  }
  const segments = rest;
  return { path: segments.join('/'), id: segments[segments.length - 1] ?? '' };
}
function fakeSnap(ref: FakeRef) {
  const data = fakeDocData.get(ref.path) ?? null;
  return {
    exists: () => data !== null,
    id: ref.id,
    data: () => data,
  };
}

mock.module('../src/lib/firebase', () => ({
  ...realFirebase,
  auth: fakeAuth,
  db: {},
}));
mock.module('firebase/firestore', () => ({
  ...realFirestore,
  collection: fakeCollection,
  doc: fakeDoc,
  writeBatch: () => ({
    set: (ref: FakeRef, data: Record<string, unknown>) => {
      batchWrites.push({ path: ref.path, data });
    },
    commit: async () => {},
  }),
  serverTimestamp: () => ({ __serverTimestamp: true }),
  getDoc: async (ref: FakeRef) => fakeSnap(ref),
  onSnapshot: (
    ref: FakeRef,
    onNext: (snap: ReturnType<typeof fakeSnap>) => void
  ) => {
    onNext(fakeSnap(ref));
    return () => {};
  },
  getDocs: async () => ({ docs: [], empty: true, forEach: () => {} }),
  setDoc: async () => {},
  updateDoc: async () => {},
  deleteDoc: async () => {},
  query: (...args: unknown[]) => ({ __query: args }),
  where: (...args: unknown[]) => ({ __where: args }),
  orderBy: (...args: unknown[]) => ({ __orderBy: args }),
  limit: (...args: unknown[]) => ({ __limit: args }),
  deleteField: () => ({ __deleteField: true }),
  // NOTE: Timestamp is intentionally NOT stubbed — the real class is a
  // constructor the Firestore internals use once the mock re-points live
  // bindings; a plain-object stub crashes initialization.
}));

const {
  approveJoinRequest,
  createRoom,
  getRoomPublicInfo,
  subscribeRoomPublicInfo,
  submitJoinRequest,
  updateRoomSettings,
  verifyRoomCodeAndFetchMembers,
  sendRoomMessage,
  editOwnMessage,
  deleteMessage,
} = await import('../src/services/rooms');

afterAll(() => {
  mock.module('../src/lib/firebase', () => realFirebase);
  mock.module('firebase/firestore', () => realFirestore);
});

function makeAuthSession(profile: Record<string, unknown>): AuthSessionState {
  return {
    authReady: true,
    user: { uid: 'uid_creator' },
    profile: {
      uid: 'uid_creator',
      username: 'creator1',
      usernameLower: 'creator1',
      displayName: 'علي',
      isDeveloper: false,
      status: 'active',
      createdAt: new Date(1000),
      updatedAt: new Date(1000),
      ...profile,
    },
    isIncompleteAccount: false,
    isOrphan: false,
  } as unknown as AuthSessionState;
}

describe('RANKS-REMOVAL §7.3 regression', () => {
  test('1. createRoom with no ranks: room/roomSearch docs have no ranks, creator member doc has no rank/preAllowed, creator entry has no rank', async () => {
    batchWrites.length = 0;
    fakeDocData.clear();
    const result = await createRoom({
      name: 'غرفة الاختبار',
      code: 'ABCD1234',
      description: 'وصف',
      creatorName: 'علي',
    });
    expect(result.roomId).toBeTruthy();
    expect('ranks' in result).toBe(false);
    const roomDoc = batchWrites.find((w) => w.path === `rooms/${result.roomId}`);
    const searchDoc = batchWrites.find(
      (w) => w.path === `roomSearch/${result.roomId}`
    );
    const memberDoc = batchWrites.find((w) =>
      w.path.startsWith(`rooms/${result.roomId}/members/`)
    );
    const userEntry = batchWrites.find(
      (w) => w.path === `users/uid_creator/rooms/${result.roomId}`
    );
    const historyDoc = batchWrites.find((w) =>
      w.path.startsWith(`rooms/${result.roomId}/memberHistory/`)
    );
    expect(roomDoc).not.toBe(undefined);
    expect('ranks' in (roomDoc?.data ?? {})).toBe(false);
    expect(searchDoc).not.toBe(undefined);
    expect('ranks' in (searchDoc?.data ?? {})).toBe(false);
    expect(memberDoc).not.toBe(undefined);
    expect('rank' in (memberDoc?.data ?? {})).toBe(false);
    expect('preAllowed' in (memberDoc?.data ?? {})).toBe(false);
    expect(userEntry).not.toBe(undefined);
    expect('rank' in (userEntry?.data ?? {})).toBe(false);
    expect(historyDoc).not.toBe(undefined);
    expect('rank' in (historyDoc?.data ?? {})).toBe(false);
    // Nothing written anywhere carries a rank key.
    for (const w of batchWrites) {
      expect(JSON.stringify(w.data)).not.toContain('"rank"');
      expect(JSON.stringify(w.data)).not.toContain('ranks');
      expect(JSON.stringify(w.data)).not.toContain('preAllowed');
    }
  });

  test('2. updateRoomSettings without ranks/allowedMembers updates name/code + syncs member roomCodes; a legacy room with stored ranks does not throw', async () => {
    const committed: RoomSettingsBatchOp[][] = [];
    let idSeq = 0;
    const result = await updateRoomSettings(
      {
        roomId: 'room-99',
        oldCode: 'OLD11111',
        creatorToken: 'TOKEN_1234567890123456',
        name: 'غرفة ٩٩',
        code: 'NEW99999',
      },
      {
        getCallerUid: () => 'uid-creator',
        readCreatorUserRoom: async () => ({
          exists: true,
          roomCode: 'OLD11111',
        }),
        // Legacy room doc: still carries a stored ranks list.
        readRoomDoc: async () => ({
          name: 'غرفة ٩٩',
          code: 'OLD11111',
          ranks: ['قائد', 'عضو'],
          creatorUid: 'uid-creator',
        }),
        listAllMembers: async () => [
          {
            id: 'creator-1',
            name: 'أبو معاذ',
            status: 'approved',
            roomCode: 'OLD11111',
            isCreator: true,
            createdAt: new Date(1000),
            updatedAt: new Date(1000),
          },
          {
            id: 'member-2',
            name: 'خالد',
            status: 'approved',
            roomCode: 'OLD11111',
            isCreator: false,
            createdAt: new Date(1000),
            updatedAt: new Date(1000),
          },
        ] as RoomMemberRecord[],
        collectSubcollectionCodeDocs: async (_roomId, sub) =>
          sub === 'messages'
            ? [{ subcollection: 'messages', id: 'msg-1', roomCode: 'OLD11111' }]
            : [],
        allocateDocId: () => `doc-${++idSeq}`,
        commitBatchOps: async (ops) => {
          committed.push(ops);
        },
        saveLocalCreatorSession: () => {},
      }
    );
    expect(result.code).toBe('NEW99999');
    expect('ranks' in result).toBe(false);
    const allOps = committed.flat();
    expect(allOps.length).toBeGreaterThan(0);
    for (const op of allOps) {
      const data = (op as { data?: Record<string, unknown> }).data ?? {};
      expect('ranks' in data).toBe(false);
      expect('rank' in data).toBe(false);
      expect('preAllowed' in data).toBe(false);
    }
    // Member roomCodes were synced to the new code.
    const memberOps = allOps.filter(
      (op) =>
        op.collectionPath === 'rooms/room-99/members' && op.kind === 'update'
    );
    expect(memberOps.length).toBe(2);
    for (const op of memberOps) {
      expect(
        (op as { data: Record<string, unknown> }).data.roomCode
      ).toBe('NEW99999');
    }
  });

  test('3. legacy room with a ranks field still opens via getRoomPublicInfo / subscribeRoomPublicInfo (ranks ignored)', async () => {
    fakeDocData.clear();
    fakeDocData.set('roomSearch/room_legacy', {
      name: 'غرفة قديمة',
      description: 'وصف قديم',
      // Legacy stored field — the client must ignore it, not require it.
      ranks: ['قائد', 'مشرف', 'عضو'],
      createdAt: new Date(1000),
    });
    const info = await getRoomPublicInfo('room_legacy');
    expect(info).not.toBeNull();
    expect(info?.name).toBe('غرفة قديمة');
    expect('ranks' in (info ?? {})).toBe(false);
    let seen: unknown = undefined;
    const unsub = subscribeRoomPublicInfo('room_legacy', (next) => {
      seen = next;
    });
    expect(seen).not.toBeNull();
    expect((seen as { name?: string }).name).toBe('غرفة قديمة');
    expect('ranks' in (seen as Record<string, unknown>)).toBe(false);
    unsub();
  });

  test('4. a member doc without rank/preAllowed is still a member (verifyRoomCodeAndFetchMembers includes them)', async () => {
    const members = await verifyRoomCodeAndFetchMembers('room-99', '99', {
      readRoomDoc: async () => ({ code: '99' }),
      queryMembersByCode: async () => [
        {
          id: 'm1',
          name: 'خالد',
          status: 'approved',
          roomCode: '99',
          isCreator: false,
          createdAt: new Date(1000),
          updatedAt: new Date(1000),
        } as RoomMemberRecord,
      ],
    });
    expect(members).toHaveLength(1);
    expect(members[0]?.name).toBe('خالد');
    expect('rank' in (members[0] ?? {})).toBe(false);
  });

  test('5. join by code end to end: code -> join request (no requestedRank) -> approval -> member doc (no rank) -> message (no senderRank) -> owner edit / creator delete work', async () => {
    // Join request.
    let requestPayload: Record<string, unknown> | null = null;
    const join = await submitJoinRequest('room_1', '99', 'خالد', 'غرفة الاختبار', undefined, {
      getUid: () => 'uid_visitor',
      fetchMembers: async () => [],
      createJoinRequestDoc: async (_roomId, payload) => {
        requestPayload = payload as Record<string, unknown>;
        return 'req_1';
      },
      syncUserRoom: async () => {},
    });
    expect(join.kind).toBe('pending');
    expect(join.requestId).toBe('req_1');
    expect('requestedRank' in (requestPayload ?? {})).toBe(false);

    // Approval (no legacy doc to reclaim).
    const ops: RoomSettingsBatchOp[] = [];
    let seq = 0;
    const approved = await approveJoinRequest(
      'room_1',
      '99',
      'CREATOR_TOKEN_1234567890ABCD',
      {
        id: 'req_1',
        name: 'خالد',
        uid: 'uid_visitor',
        createdAt: null,
      },
      {
        listMembers: async () => [],
        allocateDocId: () => `doc_${++seq}`,
        commitBatchOps: async (captured) => {
          ops.push(...captured);
        },
        ensureIconClaim: async () => true,
      }
    );
    expect(approved.memberId).toBeTruthy();
    const memberSets = ops.filter(
      (op) =>
        op.kind === 'set' && op.collectionPath === 'rooms/room_1/members'
    );
    expect(memberSets).toHaveLength(1);
    const memberData = (
      memberSets[0] as unknown as { data: Record<string, unknown> }
    ).data;
    expect('rank' in memberData).toBe(false);
    expect('preAllowed' in memberData).toBe(false);
    const decisionSets = ops.filter(
      (op) =>
        op.kind === 'set' && op.collectionPath === 'rooms/room_1/decisions'
    );
    expect(decisionSets).toHaveLength(1);
    expect(
      'rank' in
        (decisionSets[0] as unknown as { data: Record<string, unknown> }).data
    ).toBe(false);

    // Message (no senderRank written).
    let messagePayload: Record<string, unknown> | null = null;
    const sent = await sendRoomMessage(
      'room_1',
      '99',
      { senderName: 'خالد', memberId: approved.memberId, text: 'مرحبا' },
      {
        getSenderUid: () => 'uid_visitor',
        writeMessageDoc: async (_roomId, payload) => {
          messagePayload = payload;
          return 'msg_1';
        },
      }
    );
    expect(sent.messageId).toBe('msg_1');
    expect('senderRank' in (messagePayload ?? {})).toBe(false);

    // Owner edit + creator delete.
    let editPatch: unknown = null;
    await editOwnMessage('room_1', '99', 'msg_1', { text: 'مرحبا مجدداً' }, {
      getUid: () => 'uid_visitor',
      readMessage: async () => ({
        id: 'msg_1',
        senderName: 'خالد',
        memberId: approved.memberId,
        senderUid: 'uid_visitor',
        text: 'مرحبا',
        roomCode: '99',
        ts: new Date(1000),
      }),
      updateMessage: async (_roomId, _messageId, patch) => {
        editPatch = patch;
      },
    });
    expect((editPatch as { text?: string })?.text).toBe('مرحبا مجدداً');
    let deleted = '';
    await deleteMessage('room_1', '99', 'msg_1', {
      getUid: () => 'uid_creator',
      readMessage: async () => ({
        id: 'msg_1',
        senderName: 'خالد',
        memberId: approved.memberId,
        senderUid: 'uid_visitor',
        text: 'مرحبا',
        roomCode: '99',
        ts: new Date(1000),
      }),
      readRoom: async () => ({ creatorUid: 'uid_creator' }),
      deleteMessageDoc: async (_roomId, messageId) => {
        deleted = messageId;
      },
    });
    expect(deleted).toBe('msg_1');
  });

  test('6. buildWebhookPayload output has no senderRank key', () => {
    const payload = buildWebhookPayload(
      'room1',
      'غرفة',
      {
        id: 'm1',
        senderName: 'علي',
        text: 'مرحباً',
        ts: new Date(1000),
        mentions: [],
      },
      2000
    );
    expect('senderRank' in (payload.message as Record<string, unknown>)).toBe(
      false
    );
    expect(JSON.stringify(payload)).not.toContain('senderRank');
  });

  test('7. legacy pre-allowed reclaim: approval attaches userId to the matching userId-less doc (no duplicate); with no such doc exactly one fresh member doc is created', async () => {
    const legacyDoc: RoomMemberRecord = {
      id: 'm_old',
      name: 'خالد',
      status: 'approved',
      roomCode: 'LIVE99',
      isCreator: false,
      createdAt: null,
      updatedAt: null,
    };
    const ops: RoomSettingsBatchOp[] = [];
    let seq = 0;
    const reclaimed = await approveJoinRequest(
      'room_1',
      'LIVE99',
      'CREATOR_TOKEN_1234567890ABCD',
      { id: 'req_1', name: 'خالد', uid: 'uid_visitor', createdAt: null },
      {
        listMembers: async () => [legacyDoc],
        allocateDocId: () => `doc_${++seq}`,
        commitBatchOps: async (captured) => {
          ops.push(...captured);
        },
        ensureIconClaim: async () => true,
      }
    );
    expect(reclaimed.memberId).toBe('m_old');
    expect(
      ops.filter(
        (op) =>
          op.kind === 'set' && op.collectionPath === 'rooms/room_1/members'
      )
    ).toHaveLength(0);
    const updates = ops.filter(
      (op) =>
        op.kind === 'update' &&
        op.collectionPath === 'rooms/room_1/members' &&
        op.docId === 'm_old'
    );
    expect(updates).toHaveLength(1);
    expect(
      (updates[0] as unknown as { data: Record<string, unknown> }).data.userId
    ).toBe('uid_visitor');
    expect(
      'rank' in
        (updates[0] as unknown as { data: Record<string, unknown> }).data
    ).toBe(false);

    // No matching doc -> exactly one fresh member doc.
    const ops2: RoomSettingsBatchOp[] = [];
    let seq2 = 0;
    const fresh = await approveJoinRequest(
      'room_1',
      'LIVE99',
      'CREATOR_TOKEN_1234567890ABCD',
      { id: 'req_2', name: 'سارة', uid: 'uid_sara', createdAt: null },
      {
        listMembers: async () => [legacyDoc],
        allocateDocId: () => `doc_${++seq2}`,
        commitBatchOps: async (captured) => {
          ops2.push(...captured);
        },
        ensureIconClaim: async () => true,
      }
    );
    expect(fresh.memberId).not.toBe('m_old');
    expect(
      ops2.filter(
        (op) =>
          op.kind === 'set' && op.collectionPath === 'rooms/room_1/members'
      )
    ).toHaveLength(1);
  });
});

describe('RANKS-REMOVAL §7.3.8 rules evaluator', () => {
  const rulesPath = path.resolve(import.meta.dirname, '..', 'firestore.rules');
  const evaluator = new FirestoreRulesEvaluator(rulesPath);
  const NOW = 1700000000000;
  const TS_NOW = simTimestamp(NOW);
  const TS_OLD = simTimestamp(NOW - 60000);
  const CREATOR_UID = 'uid_creator_1';
  const MEMBER_UID = 'uid_member_2';
  const VISITOR_UID = 'uid_visitor_3';
  const DEVELOPER_UID = 'uid_dev_0';
  const CREATOR_TOKEN = 'CREATOR_TOKEN_1234567890ABCD';
  const ROOM_ID = 'room_99';

  // Legacy stored docs: they still carry the rank fields in storage.
  function buildLegacyDb(): Map<string, Record<string, unknown>> {
    const db = new Map<string, Record<string, unknown>>();
    db.set('platformConfig/developer', {
      uid: DEVELOPER_UID,
      username: 'ali_dev',
      createdAt: TS_OLD,
    });
    for (const [uid, uname, isDev] of [
      [DEVELOPER_UID, 'ali_dev', true],
      [CREATOR_UID, 'creator1', false],
      [MEMBER_UID, 'member2', false],
      [VISITOR_UID, 'visitor3', false],
    ] as const) {
      db.set(`users/${uid}`, {
        uid,
        username: uname,
        usernameLower: uname,
        displayName: uname,
        isDeveloper: isDev,
        status: 'active',
        createdAt: TS_OLD,
        updatedAt: TS_OLD,
      });
    }
    db.set(`rooms/${ROOM_ID}`, {
      name: 'غرفة الاختبار',
      description: 'وصف الغرفة',
      code: 'LIVE99',
      creatorToken: CREATOR_TOKEN,
      creatorUid: CREATOR_UID,
      ranks: ['قائد', 'مشرف', 'عضو'],
      createdAt: TS_OLD,
    });
    db.set(`roomSearch/${ROOM_ID}`, {
      name: 'غرفة الاختبار',
      description: 'وصف الغرفة',
      ranks: ['قائد', 'مشرف', 'عضو'],
      createdAt: TS_OLD,
    });
    db.set(`rooms/${ROOM_ID}/members/mem_creator`, {
      name: 'المنشئ',
      rank: 'قائد',
      status: 'approved',
      roomCode: 'LIVE99',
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
      roomCode: 'LIVE99',
      preAllowed: false,
      isCreator: false,
      userId: MEMBER_UID,
      proofId: 'approve_proof_1',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    db.set(`rooms/${ROOM_ID}/joinRequests/req_member2`, {
      name: 'خالد',
      requestedRank: 'عضو',
      roomCode: 'LIVE99',
      uid: MEMBER_UID,
      createdAt: TS_OLD,
    });
    db.set(`rooms/${ROOM_ID}/messages/msg_1`, {
      senderName: 'خالد',
      senderRank: 'عضو',
      memberId: 'mem_member2',
      senderUid: MEMBER_UID,
      text: 'مرحبا بالجميع',
      roomCode: 'LIVE99',
      ts: TS_OLD,
    });
    return db;
  }

  test('room create WITH ranks is denied; without ranks it allows', () => {
    const db = buildLegacyDb();
    const searchBatch: BatchWriteSpec[] = [
      {
        op: 'create',
        path: 'roomSearch/room_new',
        data: { name: 'غرفة جديدة', createdAt: TS_NOW },
      },
    ];
    const withRanks = {
      name: 'غرفة جديدة',
      code: 'NEW12345',
      creatorToken: 'CREATOR_TOKEN_1234567890ABCD',
      creatorUid: CREATOR_UID,
      ranks: ['قائد', 'عضو'],
      createdAt: TS_NOW,
    };
    expect(
      evaluator.canCreate(db, 'rooms/room_new', withRanks, { uid: CREATOR_UID }, searchBatch, NOW)
    ).toBe(false);
    const { ranks: _dropped, ...withoutRanks } = withRanks;
    expect(
      evaluator.canCreate(db, 'rooms/room_new', withoutRanks, { uid: CREATOR_UID }, searchBatch, NOW)
    ).toBe(true);
  });

  test('member create WITH rank/preAllowed is denied; without them it allows', () => {
    const db = buildLegacyDb();
    const proof: BatchWriteSpec = {
      op: 'create',
      path: `rooms/${ROOM_ID}/creatorProofs/proof_add_1`,
      data: {
        creatorToken: CREATOR_TOKEN,
        action: 'add_member',
        targetId: 'mem_new',
        ts: TS_NOW,
      },
    };
    const base = {
      name: 'جديد',
      status: 'approved',
      roomCode: 'LIVE99',
      isCreator: false,
      userId: VISITOR_UID,
      proofId: 'proof_add_1',
      createdAt: TS_NOW,
      updatedAt: TS_NOW,
    };
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/members/mem_new`,
        { ...base, rank: 'عضو' },
        { uid: CREATOR_UID },
        [proof],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/members/mem_new`,
        { ...base, preAllowed: false },
        { uid: CREATOR_UID },
        [proof],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/members/mem_new`,
        base,
        { uid: CREATOR_UID },
        [proof],
        NOW
      )
    ).toBe(true);
  });

  test('message create WITH senderRank is denied; without it it allows', () => {
    const db = buildLegacyDb();
    const base = {
      senderName: 'خالد',
      memberId: 'mem_member2',
      senderUid: MEMBER_UID,
      text: 'رسالة جديدة',
      roomCode: 'LIVE99',
      ts: TS_NOW,
    };
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/messages/msg_new`,
        { ...base, senderRank: 'عضو' },
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/messages/msg_new`,
        base,
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(true);
  });

  test('join-request create WITH requestedRank is denied; without it it allows', () => {
    const db = buildLegacyDb();
    const base = {
      name: 'زائر جديد',
      roomCode: 'LIVE99',
      uid: VISITOR_UID,
      createdAt: TS_NOW,
    };
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/joinRequests/req_new`,
        { ...base, requestedRank: 'عضو' },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/joinRequests/req_new`,
        base,
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(true);
  });

  test('legacy docs still pass update validation: owner message edit, member roomCode sync, room settings update', () => {
    const db = buildLegacyDb();

    // Owner edits a legacy message that still carries senderRank.
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}/messages/msg_1`,
        {
          senderName: 'خالد',
          senderRank: 'عضو',
          memberId: 'mem_member2',
          senderUid: MEMBER_UID,
          text: 'مرحبا بالجميع (معدلة)',
          roomCode: 'LIVE99',
          edited: true,
          ts: TS_OLD,
        },
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(true);

    // Creator syncs a legacy member's roomCode (proof + room code move in batch).
    const syncProof: BatchWriteSpec = {
      op: 'create',
      path: `rooms/${ROOM_ID}/creatorProofs/proof_sync_1`,
      data: {
        creatorToken: CREATOR_TOKEN,
        action: 'update_room_settings',
        targetId: 'mem_member2',
        ts: TS_NOW,
      },
    };
    const roomMove: BatchWriteSpec = {
      op: 'update',
      path: `rooms/${ROOM_ID}`,
      data: {
        name: 'غرفة الاختبار',
        description: 'وصف الغرفة',
        code: 'NEW99',
        creatorToken: CREATOR_TOKEN,
        creatorUid: CREATOR_UID,
        ranks: ['قائد', 'مشرف', 'عضو'],
        createdAt: TS_OLD,
        updatedAt: TS_NOW,
        proofId: 'proof_sync_1',
      },
    };
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}/members/mem_member2`,
        {
          name: 'خالد',
          rank: 'عضو',
          status: 'approved',
          roomCode: 'NEW99',
          preAllowed: false,
          isCreator: false,
          userId: MEMBER_UID,
          proofId: 'proof_sync_1',
          createdAt: TS_OLD,
          updatedAt: TS_NOW,
        },
        { uid: CREATOR_UID },
        [syncProof, roomMove],
        NOW
      )
    ).toBe(true);

    // Creator updates settings on the legacy room (stored ranks kept).
    const settingsProof: BatchWriteSpec = {
      op: 'create',
      path: `rooms/${ROOM_ID}/creatorProofs/proof_settings_1`,
      data: {
        creatorToken: CREATOR_TOKEN,
        action: 'update_room_settings',
        targetId: ROOM_ID,
        ts: TS_NOW,
      },
    };
    const nextRoomData = {
      name: 'اسم جديد',
      description: 'وصف محدث',
      code: 'NEW77',
      creatorToken: CREATOR_TOKEN,
      creatorUid: CREATOR_UID,
      ranks: ['قائد', 'مشرف', 'عضو'],
      createdAt: TS_OLD,
      updatedAt: TS_NOW,
      proofId: 'proof_settings_1',
    };
    const nextSearchData = {
      name: 'اسم جديد',
      description: 'وصف محدث',
      ranks: ['قائد', 'مشرف', 'عضو'],
      createdAt: TS_OLD,
      updatedAt: TS_NOW,
    };
    const settingsBatch: BatchWriteSpec[] = [
      settingsProof,
      { op: 'update', path: `rooms/${ROOM_ID}`, data: nextRoomData },
      { op: 'update', path: `roomSearch/${ROOM_ID}`, data: nextSearchData },
    ];
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}`,
        nextRoomData,
        { uid: CREATOR_UID },
        settingsBatch,
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canUpdate(
        db,
        `roomSearch/${ROOM_ID}`,
        nextSearchData,
        { uid: CREATOR_UID },
        settingsBatch,
        NOW
      )
    ).toBe(true);
  });
});

describe('RANKS-REMOVAL §7.3.9 UI pages render no rank', () => {
  test('CreateRoomPage renders no ranks section and no allowlist section', () => {
    const html = renderToStaticMarkup(
      React.createElement(CreateRoomPage, {
        authSession: makeAuthSession({}),
        onBackHome: () => {},
        onBackRooms: () => {},
        onRoomCreated: () => {},
      })
    );
    expect(html).toContain('أنشئ غرفة');
    expect(html).not.toContain('قائمة الرتب');
    expect(html).not.toContain('أسماء الأعضاء المسموح');
    expect(html).not.toContain('الرتبة');
    expect(html).not.toContain('<select');
  });

  test('RoomSettingsPage renders no ranks/allowlist section (static render + source)', () => {
    const html = renderToStaticMarkup(
      React.createElement(RoomSettingsPage, {
        roomId: 'room_1',
        authSession: makeAuthSession({}),
        userRooms: [],
        onBackRoom: () => {},
        onBackRooms: () => {},
        onSaved: () => {},
      })
    );
    expect(html).not.toContain('قائمة الرتب');
    expect(html).not.toContain('أسماء الأعضاء المسموح');
    expect(html).not.toContain('الرتبة');
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, '../src/pages/RoomSettingsPage.tsx'),
      'utf-8'
    );
    expect(src).not.toContain('قائمة الرتب');
    expect(src).not.toContain('أسماء الأعضاء المسموح');
    expect(src).not.toContain('EditableAllowedMember');
  });

  test('RoomMembersPanel renders no rank text and no rank select; the creator remove button is still present', () => {
    const entries: RoomMemberPanelEntry[] = [
      {
        memberId: 'mem_creator',
        name: 'علي',
        isCreator: true,
        isOnline: true,
        avatarType: 'icon',
        avatarIcon: 'crown',
        lastSeen: new Date(1000),
      },
      {
        memberId: 'mem_2',
        name: 'خالد',
        isCreator: false,
        isOnline: false,
        avatarType: 'icon',
        avatarIcon: 'shield',
        lastSeen: null,
      },
    ];
    const members: RoomMemberRecord[] = [
      {
        id: 'mem_creator',
        name: 'علي',
        status: 'approved',
        roomCode: 'ABCD1234',
        isCreator: true,
        createdAt: new Date(1000),
        updatedAt: new Date(1000),
      },
      {
        id: 'mem_2',
        name: 'خالد',
        status: 'approved',
        roomCode: 'ABCD1234',
        isCreator: false,
        createdAt: new Date(1000),
        updatedAt: new Date(1000),
      },
    ];
    const html = renderToStaticMarkup(
      React.createElement(RoomMembersPanel, {
        entries,
        members,
        isCreator: true,
        onRemoveMember: () => {},
        onClose: () => {},
      })
    );
    expect(html).toContain('منشئ الغرفة');
    expect(html).toContain('إخراج');
    expect(html).not.toContain('قائد');
    expect(html).not.toContain('مشرف');
    expect(html).not.toContain('تغيير رتبة');
    expect(html).not.toContain('<select');
  });

  test('JoinRequestsPage renders no rank select and no «الرتبة المطلوبة» text (static render + source)', () => {
    const html = renderToStaticMarkup(
      React.createElement(JoinRequestsPage, {
        authSession: makeAuthSession({}),
        userRooms: [],
        onBackRooms: () => {},
        onCreateRoom: () => {},
        onOpenRoom: () => {},
      })
    );
    expect(html).toContain('طلبات الدخول');
    expect(html).toContain('وأدر الأعضاء مع حفظ السجل الكامل.');
    expect(html).not.toContain('الرتبة المطلوبة');
    expect(html).not.toContain('رتب');
    expect(html).not.toContain('<select');
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, '../src/pages/JoinRequestsPage.tsx'),
      'utf-8'
    );
    expect(src).not.toContain('الرتبة المطلوبة');
    expect(src).not.toContain('ورتبهم');
    expect(src).not.toContain('رتب');
    expect(src).not.toContain('updateMemberRank');
    expect(src).not.toContain('addMemberByCreator');
  });

  test('RoomsPage intro has no rank system text (static render + source)', () => {
    const html = renderToStaticMarkup(
      React.createElement(RoomsPage, {
        authSession: makeAuthSession({}),
        userRooms: [],
        onCreateRoom: () => {},
        onOpenRoom: () => {},
        onOpenJoinRequests: () => {},
        onOpenAccount: () => {},
        onLogout: async () => {},
      })
    );
    expect(html).toContain('غرف الدردشة');
    expect(html).toContain('أنشئ غرفة جديدة.');
    expect(html).not.toContain('رتب');
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, '../src/pages/RoomsPage.tsx'),
      'utf-8'
    );
    expect(src).toContain('أنشئ غرفة جديدة.');
    expect(src).not.toContain('نظام رتب');
    expect(src).not.toContain('رتب خاص');
  });

  test('RoomPage join-form help text describes the real flow: name -> request -> creator approval (source)', () => {
    // The join form is state-gated (code gate first), so it is covered by
    // a source check, as the RoomSettingsPage test does for its sections.
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, '../src/pages/RoomPage.tsx'),
      'utf-8'
    );
    expect(src).toContain('أدخل اسمك لإرسال طلب الانضمام إلى منشئ الغرفة');
    expect(src).toContain('فور موافقته على طلبك');
    expect(src).not.toContain('اختر رتبتك');
    expect(src).not.toContain('المسموح لهم');
    expect(src).not.toContain('رتب');
  });
});
