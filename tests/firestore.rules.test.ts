import fs from 'node:fs';
import path from 'node:path';

const rulesPath = path.resolve(import.meta.dirname, '..', 'firestore.rules');
const blueprintPath = path.resolve(
  import.meta.dirname,
  '..',
  'firebase-blueprint.json'
);

const rulesText = fs.readFileSync(rulesPath, 'utf-8');
const blueprint = JSON.parse(fs.readFileSync(blueprintPath, 'utf-8')) as {
  entities: Record<
    string,
    {
      properties: Record<string, { maxLength?: number; minLength?: number }>;
      required?: string[];
    }
  >;
  firestore: Record<string, unknown>;
};

describe('Firestore security rules & blueprint invariants', () => {
  test('declares rules_version = 2 and global default-deny catch-all', () => {
    expect(rulesText).toContain("rules_version = '2';");
    expect(rulesText).toMatch(
      /match \/\{document=\*\*\} \{\s*allow read, write: if false;\s*\}/
    );
  });

  test('covers all blueprint collections with match blocks', () => {
    expect(Object.keys(blueprint.firestore)).toEqual([
      '/platformConfig/{configId}',
      '/developerLogs/{logId}',
      '/users/{userId}',
      '/users/{userId}/rooms/{roomId}',
      '/usernames/{usernameHash}',
      '/rooms/{roomId}',
      '/roomSearch/{roomId}',
      '/rooms/{roomId}/creatorProofs/{proofId}',
      '/rooms/{roomId}/joinRequests/{requestId}',
      '/rooms/{roomId}/decisions/{requestId}',
      '/rooms/{roomId}/members/{memberId}',
      '/rooms/{roomId}/memberHistory/{historyId}',
      '/rooms/{roomId}/messages/{messageId}',
      '/rooms/{roomId}/presence/{memberId}',
    ]);
    expect(rulesText).toContain('match /platformConfig/{configId}');
    expect(rulesText).toContain('match /developerLogs/{logId}');
    expect(rulesText).toContain('match /users/{userId}');
    expect(rulesText).toContain('match /rooms/{roomId}');
    expect(rulesText).toContain('match /usernames/{usernameHash}');
    expect(rulesText).toContain('match /roomSearch/{roomId}');
    expect(rulesText).toContain('match /creatorProofs/{proofId}');
    expect(rulesText).toContain('match /joinRequests/{requestId}');
    expect(rulesText).toContain('match /decisions/{requestId}');
    expect(rulesText).toContain('match /members/{memberId}');
    expect(rulesText).toContain('match /memberHistory/{historyId}');
    expect(rulesText).toContain('match /messages/{messageId}');
    expect(rulesText).toContain('match /presence/{memberId}');
  });

  test('enforces Firebase Auth gating, suspension checks, first-user developer lock, and never stores passwords', () => {
    expect(rulesText).toContain('function isSignedIn()');
    expect(rulesText).toContain('function isOwner(userId)');
    expect(rulesText).toContain('function isDeveloper()');
    expect(rulesText).toContain('function isNotSuspended()');
    expect(rulesText).toMatch(
      /match \/users\/\{userId\}[\s\S]*allow get:\s*if isValidId\(userId\) && \(isOwner\(userId\) \|\| isDeveloper\(\)\)/
    );
    expect(rulesText).toMatch(
      /match \/users\/\{userId\}[\s\S]*allow list:\s*if isDeveloper\(\)/
    );
    expect(rulesText).toMatch(
      /match \/platformConfig\/\{configId\}[\s\S]*allow create, update, delete:\s*if false;/
    );
    expect(rulesText).toMatch(
      /match \/usernames\/\{usernameHash\}[\s\S]*!exists\(\/databases\/\$\(database\)\/documents\/usernames\/\$\(usernameHash\)\)/
    );
    expect(rulesText).toMatch(
      /match \/roomSearch\/\{roomId\}[\s\S]*allow list:\s*if true;/
    );
    expect(rulesText).not.toContain("'password'");
    expect(blueprint.entities.UserProfile.properties.password).toBe(undefined);
    expect(blueprint.entities.UserProfile.properties.passwordHash).toBe(
      undefined
    );
  });

  test('never exposes room access code or creatorToken to public or non-creator/non-developer reads', () => {
    expect(rulesText).toMatch(
      /match \/rooms\/\{roomId\}[\s\S]*allow get:\s*if isValidId\(roomId\) && \(\s*isDeveloper\(\)\s*\|\|[\s\S]*existing\(\)\.creatorUid == request\.auth\.uid[\s\S]*allow list:\s*if isDeveloper\(\);/
    );
    expect(rulesText).toMatch(
      /match \/creatorProofs\/\{proofId\}[\s\S]*allow read:\s*if false;/
    );
    expect(rulesText).toContain("!('code' in data)");
    expect(rulesText).toContain("!('creatorToken' in data)");
    expect(rulesText).toContain("!('code' in existing())");
    expect(rulesText).toContain("!('creatorToken' in existing())");
  });

  test('enforces creator proof, immutable developer audit logs, and developer-only deletions', () => {
    expect(rulesText).toMatch(
      /match \/messages\/\{messageId\}[\s\S]*allow get:\s*if isValidId\(roomId\) && isValidId\(messageId\) && \(isDeveloper\(\) \|\| isRoomCreator\(roomId\)\);/
    );
    // SPEC-ROOMUX R3.2: message delete is developer OR room creator OR the
    // message owner (resource.data.senderUid == request.auth.uid).
    expect(rulesText).toMatch(
      /match \/messages\/\{messageId\}[\s\S]*allow delete:[\s\S]*isDeveloper\(\)[\s\S]*isRoomCreator\(roomId\)[\s\S]*resource\.data\.senderUid == request\.auth\.uid/
    );
    expect(rulesText).toMatch(
      /match \/developerLogs\/\{logId\}[\s\S]*allow get:\s*if isValidId\(logId\) && isDeveloper\(\);[\s\S]*allow list:\s*if isDeveloper\(\);[\s\S]*allow update, delete:\s*if false;/
    );
    expect(rulesText).toContain(
      'existing().roomCode == get(/databases/$(database)/documents/rooms/$(roomId)).data.code'
    );
    expect(rulesText).toContain(
      'incoming().roomCode == get(/databases/$(database)/documents/rooms/$(roomId)).data.code'
    );
    expect(rulesText).toContain(
      'getAfter(/databases/$(database)/documents/rooms/$(roomId)/creatorProofs/$(incoming().proofId)).data.creatorToken == get(/databases/$(database)/documents/rooms/$(roomId)).data.creatorToken'
    );
    expect(rulesText).toContain("action == 'update_room_settings'");
    expect(rulesText).toMatch(
      /match \/roomSearch\/\{roomId\}[\s\S]*allow update:[\s\S]*getAfter\(\/databases\/\$\(database\)\/documents\/rooms\/\$\(roomId\)\)/
    );
  });

  test('synchronizes maxLength constraints between blueprint and rules', () => {
    const room = blueprint.entities.Room.properties;
    const msg = blueprint.entities.RoomMessage.properties;
    const req = blueprint.entities.JoinRequest.properties;
    const user = blueprint.entities.UserProfile.properties;
    const devLog = blueprint.entities.DeveloperLogEntry.properties;
    expect(rulesText).toContain(`data.name.size() <= ${room.name.maxLength}`);
    expect(rulesText).toContain(
      `data.description.size() <= ${room.description.maxLength}`
    );
    expect(rulesText).toContain(`data.code.size() <= ${room.code.maxLength}`);
    expect(rulesText).toContain(
      `data.requestedRank.size() <= ${req.requestedRank.maxLength}`
    );
    expect(rulesText).toContain(
      `data.senderName.size() <= ${msg.senderName.maxLength}`
    );
    expect(rulesText).toContain(`data.text.size() <= ${msg.text.maxLength}`);
    expect(rulesText).toContain(
      `data.username.size() <= ${user.username.maxLength}`
    );
    expect(rulesText).toContain(
      `data.displayName.size() <= ${user.displayName.maxLength}`
    );
    expect(rulesText).toContain(
      `data.targetLabel.size() <= ${devLog.targetLabel.maxLength}`
    );
    expect(rulesText).toContain(
      `data.details.size() <= ${devLog.details.maxLength}`
    );
  });
});

import {
  FirestoreRulesEvaluator,
  simTimestamp,
  type BatchWriteSpec,
} from './helpers/rulesEvaluator';

describe('Firestore security rules behavioral evaluation (Prompt 11)', () => {
  const evaluator = new FirestoreRulesEvaluator(rulesPath);
  const NOW = 1700000000000;
  const TS_NOW = simTimestamp(NOW);
  const TS_OLD = simTimestamp(NOW - 60000);

  const CREATOR_UID = 'uid_creator_1';
  const MEMBER_UID = 'uid_member_2';
  const VISITOR_UID = 'uid_visitor_3';
  const OTHER_USER_UID = 'uid_other_4';
  const SUSPENDED_UID = 'uid_suspended_5';
  const DEVELOPER_UID = 'uid_dev_0';

  const CREATOR_TOKEN = 'CREATOR_TOKEN_1234567890ABCD';
  const ROOM_ID = 'room_99';

  function buildSeedDatabase(roomCode = 'LIVE99'): Map<string, Record<string, unknown>> {
    const db = new Map<string, Record<string, unknown>>();
    db.set('platformConfig/developer', {
      uid: DEVELOPER_UID,
      username: 'ali_dev',
      createdAt: TS_OLD,
    });
    db.set(`users/${DEVELOPER_UID}`, {
      uid: DEVELOPER_UID,
      username: 'ali_dev',
      usernameLower: 'ali_dev',
      displayName: 'علي المطور',
      isDeveloper: true,
      status: 'active',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    for (const [uid, uname] of [
      [CREATOR_UID, 'creator1'],
      [MEMBER_UID, 'member2'],
      [VISITOR_UID, 'visitor3'],
      [OTHER_USER_UID, 'other4'],
    ] as const) {
      db.set(`users/${uid}`, {
        uid,
        username: uname,
        usernameLower: uname,
        displayName: uname,
        isDeveloper: false,
        status: 'active',
        createdAt: TS_OLD,
        updatedAt: TS_OLD,
      });
    }
    db.set(`users/${SUSPENDED_UID}`, {
      uid: SUSPENDED_UID,
      username: 'suspended5',
      usernameLower: 'suspended5',
      displayName: 'موقوف',
      isDeveloper: false,
      status: 'suspended',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    db.set('usernames/hash_creator_1', {
      uid: CREATOR_UID,
      username: 'creator1',
      createdAt: TS_OLD,
    });

    db.set(`rooms/${ROOM_ID}`, {
      name: 'غرفة الاختبار',
      description: 'وصف الغرفة',
      code: roomCode,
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
      roomCode,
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
      roomCode,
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
      roomCode,
      uid: MEMBER_UID,
      createdAt: TS_OLD,
    });
    db.set(`rooms/${ROOM_ID}/decisions/req_member2`, {
      requestId: 'req_member2',
      memberId: 'mem_member2',
      name: 'خالد',
      rank: 'عضو',
      status: 'approved',
      uid: MEMBER_UID,
      proofId: 'decision_proof_1',
      ts: TS_OLD,
    });
    db.set(`rooms/${ROOM_ID}/messages/msg_1`, {
      senderName: 'خالد',
      senderRank: 'عضو',
      memberId: 'mem_member2',
      senderUid: MEMBER_UID,
      text: 'مرحبا بالجميع',
      roomCode,
      ts: TS_OLD,
    });

    return db;
  }

  test('correct roomCode allows listing messages, submitting joinRequest, and sending message; wrong roomCode is denied', () => {
    const db = buildSeedDatabase('LIVE99');

    // Correct code allows listing messages
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/messages`,
        { roomCode: 'LIVE99' },
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(true);

    // Wrong code is denied for listing messages (even for an authenticated member)
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/messages`,
        { roomCode: 'WRONG' },
        { uid: MEMBER_UID },
        NOW
      )
    ).toBe(false);

    // Correct code allows creating a join request
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/joinRequests/req_new_1`,
        {
          name: 'زائر جديد',
          requestedRank: 'عضو',
          roomCode: 'LIVE99',
          uid: VISITOR_UID,
          createdAt: TS_NOW,
        },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(true);

    // Wrong code is denied when creating a join request
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/joinRequests/req_bad_1`,
        {
          name: 'زائر جديد',
          requestedRank: 'عضو',
          roomCode: 'WRONG_CODE',
          uid: VISITOR_UID,
          createdAt: TS_NOW,
        },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(false);

    // Approved member with correct code can send a message
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/messages/msg_ok`,
        {
          senderName: 'خالد',
          senderRank: 'عضو',
          memberId: 'mem_member2',
          senderUid: MEMBER_UID,
          text: 'رسالة بالرمز الصحيح',
          roomCode: 'LIVE99',
          ts: TS_NOW,
        },
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(true);

    // Message with wrong code is denied
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/messages/msg_bad_code`,
        {
          senderName: 'خالد',
          senderRank: 'عضو',
          memberId: 'mem_member2',
          senderUid: MEMBER_UID,
          text: 'رسالة برمز خاطئ',
          roomCode: 'WRONG99',
          ts: TS_NOW,
        },
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);
  });

  test('old roomCode is denied after room code changes', () => {
    const db = buildSeedDatabase('NEW99');

    // Old code 'OLD11' must be rejected across messages list, joinRequests create, and message create
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/messages`,
        { roomCode: 'OLD11' },
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(false);

    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/joinRequests/req_stale`,
        {
          name: 'زائر',
          requestedRank: 'عضو',
          roomCode: 'OLD11',
          uid: VISITOR_UID,
          createdAt: TS_NOW,
        },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(false);

    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/messages/msg_stale`,
        {
          senderName: 'خالد',
          senderRank: 'عضو',
          memberId: 'mem_member2',
          senderUid: MEMBER_UID,
          text: 'محاولة بالرمز القديم',
          roomCode: 'OLD11',
          ts: TS_NOW,
        },
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);
  });

  test('non-creator cannot modify room settings or roomSearch even with creatorToken, while real creator succeeds', () => {
    const db = buildSeedDatabase('OLD11');

    const proofWrite: BatchWriteSpec = {
      op: 'create',
      path: `rooms/${ROOM_ID}/creatorProofs/proof_edit_1`,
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
      ranks: ['قائد', 'عضو'],
      proofId: 'proof_edit_1',
      createdAt: TS_OLD,
      updatedAt: TS_NOW,
    };
    const nextSearchData = {
      name: 'اسم جديد',
      description: 'وصف محدث',
      ranks: ['قائد', 'عضو'],
      createdAt: TS_OLD,
      updatedAt: TS_NOW,
    };

    const fullBatch: BatchWriteSpec[] = [
      proofWrite,
      { op: 'update', path: `rooms/${ROOM_ID}`, data: nextRoomData },
      { op: 'update', path: `roomSearch/${ROOM_ID}`, data: nextSearchData },
    ];

    // Non-creator (MEMBER_UID / VISITOR_UID) is denied on rooms update AND roomSearch update
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}`,
        nextRoomData,
        { uid: MEMBER_UID },
        fullBatch,
        NOW
      )
    ).toBe(false);

    expect(
      evaluator.canUpdate(
        db,
        `roomSearch/${ROOM_ID}`,
        nextSearchData,
        { uid: VISITOR_UID },
        fullBatch,
        NOW
      )
    ).toBe(false);

    // Real creator is allowed to create proof and update both rooms and roomSearch atomically
    expect(
      evaluator.canCreate(
        db,
        proofWrite.path,
        proofWrite.data!,
        { uid: CREATOR_UID },
        fullBatch,
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}`,
        nextRoomData,
        { uid: CREATOR_UID },
        fullBatch,
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canUpdate(
        db,
        `roomSearch/${ROOM_ID}`,
        nextSearchData,
        { uid: CREATOR_UID },
        fullBatch,
        NOW
      )
    ).toBe(true);
  });

  test('enforces privacy isolation for joinRequests, decisions (no roomCode), members (userId), and authenticated usernames reads', () => {
    const db = buildSeedDatabase('LIVE99');

    // joinRequests: visitor knowing roomCode cannot get or list another user's request
    expect(
      evaluator.canGet(
        db,
        `rooms/${ROOM_ID}/joinRequests/req_member2`,
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/joinRequests`,
        { roomCode: 'LIVE99' },
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(false);
    // Requester and room creator CAN get and list appropriately
    expect(
      evaluator.canGet(
        db,
        `rooms/${ROOM_ID}/joinRequests/req_member2`,
        { uid: MEMBER_UID },
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/joinRequests`,
        {},
        { uid: CREATOR_UID },
        NOW
      )
    ).toBe(true);

    // decisions: stranger cannot get or list; writing roomCode in decision is rejected
    expect(
      evaluator.canGet(
        db,
        `rooms/${ROOM_ID}/decisions/req_member2`,
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/decisions`,
        { roomCode: 'LIVE99' },
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canGet(
        db,
        `rooms/${ROOM_ID}/decisions/req_member2`,
        { uid: MEMBER_UID },
        NOW
      )
    ).toBe(true);

    // Storing roomCode inside a newly created decision is forbidden by rules
    db.set(`rooms/${ROOM_ID}/joinRequests/req_v3`, {
      name: 'زائر ٣',
      requestedRank: 'عضو',
      roomCode: 'LIVE99',
      uid: VISITOR_UID,
      createdAt: TS_OLD,
    });
    const decProof: BatchWriteSpec = {
      op: 'create',
      path: `rooms/${ROOM_ID}/creatorProofs/dec_proof_v3`,
      data: {
        creatorToken: CREATOR_TOKEN,
        action: 'reject_request',
        targetId: 'req_v3',
        ts: TS_NOW,
      },
    };
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/decisions/req_v3`,
        {
          requestId: 'req_v3',
          name: 'زائر ٣',
          rank: 'عضو',
          status: 'rejected',
          uid: VISITOR_UID,
          roomCode: 'LIVE99',
          proofId: 'dec_proof_v3',
          ts: TS_NOW,
        },
        { uid: CREATOR_UID },
        [decProof],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/decisions/req_v3`,
        {
          requestId: 'req_v3',
          name: 'زائر ٣',
          rank: 'عضو',
          status: 'rejected',
          uid: VISITOR_UID,
          proofId: 'dec_proof_v3',
          ts: TS_NOW,
        },
        { uid: CREATOR_UID },
        [decProof],
        NOW
      )
    ).toBe(true);

    // members: other user (even with roomCode) cannot read someone else's member record
    expect(
      evaluator.canGet(
        db,
        `rooms/${ROOM_ID}/members/mem_member2`,
        { uid: OTHER_USER_UID },
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/members`,
        { roomCode: 'LIVE99' },
        { uid: OTHER_USER_UID },
        NOW
      )
    ).toBe(false);
    // Member can read their own record (get and userId-scoped list); creator can read all members
    expect(
      evaluator.canGet(
        db,
        `rooms/${ROOM_ID}/members/mem_member2`,
        { uid: MEMBER_UID },
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/members`,
        { roomCode: 'LIVE99', userId: MEMBER_UID },
        { uid: MEMBER_UID },
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/members`,
        { roomCode: 'LIVE99' },
        { uid: CREATOR_UID },
        NOW
      )
    ).toBe(true);

    // usernames: unauthenticated read denied; authenticated get allowed; list always denied
    expect(evaluator.canGet(db, 'usernames/hash_creator_1', null, NOW)).toBe(
      false
    );
    expect(
      evaluator.canGet(
        db,
        'usernames/hash_creator_1',
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canList(db, 'usernames', {}, { uid: DEVELOPER_UID }, NOW)
    ).toBe(false);

    // Suspended account denied even with valid roomCode
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/messages`,
        { roomCode: 'LIVE99' },
        { uid: SUSPENDED_UID },
        NOW
      )
    ).toBe(false);
  });

  test('enforces room presence rules and profile/member avatar update restrictions (Prompt 13)', () => {
    const db = buildSeedDatabase('LIVE99');

    // Approved member can create & update their own presence heartbeat with valid roomCode
    const validPresence = {
      memberId: 'mem_member2',
      uid: MEMBER_UID,
      name: 'خالد',
      rank: 'عضو',
      isCreator: false,
      isOnline: true,
      avatarType: 'icon',
      avatarIcon: 'rocket',
      roomCode: 'LIVE99',
      lastSeen: TS_NOW,
    };

    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/presence/mem_member2`,
        validPresence,
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(true);

    // Wrong roomCode or impersonating another uid/member is rejected
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/presence/mem_member2`,
        { ...validPresence, roomCode: 'WRONG' },
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/presence/mem_member2`,
        { ...validPresence, uid: OTHER_USER_UID },
        { uid: OTHER_USER_UID },
        [],
        NOW
      )
    ).toBe(false);

    // Save presence doc and verify updates + reading
    db.set(`rooms/${ROOM_ID}/presence/mem_member2`, validPresence);
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}/presence/mem_member2`,
        { ...validPresence, isOnline: false, lastSeen: TS_NOW },
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(true);

    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/presence`,
        { roomCode: 'LIVE99' },
        { uid: OTHER_USER_UID },
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/presence`,
        { roomCode: 'OLD_CODE' },
        { uid: OTHER_USER_UID },
        NOW
      )
    ).toBe(false);

    // User can update their own displayName, avatarType/Icon/Url, roomProfileCompleted, but NEVER isDeveloper or status
    expect(
      evaluator.canUpdate(
        db,
        `users/${MEMBER_UID}`,
        {
          uid: MEMBER_UID,
          username: 'member2',
          usernameLower: 'member2',
          displayName: 'خالد المطور',
          isDeveloper: false,
          status: 'active',
          avatarType: 'icon',
          avatarIcon: 'sparkles',
          roomProfileCompleted: true,
          createdAt: TS_OLD,
          updatedAt: TS_NOW,
        },
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(true);

    expect(
      evaluator.canUpdate(
        db,
        `users/${MEMBER_UID}`,
        {
          uid: MEMBER_UID,
          username: 'member2',
          usernameLower: 'member2',
          displayName: 'خالد',
          isDeveloper: true,
          status: 'active',
          roomProfileCompleted: true,
          createdAt: TS_OLD,
          updatedAt: TS_NOW,
        },
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);

    // Member can update their own name/avatar on members/{memberId}, but cannot change rank or status
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}/members/mem_member2`,
        {
          name: 'خالد الجديد',
          rank: 'عضو',
          status: 'approved',
          roomCode: 'LIVE99',
          preAllowed: false,
          isCreator: false,
          userId: MEMBER_UID,
          avatarType: 'image',
          avatarIcon: 'shield',
          avatarUrl: 'https://firebasestorage.googleapis.com/v0/b/demo/o/avatar.png',
          proofId: 'approve_proof_1',
          createdAt: TS_OLD,
          updatedAt: TS_NOW,
        },
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(true);

    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}/members/mem_member2`,
        {
          name: 'خالد الجديد',
          rank: 'قائد',
          status: 'approved',
          roomCode: 'LIVE99',
          preAllowed: false,
          isCreator: false,
          userId: MEMBER_UID,
          avatarType: 'icon',
          avatarIcon: 'shield',
          proofId: 'approve_proof_1',
          createdAt: TS_OLD,
          updatedAt: TS_NOW,
        },
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);
  });

  test('blocks client developer self-claim on create/update and preserves pinned developer privileges (Prompt 15)', () => {
    // 1. Even on a completely empty database, no client can create platformConfig/developer
    const emptyDb = new Map<string, Record<string, unknown>>();
    const hijackedClaim = {
      uid: OTHER_USER_UID,
      username: 'attacker',
      createdAt: TS_NOW,
    };
    expect(
      evaluator.canCreate(
        emptyDb,
        'platformConfig/developer',
        hijackedClaim,
        { uid: OTHER_USER_UID },
        [],
        NOW
      )
    ).toBe(false);

    // 2. First/second public registrant cannot set isDeveloper: true on users/{uid} create
    expect(
      evaluator.canCreate(
        emptyDb,
        `users/${OTHER_USER_UID}`,
        {
          uid: OTHER_USER_UID,
          username: 'attacker',
          usernameLower: 'attacker',
          displayName: 'مهاجم',
          isDeveloper: true,
          status: 'active',
          createdAt: TS_NOW,
          updatedAt: TS_NOW,
        },
        { uid: OTHER_USER_UID },
        [],
        NOW
      )
    ).toBe(false);

    // Registering with isDeveloper: false succeeds normally
    expect(
      evaluator.canCreate(
        emptyDb,
        `users/${OTHER_USER_UID}`,
        {
          uid: OTHER_USER_UID,
          username: 'normal_user',
          usernameLower: 'normal_user',
          displayName: 'مستخدم عادي',
          isDeveloper: false,
          status: 'active',
          createdAt: TS_NOW,
          updatedAt: TS_NOW,
        },
        { uid: OTHER_USER_UID },
        [],
        NOW
      )
    ).toBe(true);

    // 3. On seeded DB with pinned developer, a second user cannot claim platformConfig/developer or escalate isDeveloper
    const db = buildSeedDatabase('LIVE99');
    expect(
      evaluator.canCreate(
        db,
        'platformConfig/developer',
        { uid: VISITOR_UID, username: 'visitor3', createdAt: TS_NOW },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canUpdate(
        db,
        'platformConfig/developer',
        { uid: VISITOR_UID, username: 'visitor3', createdAt: TS_NOW },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canUpdate(
        db,
        `users/${VISITOR_UID}`,
        {
          uid: VISITOR_UID,
          username: 'visitor3',
          usernameLower: 'visitor3',
          displayName: 'زائر',
          isDeveloper: true,
          status: 'active',
          createdAt: TS_OLD,
          updatedAt: TS_NOW,
        },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(false);

    // 4. Pinned developer retains full developer privileges (listing users, updating own profile, creating developerLogs)
    expect(
      evaluator.canList(db, 'users', {}, { uid: DEVELOPER_UID }, NOW)
    ).toBe(true);
    expect(
      evaluator.canList(db, 'users', {}, { uid: VISITOR_UID }, NOW)
    ).toBe(false);
    expect(
      evaluator.canUpdate(
        db,
        `users/${DEVELOPER_UID}`,
        {
          uid: DEVELOPER_UID,
          username: 'ali_dev',
          usernameLower: 'ali_dev',
          displayName: 'علي أبو معاذ',
          isDeveloper: true,
          status: 'active',
          avatarType: 'icon',
          avatarIcon: 'shield',
          roomProfileCompleted: true,
          createdAt: TS_OLD,
          updatedAt: TS_NOW,
        },
        { uid: DEVELOPER_UID },
        [],
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canCreate(
        db,
        'developerLogs/log_1',
        {
          developerUid: DEVELOPER_UID,
          developerUsername: 'ali_dev',
          action: 'suspend_user',
          targetType: 'user',
          targetId: VISITOR_UID,
          targetLabel: 'visitor3',
          ts: TS_NOW,
        },
        { uid: DEVELOPER_UID },
        [],
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canCreate(
        db,
        'developerLogs/log_2',
        {
          developerUid: VISITOR_UID,
          developerUsername: 'visitor3',
          action: 'suspend_user',
          targetType: 'user',
          targetId: OTHER_USER_UID,
          targetLabel: 'other4',
          ts: TS_NOW,
        },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(false);
  });

  test('allows pre-allowed member discovery and strict userId + updatedAt self-claim while blocking hijack or tampering (Prompt 16)', () => {
    const db = buildSeedDatabase('LIVE99');

    // Add one already-claimed pre-allowed member and one unclaimed pre-allowed member (no userId yet)
    db.set(`rooms/${ROOM_ID}/members/mem_pre_claimed`, {
      name: 'أحمد',
      rank: 'مشرف',
      status: 'approved',
      roomCode: 'LIVE99',
      preAllowed: true,
      isCreator: false,
      userId: MEMBER_UID,
      proofId: 'init_proof',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    const preUnclaimed = {
      name: 'سلمان',
      rank: 'مشرف',
      status: 'approved',
      roomCode: 'LIVE99',
      preAllowed: true,
      isCreator: false,
      proofId: 'init_proof',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    };
    db.set(`rooms/${ROOM_ID}/members/mem_pre_unclaimed`, preUnclaimed);

    // 1. Visitor with live roomCode can list pre-allowed approved non-creator members even when another pre-allowed doc is already claimed,
    //    and can get the unclaimed pre-allowed doc. Wrong roomCode or suspended user is denied.
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/members`,
        {
          roomCode: 'LIVE99',
          preAllowed: true,
          status: 'approved',
          isCreator: false,
        },
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/members`,
        {
          roomCode: 'WRONG',
          preAllowed: true,
          status: 'approved',
          isCreator: false,
        },
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canList(
        db,
        `rooms/${ROOM_ID}/members`,
        {
          roomCode: 'LIVE99',
          preAllowed: true,
          status: 'approved',
          isCreator: false,
        },
        { uid: SUSPENDED_UID },
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canGet(
        db,
        `rooms/${ROOM_ID}/members/mem_pre_unclaimed`,
        { uid: VISITOR_UID },
        NOW
      )
    ).toBe(true);

    // 2. Claiming cannot modify name/rank/status or spoof another uid, and cannot happen with wrong roomCode
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}/members/mem_pre_unclaimed`,
        { ...preUnclaimed, userId: VISITOR_UID, rank: 'قائد', updatedAt: TS_NOW },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}/members/mem_pre_unclaimed`,
        { ...preUnclaimed, userId: VISITOR_UID, name: 'اسم مزيّف', updatedAt: TS_NOW },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}/members/mem_pre_unclaimed`,
        { ...preUnclaimed, userId: OTHER_USER_UID, updatedAt: TS_NOW },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(false);

    // 3. Updating strictly userId = auth.uid and updatedAt = request.time SUCCEEDS
    const claimedDoc = {
      ...preUnclaimed,
      userId: VISITOR_UID,
      updatedAt: TS_NOW,
    };
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}/members/mem_pre_unclaimed`,
        claimedDoc,
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(true);

    // 4. Once claimed, another user CANNOT read (get) or steal/re-claim the member record
    db.set(`rooms/${ROOM_ID}/members/mem_pre_unclaimed`, claimedDoc);
    expect(
      evaluator.canGet(
        db,
        `rooms/${ROOM_ID}/members/mem_pre_unclaimed`,
        { uid: OTHER_USER_UID },
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}/members/mem_pre_unclaimed`,
        { ...claimedDoc, userId: OTHER_USER_UID, updatedAt: TS_NOW },
        { uid: OTHER_USER_UID },
        [],
        NOW
      )
    ).toBe(false);

    // 5. Claimed owner CAN now send messages and update their own avatar/name
    expect(
      evaluator.canCreate(
        db,
        `rooms/${ROOM_ID}/messages/msg_pre_1`,
        {
          senderName: 'سلمان',
          senderRank: 'مشرف',
          memberId: 'mem_pre_unclaimed',
          senderUid: VISITOR_UID,
          text: 'دخلت فوراً بدون طلب',
          roomCode: 'LIVE99',
          ts: TS_NOW,
        },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(true);
    // SPEC-CHATAPI-1.0.0 §9 F5: changing to a preset icon needs a claim
    // for the new icon in this member's name (the client creates it
    // first via changeOwnRoomIcon); without it the same update is denied.
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}/members/mem_pre_unclaimed`,
        {
          ...claimedDoc,
          avatarType: 'icon',
          avatarIcon: 'rocket',
          updatedAt: TS_NOW,
        },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(false);
    db.set(`rooms/${ROOM_ID}/iconClaims/rocket`, {
      memberId: 'mem_pre_unclaimed',
      userId: VISITOR_UID,
      createdAt: TS_NOW,
    });
    expect(
      evaluator.canUpdate(
        db,
        `rooms/${ROOM_ID}/members/mem_pre_unclaimed`,
        {
          ...claimedDoc,
          avatarType: 'icon',
          avatarIcon: 'rocket',
          updatedAt: TS_NOW,
        },
        { uid: VISITOR_UID },
        [],
        NOW
      )
    ).toBe(true);
  });
});

describe('Developer claim lifecycle, isDeveloper escalation & username reservation race (Prompt 21)', () => {
  const evaluator = new FirestoreRulesEvaluator(rulesPath);
  const NOW = 1700000000000;
  const TS_NOW = simTimestamp(NOW);
  const TS_OLD = simTimestamp(NOW - 60000);

  const DEV_UID = 'uid_dev_pinned';
  const USER_A = 'uid_race_alpha';
  const USER_B = 'uid_race_beta';
  const USER_C = 'uid_race_gamma';

  function buildDeveloperDb(): Map<string, Record<string, unknown>> {
    const db = new Map<string, Record<string, unknown>>();
    db.set('platformConfig/developer', {
      uid: DEV_UID,
      username: 'ali_dev',
      createdAt: TS_OLD,
    });
    db.set(`users/${DEV_UID}`, {
      uid: DEV_UID,
      username: 'ali_dev',
      usernameLower: 'ali_dev',
      displayName: 'علي المطور',
      isDeveloper: true,
      status: 'active',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    db.set(`users/${USER_A}`, {
      uid: USER_A,
      username: 'alpha_user',
      usernameLower: 'alpha_user',
      displayName: 'ألفا',
      isDeveloper: false,
      status: 'active',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    db.set(`users/${USER_B}`, {
      uid: USER_B,
      username: 'beta_user',
      usernameLower: 'beta_user',
      displayName: 'بيتا',
      status: 'active',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    return db;
  }

  test('enforces developer claim lifecycle: absent claim blocks client bootstrap & privileges, pinned claim blocks second user and split-brain spoofing', () => {
    const emptyDb = new Map<string, Record<string, unknown>>();

    // 1. When platformConfig/developer is absent, no client can bootstrap-claim it (out-of-band console pin only)
    expect(
      evaluator.canCreate(
        emptyDb,
        'platformConfig/developer',
        { uid: USER_A, username: 'alpha_user', createdAt: TS_NOW },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        emptyDb,
        'platformConfig/developer',
        { uid: DEV_UID, username: 'ali_dev', createdAt: TS_NOW },
        { uid: DEV_UID },
        [],
        NOW
      )
    ).toBe(false);

    // 2. Signed-in user may read platformConfig/developer doc existence, while list & other configIds & anon reads are denied
    expect(
      evaluator.canGet(emptyDb, 'platformConfig/developer', { uid: USER_A }, NOW)
    ).toBe(true);
    expect(
      evaluator.canGet(emptyDb, 'platformConfig/developer', null, NOW)
    ).toBe(false);
    expect(
      evaluator.canGet(emptyDb, 'platformConfig/other', { uid: USER_A }, NOW)
    ).toBe(false);
    expect(
      evaluator.canList(emptyDb, 'platformConfig', {}, { uid: USER_A }, NOW)
    ).toBe(false);

    // 3. Without platformConfig/developer, even a forged users/{uid}.isDeveloper === true grants zero developer permissions
    const missingClaimDb = new Map<string, Record<string, unknown>>([
      [
        `users/${USER_A}`,
        {
          uid: USER_A,
          username: 'alpha_user',
          usernameLower: 'alpha_user',
          displayName: 'ألفا',
          isDeveloper: true,
          status: 'active',
          createdAt: TS_OLD,
          updatedAt: TS_OLD,
        },
      ],
    ]);
    expect(
      evaluator.canList(missingClaimDb, 'users', {}, { uid: USER_A }, NOW)
    ).toBe(false);
    expect(
      evaluator.canCreate(
        missingClaimDb,
        'developerLogs/log_forged_1',
        {
          developerUid: USER_A,
          developerUsername: 'alpha_user',
          action: 'suspend_user',
          targetType: 'user',
          targetId: USER_B,
          targetLabel: 'beta_user',
          ts: TS_NOW,
        },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);

    // 4. Once platformConfig/developer is pinned to DEV_UID, a second user cannot create/update/delete it
    const devDb = buildDeveloperDb();
    expect(
      evaluator.canCreate(
        devDb,
        'platformConfig/developer',
        { uid: USER_B, username: 'beta_user', createdAt: TS_NOW },
        { uid: USER_B },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canUpdate(
        devDb,
        'platformConfig/developer',
        { uid: USER_B, username: 'beta_user', createdAt: TS_NOW },
        { uid: USER_B },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canDelete(devDb, 'platformConfig/developer', { uid: USER_B }, [], NOW)
    ).toBe(false);
    // Even the pinned developer cannot mutate or delete platformConfig/developer via client SDK
    expect(
      evaluator.canUpdate(
        devDb,
        'platformConfig/developer',
        { uid: USER_B, username: 'beta_user', createdAt: TS_NOW },
        { uid: DEV_UID },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canDelete(devDb, 'platformConfig/developer', { uid: DEV_UID }, [], NOW)
    ).toBe(false);

    // 5. Split-brain check: both platformConfig/developer.uid AND users/{uid}.isDeveloper == true are required
    const splitClaimOnly = new Map(devDb);
    splitClaimOnly.set(`users/${USER_A}`, {
      uid: USER_A,
      username: 'alpha_user',
      usernameLower: 'alpha_user',
      displayName: 'ألفا',
      isDeveloper: true, // Forged flag while platformConfig/developer still points to DEV_UID
      status: 'active',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    expect(
      evaluator.canList(splitClaimOnly, 'users', {}, { uid: USER_A }, NOW)
    ).toBe(false);

    const claimWithoutUserFlag = new Map(devDb);
    claimWithoutUserFlag.set('platformConfig/developer', {
      uid: USER_B,
      username: 'beta_user',
      createdAt: TS_OLD,
    });
    expect(
      evaluator.canList(claimWithoutUserFlag, 'users', {}, { uid: USER_B }, NOW)
    ).toBe(false);

    // 6. Legitimate pinned developer passes isDeveloper() across reads and log writes
    expect(evaluator.canList(devDb, 'users', {}, { uid: DEV_UID }, NOW)).toBe(
      true
    );
    expect(
      evaluator.canGet(devDb, `users/${USER_A}`, { uid: DEV_UID }, NOW)
    ).toBe(true);
  });

  test('blocks isDeveloper privilege escalation on users/{uid} create and update while permitting valid profile updates', () => {
    const devDb = buildDeveloperDb();

    // 1. Create with isDeveloper: true is rejected; isDeveloper: false or omitted succeeds
    const baseNewProfile = {
      uid: USER_C,
      username: 'gamma_user',
      usernameLower: 'gamma_user',
      displayName: 'جاما',
      status: 'active',
      createdAt: TS_NOW,
      updatedAt: TS_NOW,
    };
    expect(
      evaluator.canCreate(
        devDb,
        `users/${USER_C}`,
        { ...baseNewProfile, isDeveloper: true },
        { uid: USER_C },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        devDb,
        `users/${USER_C}`,
        { ...baseNewProfile, isDeveloper: false, status: 'suspended' },
        { uid: USER_C },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        devDb,
        `users/${USER_C}`,
        { ...baseNewProfile, isDeveloper: false },
        { uid: USER_C },
        [],
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canCreate(
        devDb,
        `users/${USER_C}`,
        baseNewProfile,
        { uid: USER_C },
        [],
        NOW
      )
    ).toBe(true);

    // 2. Self-update trying to flip isDeveloper: false -> true (USER_A) or inject isDeveloper: true when omitted (USER_B) is rejected
    const userADoc = devDb.get(`users/${USER_A}`)!;
    const userBDoc = devDb.get(`users/${USER_B}`)!;
    expect(
      evaluator.canUpdate(
        devDb,
        `users/${USER_A}`,
        { ...userADoc, isDeveloper: true, updatedAt: TS_NOW },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canUpdate(
        devDb,
        `users/${USER_B}`,
        { ...userBDoc, isDeveloper: true, updatedAt: TS_NOW },
        { uid: USER_B },
        [],
        NOW
      )
    ).toBe(false);
    // Owner cannot drop existing isDeveloper key either
    const { isDeveloper: _omitDev, ...userAWithoutDev } = userADoc;
    expect(
      evaluator.canUpdate(
        devDb,
        `users/${USER_A}`,
        { ...userAWithoutDev, updatedAt: TS_NOW },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);

    // 3. Regular active user updating displayName/avatar without elevating isDeveloper succeeds
    expect(
      evaluator.canUpdate(
        devDb,
        `users/${USER_A}`,
        {
          ...userADoc,
          displayName: 'ألفا المحدث',
          avatarType: 'icon',
          avatarIcon: 'rocket',
          updatedAt: TS_NOW,
        },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canUpdate(
        devDb,
        `users/${USER_B}`,
        { ...userBDoc, displayName: 'بيتا المحدث', updatedAt: TS_NOW },
        { uid: USER_B },
        [],
        NOW
      )
    ).toBe(true);

    // 4. Developer moderating another user cannot elevate target user's isDeveloper: true, but can suspend/reactivate cleanly
    expect(
      evaluator.canUpdate(
        devDb,
        `users/${USER_A}`,
        { ...userADoc, status: 'suspended', isDeveloper: true, updatedAt: TS_NOW },
        { uid: DEV_UID },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canUpdate(
        devDb,
        `users/${USER_A}`,
        { ...userADoc, status: 'suspended', updatedAt: TS_NOW },
        { uid: DEV_UID },
        [],
        NOW
      )
    ).toBe(true);

    // 5. Suspended user cannot update own profile, and nobody can delete users/{uid}
    const suspendedDb = new Map(devDb);
    suspendedDb.set(`users/${USER_A}`, { ...userADoc, status: 'suspended' });
    expect(
      evaluator.canUpdate(
        suspendedDb,
        `users/${USER_A}`,
        { ...userADoc, status: 'suspended', displayName: 'محاولة', updatedAt: TS_NOW },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canDelete(devDb, `users/${USER_A}`, { uid: USER_A }, [], NOW)
    ).toBe(false);
    expect(
      evaluator.canDelete(devDb, `users/${USER_A}`, { uid: DEV_UID }, [], NOW)
    ).toBe(false);
  });

  test('enforces username reservation race (!exists) and immutability on usernames/{usernameHash}', () => {
    const emptyDb = new Map<string, Record<string, unknown>>();
    const hashId = 'a'.repeat(64);
    const claimAlpha = {
      uid: USER_A,
      username: 'shared_handle',
      createdAt: TS_NOW,
    };
    const claimBeta = {
      uid: USER_B,
      username: 'shared_handle',
      createdAt: TS_NOW,
    };
    const profileAlpha = {
      uid: USER_A,
      username: 'shared_handle',
      usernameLower: 'shared_handle',
      displayName: 'ألفا',
      isDeveloper: false,
      status: 'active',
      createdAt: TS_NOW,
      updatedAt: TS_NOW,
    };

    // 1. Unauthenticated creation and spoofed uid / wrong timestamp / invalid hash id are all denied
    expect(
      evaluator.canCreate(
        emptyDb,
        `usernames/${hashId}`,
        claimAlpha,
        null,
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        emptyDb,
        `usernames/${hashId}`,
        claimAlpha,
        { uid: USER_B }, // uid mismatch with request.auth.uid
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        emptyDb,
        `usernames/${hashId}`,
        { ...claimAlpha, createdAt: TS_OLD },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        emptyDb,
        'usernames/invalid.hash!id',
        claimAlpha,
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);

    // 2. First registrant wins when !exists(usernames/{hashId}) in an atomic registration batch
    const atomicBatch: BatchWriteSpec[] = [
      { op: 'create', path: `usernames/${hashId}`, data: claimAlpha },
      { op: 'create', path: `users/${USER_A}`, data: profileAlpha },
    ];
    expect(
      evaluator.canCreate(
        emptyDb,
        `usernames/${hashId}`,
        claimAlpha,
        { uid: USER_A },
        atomicBatch,
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canCreate(
        emptyDb,
        `users/${USER_A}`,
        profileAlpha,
        { uid: USER_A },
        atomicBatch,
        NOW
      )
    ).toBe(true);

    // 3. Race loser: once USER_A commits usernames/{hashId}, USER_B (and even USER_A) cannot create or overwrite it
    const claimedDb = new Map<string, Record<string, unknown>>([
      [`usernames/${hashId}`, claimAlpha],
      [`users/${USER_A}`, profileAlpha],
    ]);
    expect(
      evaluator.canCreate(
        claimedDb,
        `usernames/${hashId}`,
        claimBeta,
        { uid: USER_B },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        claimedDb,
        `usernames/${hashId}`,
        claimAlpha,
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);
    // A concurrent setDoc on an existing doc hits allow update (which must remain false)
    expect(
      evaluator.canUpdate(
        claimedDb,
        `usernames/${hashId}`,
        claimBeta,
        { uid: USER_B },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canUpdate(
        claimedDb,
        `usernames/${hashId}`,
        claimAlpha,
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);

    // 4. Nobody (owner or developer) can delete or list usernames, while signed-in get is permitted
    expect(
      evaluator.canDelete(claimedDb, `usernames/${hashId}`, { uid: USER_A }, [], NOW)
    ).toBe(false);
    expect(
      evaluator.canDelete(claimedDb, `usernames/${hashId}`, { uid: DEV_UID }, [], NOW)
    ).toBe(false);
    expect(
      evaluator.canList(claimedDb, 'usernames', {}, { uid: DEV_UID }, NOW)
    ).toBe(false);
    expect(
      evaluator.canGet(claimedDb, `usernames/${hashId}`, { uid: USER_B }, NOW)
    ).toBe(true);
    expect(
      evaluator.canGet(claimedDb, `usernames/${hashId}`, null, NOW)
    ).toBe(false);
  });

  test('validates room message mediaType, https mediaUrl/mediaThumbUrl, optional caption, and non-member rejection (Prompt 22)', () => {
    const db = new Map<string, Record<string, unknown>>([
      [
        'rooms/room_media_rules',
        {
          name: 'غرفة الوسائط',
          code: 'MEDIA1',
          creatorToken: 'CREATOR_TOKEN_1234567890ABCD',
          creatorUid: DEV_UID,
          ranks: ['قائد', 'عضو'],
          createdAt: TS_OLD,
        },
      ],
      [
        `users/${USER_A}`,
        {
          uid: USER_A,
          username: 'alpha_user',
          usernameLower: 'alpha_user',
          displayName: 'ألفا',
          isDeveloper: false,
          status: 'active',
          createdAt: TS_OLD,
          updatedAt: TS_OLD,
        },
      ],
      [
        'rooms/room_media_rules/members/mem_alpha',
        {
          name: 'ألفا',
          rank: 'عضو',
          status: 'approved',
          roomCode: 'MEDIA1',
          preAllowed: false,
          isCreator: false,
          userId: USER_A,
          proofId: 'proof_1',
          createdAt: TS_OLD,
          updatedAt: TS_OLD,
        },
      ],
    ]);

    const imgUrl =
      'https://proj.supabase.co/storage/v1/object/public/room-media/room_media_rules/uuid-pic.jpg';
    const vidUrl =
      'https://proj.supabase.co/storage/v1/object/public/room-media/room_media_rules/uuid-vid.mp4';
    const thumbUrl =
      'https://proj.supabase.co/storage/v1/object/public/room-media/room_media_rules/uuid-thumb.jpg';

    // 1. Approved member can send image without text, image with caption, and video with mediaThumbUrl
    const imgNoText = {
      senderName: 'ألفا',
      senderRank: 'عضو',
      memberId: 'mem_alpha',
      senderUid: USER_A,
      mediaType: 'image',
      mediaUrl: imgUrl,
      roomCode: 'MEDIA1',
      ts: TS_NOW,
    };
    expect(
      evaluator.canCreate(
        db,
        'rooms/room_media_rules/messages/m_img_1',
        imgNoText,
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(true);

    expect(
      evaluator.canCreate(
        db,
        'rooms/room_media_rules/messages/m_vid_1',
        {
          senderName: 'ألفا',
          senderRank: 'عضو',
          memberId: 'mem_alpha',
          senderUid: USER_A,
          text: 'فيديو توضيحي',
          mediaType: 'video',
          mediaUrl: vidUrl,
          mediaThumbUrl: thumbUrl,
          roomCode: 'MEDIA1',
          ts: TS_NOW,
        },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(true);

    // 2. Non-member cannot send media message
    expect(
      evaluator.canCreate(
        db,
        'rooms/room_media_rules/messages/m_non_member',
        {
          senderName: 'بيتا',
          senderRank: 'عضو',
          memberId: 'mem_fake',
          senderUid: USER_B,
          mediaType: 'image',
          mediaUrl: imgUrl,
          roomCode: 'MEDIA1',
          ts: TS_NOW,
        },
        { uid: USER_B },
        [],
        NOW
      )
    ).toBe(false);

    // 3. Rejects non-https mediaUrl, invalid mediaType, mediaThumbUrl on image, orphan mediaUrl, empty message, or shadow field
    expect(
      evaluator.canCreate(
        db,
        'rooms/room_media_rules/messages/m_http',
        { ...imgNoText, mediaUrl: 'http://proj.supabase.co/pic.jpg' },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        db,
        'rooms/room_media_rules/messages/m_bad_type',
        { ...imgNoText, mediaType: 'audio' },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        db,
        'rooms/room_media_rules/messages/m_img_thumb',
        { ...imgNoText, mediaThumbUrl: thumbUrl },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        db,
        'rooms/room_media_rules/messages/m_bad_thumb_http',
        {
          ...imgNoText,
          mediaType: 'video',
          mediaUrl: vidUrl,
          mediaThumbUrl: 'http://proj.supabase.co/thumb.jpg',
        },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        db,
        'rooms/room_media_rules/messages/m_empty',
        {
          senderName: 'ألفا',
          senderRank: 'عضو',
          memberId: 'mem_alpha',
          senderUid: USER_A,
          roomCode: 'MEDIA1',
          ts: TS_NOW,
        },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canCreate(
        db,
        'rooms/room_media_rules/messages/m_shadow',
        { ...imgNoText, fileSize: 1234 },
        { uid: USER_A },
        [],
        NOW
      )
    ).toBe(false);

    // 4. Room code sync update works for media-only message while preserving media fields immutably
    db.set('rooms/room_media_rules/messages/m_img_1', imgNoText);
    db.set('rooms/room_media_rules', {
      ...db.get('rooms/room_media_rules')!,
      code: 'MEDIA2',
    });
    expect(
      evaluator.canUpdate(
        db,
        'rooms/room_media_rules/messages/m_img_1',
        { ...imgNoText, roomCode: 'MEDIA2' },
        { uid: DEV_UID },
        [],
        NOW
      )
    ).toBe(true);
    expect(
      evaluator.canUpdate(
        db,
        'rooms/room_media_rules/messages/m_img_1',
        { ...imgNoText, roomCode: 'MEDIA2', mediaUrl: vidUrl },
        { uid: DEV_UID },
        [],
        NOW
      )
    ).toBe(false);
  });
});


describe('activeSessionId rules (SPEC-SCR §1, single session)', () => {
  const evaluator = new FirestoreRulesEvaluator(rulesPath);
  const NOW = 1700000000000;
  const TS_NOW = simTimestamp(NOW);
  const TS_OLD = simTimestamp(NOW - 60000);
  const MEMBER_UID = 'uid_member_2';
  const OTHER_UID = 'uid_other_4';
  const DEV_UID = 'uid_dev_0';
  const SESSION_ID = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // 24 chars, the generated format

  function seedDb(): Map<string, Record<string, unknown>> {
    const db = new Map<string, Record<string, unknown>>();
    db.set('platformConfig/developer', {
      uid: DEV_UID,
      username: 'ali_dev',
      createdAt: TS_OLD,
    });
    db.set(`users/${DEV_UID}`, {
      uid: DEV_UID,
      username: 'ali_dev',
      usernameLower: 'ali_dev',
      displayName: 'علي المطور',
      isDeveloper: true,
      status: 'active',
      createdAt: TS_OLD,
      updatedAt: TS_OLD,
    });
    for (const [uid, uname] of [
      [MEMBER_UID, 'member2'],
      [OTHER_UID, 'other4'],
    ] as const) {
      db.set(`users/${uid}`, {
        uid,
        username: uname,
        usernameLower: uname,
        displayName: uname,
        isDeveloper: false,
        status: 'active',
        createdAt: TS_OLD,
        updatedAt: TS_OLD,
      });
    }
    return db;
  }

  function memberProfile(overrides: Record<string, unknown> = {}) {
    return {
      uid: MEMBER_UID,
      username: 'member2',
      usernameLower: 'member2',
      displayName: 'member2',
      isDeveloper: false,
      status: 'active',
      createdAt: TS_OLD,
      updatedAt: TS_NOW,
      ...overrides,
    };
  }

  test('the owner may rotate only activeSessionId + updatedAt', () => {
    const db = seedDb();
    expect(
      evaluator.canUpdate(
        db,
        `users/${MEMBER_UID}`,
        memberProfile({ activeSessionId: SESSION_ID }),
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(true);
  });

  test('activeSessionId is not a privilege-escalation path: owner cannot change uid / username / isDeveloper / status with it', () => {
    const db = seedDb();
    const base = { activeSessionId: SESSION_ID };
    expect(
      evaluator.canUpdate(
        db,
        `users/${MEMBER_UID}`,
        memberProfile({ ...base, isDeveloper: true }),
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canUpdate(
        db,
        `users/${MEMBER_UID}`,
        memberProfile({ ...base, username: 'hacker', usernameLower: 'hacker' }),
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canUpdate(
        db,
        `users/${MEMBER_UID}`,
        memberProfile({ ...base, status: 'suspended' }),
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);
    expect(
      evaluator.canUpdate(
        db,
        `users/${MEMBER_UID}`,
        memberProfile({ ...base, uid: 'someone-else' }),
        { uid: MEMBER_UID },
        [],
        NOW
      )
    ).toBe(false);
  });

  test('nobody else may write another user’s activeSessionId', () => {
    const db = seedDb();
    // Another signed-in user: neither the owner branch nor the developer
    // branch covers activeSessionId.
    expect(
      evaluator.canUpdate(
        db,
        `users/${MEMBER_UID}`,
        memberProfile({ activeSessionId: SESSION_ID }),
        { uid: OTHER_UID },
        [],
        NOW
      )
    ).toBe(false);
    // The developer branch may only touch status + updatedAt.
    expect(
      evaluator.canUpdate(
        db,
        `users/${MEMBER_UID}`,
        memberProfile({ activeSessionId: SESSION_ID, status: 'suspended' }),
        { uid: DEV_UID },
        [],
        NOW
      )
    ).toBe(false);
  });

  test('malformed activeSessionId values are rejected', () => {
    const db = seedDb();
    for (const bad of ['ABC', 12345, 'A'.repeat(129), '']) {
      expect(
        evaluator.canUpdate(
          db,
          `users/${MEMBER_UID}`,
          memberProfile({ activeSessionId: bad }),
          { uid: MEMBER_UID },
          [],
          NOW
        )
      ).toBe(false);
    }
  });

  test('a profile may be created carrying a valid activeSessionId', () => {
    const db = seedDb();
    expect(
      evaluator.canCreate(
        db,
        `users/new_user_9`,
        {
          uid: 'new_user_9',
          username: 'newuser',
          usernameLower: 'newuser',
          displayName: 'newuser',
          status: 'active',
          activeSessionId: SESSION_ID,
          createdAt: TS_NOW,
          updatedAt: TS_NOW,
        },
        { uid: 'new_user_9' },
        [],
        NOW
      )
    ).toBe(true);
  });
});
