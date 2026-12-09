// SPEC-CHATAPI-1.0.0 §8 / §9.5 — rules for the ChatAPI collections and
// fields: botTokens + webhookSecrets (server-only, no client access),
// users/{uid}/botTokens + users/{uid}/webhooks (owner read-only; the
// server writes them via REST), rooms/{roomId}/iconClaims (create by
// approved member only, no client read, delete by owner/developer/
// stale), mentions (max 10 valid ids) + lastReadAt on entries, and the
// member self-update branch requiring a claim when avatarIcon changes
// (grandfathered duplicates: unchanged icons need no claim).
// Uses the repo's rules evaluator against the real firestore.rules.
import fs from 'node:fs';
import path from 'node:path';
import {
  FirestoreRulesEvaluator,
  simTimestamp,
} from './helpers/rulesEvaluator';

const rulesPath = path.resolve(import.meta.dirname, '..', 'firestore.rules');

describe('ChatAPI rules (SPEC-CHATAPI-1.0.0 §8 / §9.5)', () => {
  const evaluator = new FirestoreRulesEvaluator(rulesPath);
  const NOW = 1700000000000;
  const TS_NOW = simTimestamp(NOW);
  const TS_OLD = simTimestamp(NOW - 60000);

  const CREATOR_UID = 'uid_creator_1';
  const MEMBER_UID = 'uid_member_2';
  const OTHER_UID = 'uid_other_4';
  const DEVELOPER_UID = 'uid_dev_0';
  const ROOM_ID = 'room_99';
  const ROOM_CODE = 'LIVE99';

  function buildSeedDatabase(): Map<string, Record<string, unknown>> {
    const db = new Map<string, Record<string, unknown>>();
    db.set('platformConfig/developer', {
      uid: DEVELOPER_UID,
      username: 'ali_dev',
      createdAt: TS_OLD,
    });
    db.set('platformConfig/chatapi', {
      readApiEnabled: false,
      webhooksEnabled: false,
    });
    for (const [uid, uname, isDev] of [
      [DEVELOPER_UID, 'ali_dev', true],
      [CREATOR_UID, 'creator1', false],
      [MEMBER_UID, 'member2', false],
      [OTHER_UID, 'other4', false],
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
      avatarType: 'icon',
      avatarIcon: 'crown',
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
      avatarType: 'icon',
      avatarIcon: 'shield',
      proofId: 'approve_proof_1',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    db.set(`users/${MEMBER_UID}/rooms/${ROOM_ID}`, {
      roomId: ROOM_ID,
      roomName: 'غرفة الاختبار',
      role: 'member',
      roomCode: ROOM_CODE,
      memberName: 'خالد',
      memberId: 'mem_member2',
      rank: 'عضو',
      updatedAt: TS_OLD,
    });
    db.set(`rooms/${ROOM_ID}/messages/msg_1`, {
      senderName: 'خالد',
      senderRank: 'عضو',
      memberId: 'mem_member2',
      senderUid: MEMBER_UID,
      text: 'مرحبا بالجميع',
      roomCode: ROOM_CODE,
      ts: TS_OLD,
    });
    return db;
  }

  function baseMessage(overrides: Record<string, unknown> = {}) {
    return {
      senderName: 'خالد',
      senderRank: 'عضو',
      memberId: 'mem_member2',
      senderUid: MEMBER_UID,
      text: 'مرحبا بالجميع',
      roomCode: ROOM_CODE,
      ts: TS_OLD,
      ...overrides,
    };
  }

  function baseClaim(overrides: Record<string, unknown> = {}) {
    return {
      memberId: 'mem_member2',
      userId: MEMBER_UID,
      createdAt: TS_NOW,
      ...overrides,
    };
  }

  test('botTokens + webhookSecrets: no client access at all (server-only)', () => {
    const db = buildSeedDatabase();
    for (const path of ['botTokens/abc123', 'webhookSecrets/wh_1']) {
      for (const auth of [{ uid: MEMBER_UID }, { uid: DEVELOPER_UID }]) {
        expect(evaluator.canGet(db, path, auth, NOW)).toBe(false);
        expect(evaluator.canList(db, path.split('/')[0], {}, auth, NOW)).toBe(false);
      }
      expect(
        evaluator.canCreate(db, path, { secret: 'x' }, { uid: MEMBER_UID }, [], NOW)
      ).toBe(false);
      db.set(path, { secret: 'x' });
      expect(evaluator.canUpdate(db, path, { secret: 'y' }, { uid: MEMBER_UID }, [], NOW)).toBe(false);
      expect(evaluator.canDelete(db, path, { uid: DEVELOPER_UID }, [], NOW)).toBe(false);
      db.delete(path);
    }
  });

  test('users/{uid}/botTokens + users/{uid}/webhooks: owner read-only, server writes', () => {
    const db = buildSeedDatabase();
    db.set(`users/${MEMBER_UID}/botTokens/tok_1`, {
      tokenId: 'tok_1',
      name: 'وكيل',
      rooms: [ROOM_ID],
      createdAt: TS_OLD,
    });
    db.set(`users/${MEMBER_UID}/webhooks/wh_1`, {
      url: 'https://example.com/hook',
      rooms: [ROOM_ID],
      enabled: true,
      status: 'active',
      consecutiveFailures: 0,
      createdAt: TS_OLD,
    });
    // Owner reads their own; anyone else (incl. developer) cannot.
    expect(evaluator.canGet(db, `users/${MEMBER_UID}/botTokens/tok_1`, { uid: MEMBER_UID }, NOW)).toBe(true);
    expect(evaluator.canGet(db, `users/${MEMBER_UID}/botTokens/tok_1`, { uid: OTHER_UID }, NOW)).toBe(false);
    expect(evaluator.canGet(db, `users/${MEMBER_UID}/webhooks/wh_1`, { uid: MEMBER_UID }, NOW)).toBe(true);
    expect(evaluator.canGet(db, `users/${MEMBER_UID}/webhooks/wh_1`, { uid: DEVELOPER_UID }, NOW)).toBe(false);
    // Client writes are server-only (the REST endpoints write via the
    // service account, which bypasses rules).
    expect(
      evaluator.canCreate(db, `users/${MEMBER_UID}/botTokens/tok_9`, { name: 'x' }, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
    expect(
      evaluator.canDelete(db, `users/${MEMBER_UID}/webhooks/wh_1`, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
  });

  test('iconClaims: no client read; create by approved member only; delete by owner/developer/stale', () => {
    const db = buildSeedDatabase();
    // No client read — used icons come from the loaded member list.
    expect(evaluator.canGet(db, `rooms/${ROOM_ID}/iconClaims/sparkles`, { uid: MEMBER_UID }, NOW)).toBe(false);
    expect(evaluator.canList(db, `rooms/${ROOM_ID}/iconClaims`, {}, { uid: MEMBER_UID }, NOW)).toBe(false);
    // Approved member claims a free icon.
    expect(
      evaluator.canCreate(db, `rooms/${ROOM_ID}/iconClaims/sparkles`, baseClaim(), { uid: MEMBER_UID }, [], NOW)
    ).toBe(true);
    // A non-member cannot claim.
    expect(
      evaluator.canCreate(db, `rooms/${ROOM_ID}/iconClaims/sparkles`, baseClaim(), { uid: OTHER_UID }, [], NOW)
    ).toBe(false);
    // A claim for someone else's member doc is rejected.
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/iconClaims/sparkles`,
        baseClaim({ memberId: 'mem_creator' }),
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);
    // A claim whose userId is not the caller is rejected.
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/iconClaims/sparkles`,
        baseClaim({ userId: OTHER_UID }),
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);

    // Delete: the owner can release their own claim.
    db.set(`rooms/${ROOM_ID}/iconClaims/shield`, baseClaim());
    expect(evaluator.canDelete(db, `rooms/${ROOM_ID}/iconClaims/shield`, { uid: MEMBER_UID }, [], NOW)).toBe(true);
    // Another member cannot delete someone else's live claim.
    expect(evaluator.canDelete(db, `rooms/${ROOM_ID}/iconClaims/shield`, { uid: CREATOR_UID }, [], NOW)).toBe(false);
    // The developer can delete any claim.
    expect(evaluator.canDelete(db, `rooms/${ROOM_ID}/iconClaims/shield`, { uid: DEVELOPER_UID }, [], NOW)).toBe(true);
    // A stale claim (member removed) can be deleted by any member.
    db.set(`rooms/${ROOM_ID}/iconClaims/rocket`, baseClaim({ memberId: 'mem_gone', userId: 'uid_gone' }));
    expect(evaluator.canDelete(db, `rooms/${ROOM_ID}/iconClaims/rocket`, { uid: CREATOR_UID }, [], NOW)).toBe(true);
  });

  test('mentions: create with up to 10 valid ids allows; 11 or an invalid id denies', () => {
    const db = buildSeedDatabase();
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/messages/msg_m1`,
        baseMessage({ mentions: ['uid_member_2'], ts: TS_NOW }),
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(true);
    const eleven = Array.from({ length: 11 }, (_, i) => `uid_${i}`);
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/messages/msg_m2`,
        baseMessage({ mentions: eleven, ts: TS_NOW }),
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/messages/msg_m3`,
        baseMessage({ mentions: ['not a valid id!'], ts: TS_NOW }),
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);
  });

  test('mentions: the owner may edit a message to add/remove mentions; others may not', () => {
    const db = buildSeedDatabase();
    const edited = baseMessage({ text: 'نص معدل', edited: true, mentions: ['uid_creator_1'] });
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_1`, edited, { uid: MEMBER_UID }, [], NOW)
    ).toBe(true);
    expect(
      evaluator.canUpdate(db, `rooms/${ROOM_ID}/messages/msg_1`, edited, { uid: OTHER_UID }, [], NOW)
    ).toBe(false);
  });

  test('lastReadAt: a timestamp is a valid optional entry field; a string is not', () => {
    const db = buildSeedDatabase();
    const path = `users/${MEMBER_UID}/rooms/${ROOM_ID}`;
    const existing = db.get(path)!;
    expect(
      evaluator.canUpdate(db, path, { ...existing, lastReadAt: TS_NOW, updatedAt: TS_NOW }, { uid: MEMBER_UID }, [], NOW)
    ).toBe(true);
    expect(
      evaluator.canUpdate(db, path, { ...existing, lastReadAt: 'soon', updatedAt: TS_NOW }, { uid: MEMBER_UID }, [], NOW)
    ).toBe(false);
  });

  test('member self-update: changing avatarIcon needs a claim for the new icon; unchanged needs none', () => {
    const db = buildSeedDatabase();
    const path = `rooms/${ROOM_ID}/members/mem_member2`;
    const existing = db.get(path)!;
    const changed = { ...existing, avatarIcon: 'sparkles', updatedAt: TS_NOW };
    // No claim yet → denied.
    expect(evaluator.canUpdate(db, path, changed, { uid: MEMBER_UID }, [], NOW)).toBe(false);
    // With a claim for the new icon in this member's name → allowed.
    db.set(`rooms/${ROOM_ID}/iconClaims/sparkles`, baseClaim());
    expect(evaluator.canUpdate(db, path, changed, { uid: MEMBER_UID }, [], NOW)).toBe(true);
    // A claim held by ANOTHER member does not authorize the change.
    db.set(`rooms/${ROOM_ID}/iconClaims/sparkles`, baseClaim({ memberId: 'mem_creator', userId: CREATOR_UID }));
    expect(evaluator.canUpdate(db, path, changed, { uid: MEMBER_UID }, [], NOW)).toBe(false);
    // Grandfather: keeping the current icon (no claim anywhere) is fine.
    db.delete(`rooms/${ROOM_ID}/iconClaims/sparkles`);
    const unchanged = { ...existing, name: 'خالد الجديد', updatedAt: TS_NOW };
    expect(evaluator.canUpdate(db, path, unchanged, { uid: MEMBER_UID }, [], NOW)).toBe(true);
  });

  test('platformConfig/chatapi flags are server-only (no client read)', () => {
    const db = buildSeedDatabase();
    expect(evaluator.canGet(db, 'platformConfig/chatapi', { uid: MEMBER_UID }, NOW)).toBe(false);
    expect(evaluator.canGet(db, 'platformConfig/chatapi', { uid: DEVELOPER_UID }, NOW)).toBe(false);
  });
});
