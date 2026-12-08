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
      /match \/platformConfig\/\{configId\}[\s\S]*!exists\(\/databases\/\$\(database\)\/documents\/platformConfig\/developer\)[\s\S]*allow update, delete:\s*if false;/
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
    expect(rulesText).toMatch(
      /match \/messages\/\{messageId\}[\s\S]*allow delete:\s*if isValidId\(roomId\) && isValidId\(messageId\) && isDeveloper\(\);/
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
});

