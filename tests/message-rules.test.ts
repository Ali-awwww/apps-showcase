// SPEC-ROOMUX §3.2 (R3) — Firestore rules probes for delete / edit / reply.
// Uses the repo's rules evaluator (tests/helpers/rulesEvaluator.ts) against
// the real firestore.rules — no Firestore emulator, no network.
import fs from 'node:fs';
import path from 'node:path';
import {
  FirestoreRulesEvaluator,
  simTimestamp,
} from './helpers/rulesEvaluator';

const rulesPath = path.resolve(import.meta.dirname, '..', 'firestore.rules');

describe('message delete / edit / reply rules (SPEC-ROOMUX R3.2)', () => {
  const evaluator = new FirestoreRulesEvaluator(rulesPath);
  const NOW = 1700000000000;
  const TS_NOW = simTimestamp(NOW);
  const TS_OLD = simTimestamp(NOW - 60000);

  const CREATOR_UID = 'uid_creator_1';
  const MEMBER_UID = 'uid_member_2';
  const OTHER_UID = 'uid_other_4';
  const DEVELOPER_UID = 'uid_dev_0';
  const ROOM_ID = 'room_99';
  const OTHER_ROOM_ID = 'room_other';
  const ROOM_CODE = 'LIVE99';

  function buildSeedDatabase(): Map<string, Record<string, unknown>> {
    const db = new Map<string, Record<string, unknown>>();
    db.set('platformConfig/developer', {
      uid: DEVELOPER_UID,
      username: 'ali_dev',
      createdAt: TS_OLD,
    });
    for (const [uid, uname, isDev, status] of [
      [DEVELOPER_UID, 'ali_dev', true, 'active'],
      [CREATOR_UID, 'creator1', false, 'active'],
      [MEMBER_UID, 'member2', false, 'active'],
      [OTHER_UID, 'other4', false, 'active'],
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
      description: 'وصف الغرفة',
      code: ROOM_CODE,
      creatorToken: 'CREATOR_TOKEN_1234567890ABCD',
      creatorUid: CREATOR_UID,
      createdAt: TS_OLD,
    });
    db.set(`rooms/${OTHER_ROOM_ID}`, {
      name: 'غرفة أخرى',
      description: 'وصف',
      code: 'OTHR99',
      creatorToken: 'OTHER_TOKEN_1234567890ABCD',
      creatorUid: OTHER_UID,
      createdAt: TS_OLD,
    });
    db.set(`rooms/${ROOM_ID}/members/mem_creator`, {
      name: 'المنشئ',
      status: 'approved',
      roomCode: ROOM_CODE,
      isCreator: true,
      userId: CREATOR_UID,
      proofId: 'init_proof',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    db.set(`rooms/${ROOM_ID}/members/mem_member2`, {
      name: 'خالد',
      status: 'approved',
      roomCode: ROOM_CODE,
      isCreator: false,
      userId: MEMBER_UID,
      proofId: 'approve_proof_1',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    db.set(`rooms/${ROOM_ID}/messages/msg_1`, {
      senderName: 'خالد',
      memberId: 'mem_member2',
      senderUid: MEMBER_UID,
      text: 'مرحبا بالجميع',
      roomCode: ROOM_CODE,
      ts: TS_OLD,
    });
    // A message that lives ONLY in the other room.
    db.set(`rooms/${OTHER_ROOM_ID}/messages/msg_other`, {
      senderName: 'آخر',
      memberId: 'mem_other',
      senderUid: OTHER_UID,
      text: 'رسالة من غرفة أخرى',
      roomCode: 'OTHR99',
      ts: TS_OLD,
    });
    // A memberHistory doc (wrong collection for a reply target).
    db.set(`rooms/${ROOM_ID}/memberHistory/hist_1`, {
      memberId: 'mem_member2',
      memberName: 'خالد',
      eventType: 'joined',
      roomCode: ROOM_CODE,
      proofId: 'hist_proof_1',
      ts: TS_OLD,
    });
    return db;
  }

  function baseMessage(overrides: Record<string, unknown> = {}) {
    return {
      senderName: 'خالد',
      memberId: 'mem_member2',
      senderUid: MEMBER_UID,
      text: 'مرحبا بالجميع',
      roomCode: ROOM_CODE,
      ts: TS_OLD,
      ...overrides,
    };
  }

  test('firestore.rules line count is pinned (SPEC: 898 base + R3.2 additions + CHATAPI additions)', () => {
    const lines = fs.readFileSync(rulesPath, 'utf-8').split('\n').length - 1;
    // 898 base + 44 R3.2 lines (isValidMessage fields, create guards,
    // owner-edit branch, owner/creator delete) + 116 CHATAPI lines
    // (isValidMentions, isValidIconClaim, lastReadAt, botTokens /
    // webhookSecrets / users botTokens+webhooks / iconClaims matches,
    // member self-update claim condition, mentions in owner-edit).
    // RANKS-REMOVAL (SPEC-RANKS-REMOVAL-1.0.0 §6.9): -57 lines — deleted
    // isValidRanksList, the pre-allowed discovery/self-claim branches, all
    // rank-in-ranks checks and rank equality guards, plus the userId-link
    // tightening comments on message/presence create+update.
    // WRITEAPI B1(a) (parent decision 2026-12-10): +4 lines — 'viaApi' in
    // isValidMessage hasOnly + the bool guard (so a client SDK edit of an
    // API-sent message passes hasOnly on the merged doc).
    // LAUNCH-ITEM5: +1 net — isApprovedRoomMember helper (+18 incl.
    // comment) replaces the inlined members-list anchor (−18); messages
    // list / presence get+list tightened to the anchor (+1 with
    // comments). Update only with a SPEC change.
    expect(lines).toBe(1006);
  });

  test('owner edit allow; non-owner edit deny', () => {
    const db = buildSeedDatabase();
    const edited = baseMessage({ text: 'نص معدل', edited: true });
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_1`, edited, { uid: MEMBER_UID }, [], NOW)
    ).toBe(true);
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_1`, edited, { uid: OTHER_UID }, [], NOW)
    ).toBe(false);
  });

  // SPEC-WRITEAPI-1.0.0 B1(a): an API-sent message (viaApi: true on the
  // stored doc) must still be editable by its owner through the app —
  // before the fix, isValidMessage's hasOnly rejected the merged doc and
  // the app's edit button was locked on every API-sent message.
  test('owner edit of an API-sent message (viaApi: true) allows; non-bool viaApi denies', () => {
    const db = buildSeedDatabase();
    db.set(
      `rooms/${ROOM_ID}/messages/msg_1`,
      baseMessage({ viaApi: true })
    );
    const edited = baseMessage({ text: 'نص معدل', edited: true, viaApi: true });
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_1`, edited, { uid: MEMBER_UID }, [], NOW)
    ).toBe(true);
    // The guard is a bool check: a forged non-bool viaApi is rejected.
    const forged = baseMessage({ viaApi: 'yes', ts: TS_NOW });
    expect(
      evaluator.canCreate(db, `rooms/${ROOM_ID}/messages/msg_new`, forged, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
    // And a bool viaApi on create is accepted (server writes bypass rules
    // live, but the shape itself must be rule-valid for client parity).
    const apiCreated = baseMessage({ viaApi: true, ts: TS_NOW });
    expect(
      evaluator.canCreate(db, `rooms/${ROOM_ID}/messages/msg_new`, apiCreated, { uid: MEMBER_UID }, [], NOW)
    ).toBe(true);
  });

  test('owner edit changing senderUid denies (forged senderUid)', () => {
    const db = buildSeedDatabase();
    const forged = baseMessage({
      text: 'نص معدل',
      edited: true,
      senderUid: OTHER_UID,
    });
    // The forger also claims the message is theirs.
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_1`, forged, { uid: OTHER_UID }, [], NOW)
    ).toBe(false);
    // And the real owner cannot hand the message to someone else either.
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_1`, forged, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
  });

  test('owner edit changing ts denies', () => {
    const db = buildSeedDatabase();
    const tampered = baseMessage({ text: 'نص معدل', edited: true, ts: TS_NOW });
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_1`, tampered, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
  });

  test('owner edit with edited: false denies (edit must be marked)', () => {
    const db = buildSeedDatabase();
    const unmarked = baseMessage({ text: 'نص معدل', edited: false });
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_1`, unmarked, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
  });

  test('owner may re-edit an already-edited message (edited stays true)', () => {
    const db = buildSeedDatabase();
    db.set(
      `rooms/${ROOM_ID}/messages/msg_1`,
      baseMessage({ text: 'مرة أولى', edited: true })
    );
    const reEdited = baseMessage({ text: 'مرة ثانية', edited: true });
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_1`, reEdited, { uid: MEMBER_UID }, [], NOW)
    ).toBe(true);
  });

  test('owner edit changing memberId denies', () => {
    const db = buildSeedDatabase();
    const tampered = baseMessage({ text: 'نص معدل', edited: true, memberId: 'mem_creator' });
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_1`, tampered, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
  });

  test('owner edit changing roomCode denies (roomCode moves only via the creator branch)', () => {
    const db = buildSeedDatabase();
    const tampered = baseMessage({ text: 'نص معدل', edited: true, roomCode: 'OTHR99' });
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_1`, tampered, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
  });

  test('create with edited: true denies; create with edited: false allows', () => {
    const db = buildSeedDatabase();
    const withEditedTrue = baseMessage({ edited: true, ts: TS_NOW });
    expect(
      evaluator.canCreate(db, `rooms/${ROOM_ID}/messages/msg_new`, withEditedTrue, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
    const withEditedFalse = baseMessage({ edited: false, ts: TS_NOW });
    expect(
      evaluator.canCreate(db, `rooms/${ROOM_ID}/messages/msg_new`, withEditedFalse, { uid: MEMBER_UID }, [], NOW)
    ).toBe(true);
  });

  test('owner delete allow; creator delete-any allow; non-owner non-creator delete deny; developer delete allow', () => {
    const db = buildSeedDatabase();
    const path = `rooms/${ROOM_ID}/messages/msg_1`;
    expect(evaluator.canDelete(db, path, { uid: MEMBER_UID }, [], NOW)).toBe(true);
    expect(evaluator.canDelete(db, path, { uid: CREATOR_UID }, [], NOW)).toBe(true);
    expect(evaluator.canDelete(db, path, { uid: OTHER_UID }, [], NOW)).toBe(false);
    expect(evaluator.canDelete(db, path, { uid: DEVELOPER_UID }, [], NOW)).toBe(true);
    // A delete with a forged creator claim: OTHER_UID is not the room's
    // creatorUid on the room doc, so the rule reads the doc, not the claim.
    expect(evaluator.canDelete(db, path, { uid: OTHER_UID }, [], NOW)).toBe(false);
  });

  test('reply to an existing same-room message allows', () => {
    const db = buildSeedDatabase();
    const reply = baseMessage({ text: 'رد', replyToMessageId: 'msg_1', ts: TS_NOW });
    expect(
      evaluator.canCreate(db, `rooms/${ROOM_ID}/messages/msg_reply`, reply, { uid: MEMBER_UID }, [], NOW)
    ).toBe(true);
  });

  test('reply to a missing message denies', () => {
    const db = buildSeedDatabase();
    const reply = baseMessage({ text: 'رد', replyToMessageId: 'msg_gone', ts: TS_NOW });
    expect(
      evaluator.canCreate(db, `rooms/${ROOM_ID}/messages/msg_reply`, reply, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
  });

  test('reply to a message in ANOTHER room denies', () => {
    const db = buildSeedDatabase();
    const reply = baseMessage({ text: 'رد', replyToMessageId: 'msg_other', ts: TS_NOW });
    expect(
      evaluator.canCreate(db, `rooms/${ROOM_ID}/messages/msg_reply`, reply, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
  });

  test('reply pointing at a memberHistory doc id denies (wrong collection)', () => {
    const db = buildSeedDatabase();
    const reply = baseMessage({ text: 'رد', replyToMessageId: 'hist_1', ts: TS_NOW });
    expect(
      evaluator.canCreate(db, `rooms/${ROOM_ID}/messages/msg_reply`, reply, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
  });

  test('creator/developer roomCode-only update still allows (migration branch unchanged)', () => {
    const db = buildSeedDatabase();
    // Stale-code message: room code is LIVE99, the message still says OLD99.
    db.set(`rooms/${ROOM_ID}/messages/msg_stale`, baseMessage({ roomCode: 'OLD99' }));
    const migrated = baseMessage({ roomCode: ROOM_CODE });
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_stale`, migrated, { uid: CREATOR_UID }, [], NOW)
    ).toBe(true);
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_stale`, migrated, { uid: DEVELOPER_UID }, [], NOW)
    ).toBe(true);
    // A plain member cannot use the migration branch.
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_stale`, migrated, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
  });
});
