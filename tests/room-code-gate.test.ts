import { readFileSync } from 'node:fs';
import {
  normalizeRoomCode,
  repairRoomCodeSync,
  updateRoomSettings,
  verifyRoomCodeAndFetchMembers,
  type RoomMemberRecord,
  type RoomSettingsBatchOp,
} from '../src/services/rooms';

function makeMember(
  overrides: Partial<RoomMemberRecord> & { id: string; name: string }
): RoomMemberRecord {
  return {
    rank: 'عضو',
    status: 'approved',
    roomCode: '99',
    preAllowed: true,
    isCreator: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('Room Code Gate & Sync Integrity (Prompt 9)', () => {
  test('normalizeRoomCode converts Arabic & Persian digits, strips whitespace, and uppercases letters', () => {
    expect(normalizeRoomCode(' ٩٩ ')).toBe('99');
    expect(normalizeRoomCode('۰۱۲۳۴۵۶۷۸۹')).toBe('0123456789');
    expect(normalizeRoomCode('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789');
    expect(normalizeRoomCode('  ab ١٢  cd ۳۴ \t')).toBe('AB12CD34');
    expect(normalizeRoomCode('')).toBe('');
  });

  test('verifyRoomCodeAndFetchMembers rejects wrong code even when stale members exist and rejects empty members list', async () => {
    await expect(
      verifyRoomCodeAndFetchMembers('room-99', 'WRONG', {
        readRoomDoc: async () => ({ code: '99' }),
        queryMembersByCode: async (_roomId, code) =>
          code === 'WRONG'
            ? [makeMember({ id: 'm1', name: 'علي', isCreator: true, roomCode: 'WRONG' })]
            : [],
      })
    ).rejects.toThrow('الرمز غير صحيح');

    await expect(
      verifyRoomCodeAndFetchMembers('room-99', '99', {
        readRoomDoc: async () => ({ code: '99' }),
        queryMembersByCode: async () => [],
      })
    ).rejects.toThrow('الرمز غير صحيح');

    await expect(
      verifyRoomCodeAndFetchMembers('room-99', '   ', {
        readRoomDoc: async () => ({ code: '99' }),
        queryMembersByCode: async () => [],
      })
    ).rejects.toThrow('الرمز غير صحيح');
  });

  test('verifyRoomCodeAndFetchMembers accepts Arabic numerals matching rooms.code', async () => {
    let receivedQueryCode = '';
    const members = await verifyRoomCodeAndFetchMembers('room-99', ' ٩٩ ', {
      readRoomDoc: async () => ({ code: '99' }),
      queryMembersByCode: async (_roomId, code) => {
        receivedQueryCode = code;
        return [
          makeMember({
            id: 'creator-1',
            name: 'أبو معاذ',
            rank: 'قائد',
            isCreator: true,
            roomCode: '99',
          }),
        ];
      },
    });

    expect(receivedQueryCode).toBe('99');
    expect(members).toHaveLength(1);
    expect(members[0].id).toBe('creator-1');

    const mixed = await verifyRoomCodeAndFetchMembers('room-ab12', ' a b ١٢ ', {
      readRoomDoc: async () => ({ code: 'AB12' }),
      queryMembersByCode: async (_roomId, code) =>
        code === 'AB12'
          ? [makeMember({ id: 'creator-2', name: 'علي', isCreator: true, roomCode: 'AB12' })]
          : [],
    });
    expect(mixed).toHaveLength(1);
  });

  test('updateRoomSettings rejects stale oldCode after re-reading live creator/room record and leaves room unsplit', async () => {
    const dbState = {
      roomCode: 'LIVE9999',
      userRoomCode: 'LIVE9999',
      memberCodes: new Map<string, string>([
        ['creator-1', 'LIVE9999'],
        ['member-2', 'LIVE9999'],
      ]),
    };
    const committedBatches: RoomSettingsBatchOp[][] = [];
    let idSeq = 0;

    await expect(
      updateRoomSettings(
        {
          roomId: 'room-99',
          oldCode: 'STALE111',
          creatorToken: 'TOKEN_1234567890123456',
          name: 'غرفة الاختبار',
          code: 'NEW77777',
          ranks: ['قائد', 'عضو'],
          allowedMembers: [{ id: 'member-2', name: 'خالد', rank: 'عضو' }],
        },
        {
          getCallerUid: () => 'uid-creator',
          readCreatorUserRoom: async () => ({
            exists: true,
            roomCode: dbState.userRoomCode,
          }),
          readRoomDoc: async () => ({
            name: 'غرفة الاختبار',
            code: dbState.roomCode,
            ranks: ['قائد', 'عضو'],
            creatorUid: 'uid-creator',
          }),
          listAllMembers: async () => [
            makeMember({
              id: 'creator-1',
              name: 'أبو معاذ',
              rank: 'قائد',
              isCreator: true,
              roomCode: 'LIVE9999',
            }),
            makeMember({
              id: 'member-2',
              name: 'خالد',
              rank: 'عضو',
              roomCode: 'LIVE9999',
            }),
          ],
          allocateDocId: () => `doc-${++idSeq}`,
          commitBatchOps: async (ops) => {
            committedBatches.push(ops);
          },
          saveLocalCreatorSession: () => {
            throw new Error('should not update local session on stale error');
          },
        }
      )
    ).rejects.toThrow();

    expect(committedBatches).toHaveLength(0);
    expect(dbState.roomCode).toBe('LIVE9999');
    expect(dbState.userRoomCode).toBe('LIVE9999');
    expect(dbState.memberCodes.get('creator-1')).toBe('LIVE9999');
    expect(dbState.memberCodes.get('member-2')).toBe('LIVE9999');
  });

  test('updateRoomSettings commits member sync in the same batch and rolls back to oldCode if follow-up sync fails', async () => {
    const dbState = {
      roomCode: 'OLD11111',
      userRoomCode: 'OLD11111',
      memberCodes: new Map<string, string>([
        ['creator-1', 'OLD11111'],
        ['member-2', 'OLD11111'],
      ]),
      messageCodes: new Map<string, string>([['msg-1', 'OLD11111']]),
    };

    const applyOps = (ops: RoomSettingsBatchOp[]) => {
      for (const op of ops) {
        if (op.collectionPath === 'rooms' && op.docId === 'room-99') {
          dbState.roomCode = String(op.data.code);
        } else if (op.collectionPath === 'users/uid-creator/rooms' && op.docId === 'room-99') {
          dbState.userRoomCode = String(op.data.roomCode);
        } else if (op.collectionPath === 'rooms/room-99/members' && op.docId) {
          if (typeof op.data.roomCode === 'string') {
            dbState.memberCodes.set(op.docId, op.data.roomCode);
          }
        } else if (op.collectionPath === 'rooms/room-99/messages' && op.docId) {
          if (typeof op.data.roomCode === 'string') {
            dbState.messageCodes.set(op.docId, op.data.roomCode);
          }
        }
      }
    };

    let commitCallCount = 0;
    let idSeq = 0;

    await expect(
      updateRoomSettings(
        {
          roomId: 'room-99',
          oldCode: 'OLD11111',
          creatorToken: 'TOKEN_1234567890123456',
          name: 'غرفة ٩٩',
          code: ' ٩٩٩٩٩٩٩٩ ',
          ranks: ['قائد', 'عضو'],
          allowedMembers: [{ id: 'member-2', name: 'خالد', rank: 'عضو' }],
        },
        {
          getCallerUid: () => 'uid-creator',
          readCreatorUserRoom: async () => ({ exists: true, roomCode: 'OLD11111' }),
          readRoomDoc: async () => ({
            name: 'غرفة ٩٩',
            code: 'OLD11111',
            ranks: ['قائد', 'عضو'],
            creatorUid: 'uid-creator',
          }),
          listAllMembers: async () => [
            makeMember({
              id: 'creator-1',
              name: 'أبو معاذ',
              rank: 'قائد',
              isCreator: true,
              roomCode: 'OLD11111',
            }),
            makeMember({
              id: 'member-2',
              name: 'خالد',
              rank: 'عضو',
              roomCode: 'OLD11111',
            }),
          ],
          collectSubcollectionCodeDocs: async (_roomId, sub) =>
            sub === 'messages'
              ? [{ subcollection: 'messages', id: 'msg-1', roomCode: 'OLD11111' }]
              : [],
          allocateDocId: () => `doc-${++idSeq}`,
          commitBatchOps: async (ops) => {
            commitCallCount += 1;
            // Batch 1 is the atomic primary batch (rooms + userRoom + members).
            // Fail Batch 2 (messages code sync) to verify rollback restores oldCode everywhere.
            if (commitCallCount === 2) {
              throw new Error('Simulated chunk failure during messages sync');
            }
            applyOps(ops);
          },
          saveLocalCreatorSession: () => {
            throw new Error('should not save session when sync fails and rolls back');
          },
        }
      )
    ).rejects.toThrow('تمت استعادة الرمز القديم');

    expect(dbState.roomCode).toBe('OLD11111');
    expect(dbState.userRoomCode).toBe('OLD11111');
    expect(dbState.memberCodes.get('creator-1')).toBe('OLD11111');
    expect(dbState.memberCodes.get('member-2')).toBe('OLD11111');
    expect(dbState.messageCodes.get('msg-1')).toBe('OLD11111');
  });

  test('repairRoomCodeSync re-syncs split members and messages to current rooms.code (room 99 scenario)', async () => {
    const dbState = {
      roomCode: '99',
      userRoomCode: 'OLD11111',
      memberCodes: new Map<string, string>([
        ['creator-1', 'OLD11111'],
        ['member-2', 'OLD11111'],
        ['member-3', '99'],
      ]),
      messageCodes: new Map<string, string>([
        ['msg-1', 'OLD11111'],
        ['msg-2', '99'],
      ]),
    };
    let idSeq = 0;

    const result = await repairRoomCodeSync(
      {
        roomId: 'room-99',
        creatorToken: 'TOKEN_1234567890123456',
        fallbackCode: 'OLD11111',
      },
      {
        getCallerUid: () => 'uid-creator',
        readRoomDoc: async () => ({
          name: 'غرفة 99',
          code: '99',
          ranks: ['قائد', 'عضو'],
          creatorUid: 'uid-creator',
        }),
        readCreatorUserRoom: async () => ({
          exists: true,
          roomCode: dbState.userRoomCode,
          memberId: 'creator-1',
          memberName: 'أبو معاذ',
          roomName: 'غرفة 99',
          rank: 'قائد',
        }),
        listAllMembers: async () => [
          makeMember({
            id: 'creator-1',
            name: 'أبو معاذ',
            rank: 'قائد',
            isCreator: true,
            roomCode: dbState.memberCodes.get('creator-1'),
          }),
          makeMember({
            id: 'member-2',
            name: 'خالد',
            rank: 'عضو',
            roomCode: dbState.memberCodes.get('member-2'),
          }),
          makeMember({
            id: 'member-3',
            name: 'سعد',
            rank: 'عضو',
            roomCode: dbState.memberCodes.get('member-3'),
          }),
        ],
        listSubcollectionDocs: async (_roomId, sub) =>
          sub === 'messages'
            ? [
                {
                  subcollection: 'messages',
                  id: 'msg-1',
                  roomCode: dbState.messageCodes.get('msg-1')!,
                },
                {
                  subcollection: 'messages',
                  id: 'msg-2',
                  roomCode: dbState.messageCodes.get('msg-2')!,
                },
              ]
            : [],
        allocateDocId: () => `rep-${++idSeq}`,
        commitBatchOps: async (ops) => {
          for (const op of ops) {
            if (op.collectionPath === 'users/uid-creator/rooms' && op.docId === 'room-99') {
              dbState.userRoomCode = String(op.data.roomCode);
            } else if (op.collectionPath === 'rooms/room-99/members' && op.docId) {
              dbState.memberCodes.set(op.docId, String(op.data.roomCode));
            } else if (op.collectionPath === 'rooms/room-99/messages' && op.docId) {
              dbState.messageCodes.set(op.docId, String(op.data.roomCode));
            }
          }
        },
        saveLocalCreatorSession: () => {},
      }
    );

    expect(result.code).toBe('99');
    expect(result.updatedMembersCount).toBe(2);
    expect(result.updatedRecordsCount).toBe(1);
    expect(result.totalMembersCount).toBe(3);
    expect(dbState.userRoomCode).toBe('99');
    expect(dbState.memberCodes.get('creator-1')).toBe('99');
    expect(dbState.memberCodes.get('member-2')).toBe('99');
    expect(dbState.messageCodes.get('msg-1')).toBe('99');
  });

  test('pages wire normalizeRoomCode and creator repairRoomCodeSync button', () => {
    const roomSource = readFileSync(
      new URL('../src/pages/RoomPage.tsx', import.meta.url),
      'utf8'
    );
    const settingsSource = readFileSync(
      new URL('../src/pages/RoomSettingsPage.tsx', import.meta.url),
      'utf8'
    );
    const createSource = readFileSync(
      new URL('../src/pages/CreateRoomPage.tsx', import.meta.url),
      'utf8'
    );

    expect(roomSource).toContain('normalizeRoomCode');
    expect(roomSource).toContain('repairRoomCodeSync');
    expect(roomSource).toContain('إصلاح رمز الغرفة');

    expect(settingsSource).toContain('normalizeRoomCode');
    expect(settingsSource).toContain('repairRoomCodeSync');
    expect(settingsSource).toContain('إصلاح رمز الغرفة');

    expect(createSource).toContain('normalizeRoomCode');
  });
});

describe('Visitor Room Code Gate via Messages List (Prompt 17)', () => {
  function permissionDeniedError(): Error & { code: string } {
    const err = new Error('Missing or insufficient permissions.') as Error & {
      code: string;
    };
    err.code = 'permission-denied';
    return err;
  }

  test('visitor with correct room code enters via code-gated messages list even when rooms/{id} and members reads are denied or empty', async () => {
    let checkedMessagesRoom = '';
    let checkedMessagesCode = '';

    // Case 1: Both rooms/{id} and members queries fail with permission-denied
    const membersDeniedCase = await verifyRoomCodeAndFetchMembers(
      'room-99',
      ' ٩٩ ',
      {
        readRoomDoc: async () => {
          throw permissionDeniedError();
        },
        queryMembersByCode: async () => {
          throw permissionDeniedError();
        },
        verifyMessagesByCode: async (roomId, code) => {
          checkedMessagesRoom = roomId;
          checkedMessagesCode = code;
        },
      }
    );

    expect(membersDeniedCase).toEqual([]);
    expect(checkedMessagesRoom).toBe('room-99');
    expect(checkedMessagesCode).toBe('99');

    // Case 2: Visitor is not pre-allowed (scoped members query returns []), so messages gate validates code
    let verifiedEmptyMembersCase = false;
    const membersEmptyCase = await verifyRoomCodeAndFetchMembers(
      'room-99',
      'LIVE9999',
      {
        readRoomDoc: async () => {
          throw permissionDeniedError();
        },
        queryMembersByCode: async () => [],
        verifyMessagesByCode: async (_roomId, code) => {
          if (code !== 'LIVE9999') throw permissionDeniedError();
          verifiedEmptyMembersCase = true;
        },
      }
    );

    expect(verifiedEmptyMembersCase).toBe(true);
    expect(membersEmptyCase).toEqual([]);
  });

  test('visitor with wrong room code is rejected when rooms/{id}, members, and messages list reject permission', async () => {
    let messagesGateCalled = false;

    await expect(
      verifyRoomCodeAndFetchMembers('room-99', 'WRONG', {
        readRoomDoc: async () => {
          throw permissionDeniedError();
        },
        queryMembersByCode: async () => {
          throw permissionDeniedError();
        },
        verifyMessagesByCode: async () => {
          messagesGateCalled = true;
          throw permissionDeniedError();
        },
      })
    ).rejects.toThrow('الرمز غير صحيح');
    expect(messagesGateCalled).toBe(true);

    // Even if scoped members query returned [] instead of throwing, wrong code fails on messages gate
    await expect(
      verifyRoomCodeAndFetchMembers('room-99', 'WRONG', {
        readRoomDoc: async () => {
          throw permissionDeniedError();
        },
        queryMembersByCode: async () => [],
        verifyMessagesByCode: async () => {
          throw permissionDeniedError();
        },
      })
    ).rejects.toThrow('الرمز غير صحيح');
  });

  test('creator flow remains unchanged: reads rooms/{id} and members directly without invoking visitor messages gate', async () => {
    let messagesGateCalled = false;

    const creatorMembers = await verifyRoomCodeAndFetchMembers(
      'room-99',
      'LIVE9999',
      {
        readRoomDoc: async () => ({ code: 'LIVE9999' }),
        queryMembersByCode: async () => [
          makeMember({
            id: 'mem-creator',
            name: 'علي',
            rank: 'قائد',
            isCreator: true,
            roomCode: 'LIVE9999',
          }),
        ],
        verifyMessagesByCode: async () => {
          messagesGateCalled = true;
        },
      }
    );

    expect(messagesGateCalled).toBe(false);
    expect(creatorMembers).toHaveLength(1);
    expect(creatorMembers[0].isCreator).toBe(true);

    await expect(
      verifyRoomCodeAndFetchMembers('room-99', 'WRONG', {
        readRoomDoc: async () => ({ code: 'LIVE9999' }),
        queryMembersByCode: async () => [
          makeMember({
            id: 'mem-creator',
            name: 'علي',
            rank: 'قائد',
            isCreator: true,
            roomCode: 'LIVE9999',
          }),
        ],
        verifyMessagesByCode: async () => {
          messagesGateCalled = true;
        },
      })
    ).rejects.toThrow('الرمز غير صحيح');
    expect(messagesGateCalled).toBe(false);
  });
});

