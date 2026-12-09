// Requirement B — creator enters his own room directly (SPEC-SCR §2).
// TDD RED: written against the intended API before the fix exists.
import {
  approveJoinRequest,
  creatorMemberFromUserRoom,
  findCreatorMember,
  healCreatorDuplicateMembers,
  resolveCreatorDirectEntry,
  submitJoinRequest,
  type RoomMemberRecord,
  type RoomSettingsBatchOp,
} from '../src/services/rooms';
import type { UserRoomRecord } from '../src/services/auth';

function makeMember(
  overrides: Partial<RoomMemberRecord> & { id: string; name: string }
): RoomMemberRecord {
  return {
    rank: 'قائد',
    status: 'approved',
    roomCode: '99',
    preAllowed: true,
    isCreator: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function makeUserRoom(
  overrides: Partial<UserRoomRecord> & { roomId: string }
): UserRoomRecord {
  return {
    roomName: 'غرفة الاختبار',
    role: 'member',
    roomCode: '99',
    memberName: 'علي',
    updatedAt: new Date(),
    ...overrides,
  };
}

const CREATOR_UID = 'uid_creator';
const OTHER_UID = 'uid_other';

describe('creator direct entry resolution (SPEC-SCR §2.2)', () => {
  test('findCreatorMember matches only an approved creator doc for the uid', () => {
    const creator = makeMember({
      id: 'm_creator',
      name: 'علي',
      isCreator: true,
      userId: CREATOR_UID,
    });
    const duplicate = makeMember({
      id: 'm_dup',
      name: 'علي',
      isCreator: false,
      userId: CREATOR_UID,
    });
    const otherCreator = makeMember({
      id: 'm_other',
      name: 'خالد',
      isCreator: true,
      userId: OTHER_UID,
    });
    const removedCreator = makeMember({
      id: 'm_removed',
      name: 'علي',
      isCreator: true,
      userId: CREATOR_UID,
      status: 'removed',
    });
    expect(
      findCreatorMember([duplicate, otherCreator, creator], CREATOR_UID)
    ).toBe(creator);
    expect(findCreatorMember([duplicate], CREATOR_UID)).toBeNull();
    expect(findCreatorMember([creator], OTHER_UID)).toBeNull();
    expect(findCreatorMember([removedCreator], CREATOR_UID)).toBeNull();
    expect(findCreatorMember([], CREATOR_UID)).toBeNull();
  });

  test('RED (defect): synced role creator + no in-memory flag still enters directly from the synced entry alone', () => {
    // Search result / shared link / QR / reload: no forceCreatorAccess,
    // no initialRoom — only users/{uid}/rooms says role creator.
    const userRoom = makeUserRoom({
      roomId: 'room_1',
      role: 'creator',
      roomCode: '99',
      creatorToken: 'CREATORTOKEN1234567890',
      memberId: 'm_creator',
      memberName: 'علي',
      rank: 'قائد',
    });
    const resolved = resolveCreatorDirectEntry({
      userRoom,
      members: null,
      uid: CREATOR_UID,
    });
    expect(resolved.canEnter).toBe(true);
    expect(resolved.needsMemberLookup).toBe(false);
    expect(resolved.member?.isCreator).toBe(true);
    expect(resolved.member?.id).toBe('m_creator');
    expect(resolved.member?.name).toBe('علي');
  });

  test('synced role creator without a token needs a live member lookup instead of guessing', () => {
    const userRoom = makeUserRoom({
      roomId: 'room_1',
      role: 'creator',
      roomCode: '99',
      memberId: 'm_creator',
      memberName: 'علي',
    });
    const resolved = resolveCreatorDirectEntry({
      userRoom,
      members: null,
      uid: CREATOR_UID,
    });
    expect(resolved.canEnter).toBe(false);
    expect(resolved.needsMemberLookup).toBe(true);
  });

  test('live member list decides when the synced entry is present: creator doc found unlocks, deleted creator doc does not', () => {
    const userRoom = makeUserRoom({
      roomId: 'room_1',
      role: 'creator',
      roomCode: '99',
      creatorToken: 'CREATORTOKEN1234567890',
      memberId: 'm_creator',
    });
    const creator = makeMember({
      id: 'm_creator',
      name: 'علي',
      isCreator: true,
      userId: CREATOR_UID,
    });
    expect(
      resolveCreatorDirectEntry({
        userRoom,
        members: [creator],
        uid: CREATOR_UID,
      }).canEnter
    ).toBe(true);
    // Creator doc deleted server-side: must NOT unlock.
    expect(
      resolveCreatorDirectEntry({
        userRoom,
        members: [
          makeMember({ id: 'm_x', name: 'خالد', userId: OTHER_UID }),
        ],
        uid: CREATOR_UID,
      }).canEnter
    ).toBe(false);
  });

  test('no synced entry: a live creator doc for the uid still unlocks (link/QR for a creator whose sync entry is missing)', () => {
    const creator = makeMember({
      id: 'm_creator',
      name: 'علي',
      isCreator: true,
      userId: CREATOR_UID,
    });
    const resolved = resolveCreatorDirectEntry({
      userRoom: null,
      members: [creator],
      uid: CREATOR_UID,
    });
    expect(resolved.canEnter).toBe(true);
    expect(resolved.member).toBe(creator);
  });

  test('creatorMemberFromUserRoom falls back to the local session id when the synced entry has no memberId', () => {
    const entry = {
      roomId: 'room_1',
      roomName: 'غرفة',
      role: 'creator',
      roomCode: 'ROOM99',
      creatorToken: 'TOKEN1234567890',
      memberName: 'علي',
      rank: 'قائد',
    } as UserRoomRecord;
    expect(creatorMemberFromUserRoom(entry).id).toBe('');
    expect(
      creatorMemberFromUserRoom(entry, 'm_local_session').id
    ).toBe('m_local_session');
    expect(creatorMemberFromUserRoom(entry, 'm_local_session').isCreator).toBe(
      true
    );
  });

  test('fix round (REVIEW N1): the resolver carries the local-session fallback id into the synthesized creator member', () => {
    const userRoom = makeUserRoom({
      roomId: 'room_1',
      role: 'creator',
      roomCode: '99',
      creatorToken: 'CREATORTOKEN1234567890',
      memberName: 'علي',
    });
    const resolved = resolveCreatorDirectEntry({
      userRoom,
      members: null,
      uid: CREATOR_UID,
      fallbackMemberId: 'm_local_session',
    });
    expect(resolved.canEnter).toBe(true);
    expect(resolved.member?.id).toBe('m_local_session');
    expect(resolved.member?.isCreator).toBe(true);
  });

  test('a visitor (member role, no creator doc for the uid) never unlocks as creator', () => {
    const userRoom = makeUserRoom({
      roomId: 'room_1',
      role: 'member',
      memberId: 'm_member',
    });
    const otherCreator = makeMember({
      id: 'm_creator',
      name: 'علي',
      isCreator: true,
      userId: OTHER_UID,
    });
    expect(
      resolveCreatorDirectEntry({
        userRoom,
        members: [otherCreator],
        uid: CREATOR_UID,
      }).canEnter
    ).toBe(false);
    expect(
      resolveCreatorDirectEntry({ userRoom, members: [], uid: CREATOR_UID })
        .canEnter
    ).toBe(false);
    expect(
      resolveCreatorDirectEntry({
        userRoom: null,
        members: null,
        uid: CREATOR_UID,
      }).canEnter
    ).toBe(false);
  });
});

describe('submitJoinRequest creator guard (SPEC-SCR §2.2)', () => {
  test('RED (defect): a creator cannot create a join request for his own room', async () => {
    const creator = makeMember({
      id: 'm_creator',
      name: 'علي',
      isCreator: true,
      userId: CREATOR_UID,
    });
    let requestCreated = false;
    await expect(
      submitJoinRequest('room_1', '99', 'علي', 'قائد', 'غرفة الاختبار', undefined, {
        getUid: () => CREATOR_UID,
        fetchMembers: async () => [creator],
        createJoinRequestDoc: async () => {
          requestCreated = true;
          return 'req_1';
        },
      })
    ).rejects.toThrow('أنت منشئ هذه الغرفة');
    expect(requestCreated).toBe(false);
  });

  test('a real visitor with the same display name still gets a pending request', async () => {
    const creator = makeMember({
      id: 'm_creator',
      name: 'علي',
      isCreator: true,
      userId: CREATOR_UID,
    });
    let createdPayload: Record<string, unknown> | null = null;
    const result = await submitJoinRequest(
      'room_1',
      '99',
      'علي',
      'عضو',
      'غرفة الاختبار',
      undefined,
      {
        getUid: () => OTHER_UID,
        fetchMembers: async () => [creator],
        createJoinRequestDoc: async (_roomId, payload) => {
          createdPayload = payload;
          return 'req_2';
        },
        syncUserRoom: async () => {},
      }
    );
    expect(result.kind).toBe('pending');
    expect(createdPayload).not.toBeNull();
  });
});

describe('approveJoinRequest creator-doc match (SPEC-SCR §2.1.6)', () => {
  test('approving a creator requester reuses the creator doc instead of creating a duplicate member', async () => {
    const creator = makeMember({
      id: 'm_creator',
      name: 'علي',
      isCreator: true,
      userId: CREATOR_UID,
    });
    const ops: RoomSettingsBatchOp[] = [];
    let nextId = 0;
    const result = await approveJoinRequest(
      'room_1',
      '99',
      'CREATORTOKEN1234567890',
      {
        id: 'req_1',
        name: 'علي',
        requestedRank: 'قائد',
        uid: CREATOR_UID,
        createdAt: null,
      },
      undefined,
      {
        listMembers: async () => [creator],
        allocateDocId: () => `proof_${++nextId}`,
        commitBatchOps: async (captured) => {
          ops.push(...captured);
        },
      }
    );
    expect(result.memberId).toBe('m_creator');
    // No new member doc is created (no set into the members collection).
    expect(
      ops.filter(
        (op) =>
          op.kind === 'set' &&
          op.collectionPath === 'rooms/room_1/members'
      )
    ).toHaveLength(0);
    // The creator doc itself is updated (rank/status/proof), not duplicated.
    expect(
      ops.filter(
        (op) =>
          op.kind === 'update' &&
          op.collectionPath === 'rooms/room_1/members' &&
          op.docId === 'm_creator'
      )
    ).toHaveLength(1);
  });
});

describe('healCreatorDuplicateMembers self-heal (SPEC-SCR §2.2)', () => {
  test('marks the extra non-creator doc(s) for the same uid removed and touches nothing else', async () => {
    const creator = makeMember({
      id: 'm_creator',
      name: 'علي',
      isCreator: true,
      userId: CREATOR_UID,
    });
    const duplicate = makeMember({
      id: 'm_dup',
      name: 'علي',
      rank: 'قائد',
      isCreator: false,
      userId: CREATOR_UID,
    });
    const other = makeMember({
      id: 'm_other',
      name: 'خالد',
      isCreator: false,
      userId: OTHER_UID,
    });
    const ops: RoomSettingsBatchOp[] = [];
    let nextId = 0;
    const result = await healCreatorDuplicateMembers(
      'room_1',
      '99',
      'CREATORTOKEN1234567890',
      CREATOR_UID,
      [creator, duplicate, other],
      {
        allocateDocId: () => `proof_${++nextId}`,
        commitBatchOps: async (captured) => {
          ops.push(...captured);
        },
      }
    );
    expect(result.removedCount).toBe(1);
    // One creator-proof per duplicate, targeting the duplicate doc.
    const proofs = ops.filter(
      (op) =>
        op.kind === 'set' &&
        op.collectionPath === 'rooms/room_1/creatorProofs'
    );
    expect(proofs).toHaveLength(1);
    expect(proofs[0]?.data.action).toBe('remove_member');
    expect(proofs[0]?.data.targetId).toBe('m_dup');
    // The duplicate is marked removed (never deleted: rules forbid it).
    const updates = ops.filter(
      (op) =>
        op.kind === 'update' &&
        op.collectionPath === 'rooms/room_1/members'
    );
    expect(updates).toHaveLength(1);
    expect(updates[0]?.docId).toBe('m_dup');
    expect(updates[0]?.data.status).toBe('removed');
    // A history event is recorded for the removal.
    expect(
      ops.filter(
        (op) =>
          op.kind === 'set' &&
          op.collectionPath === 'rooms/room_1/memberHistory'
      )
    ).toHaveLength(1);
    // The creator doc and the other member are untouched.
    expect(
      ops.some((op) => op.docId === 'm_creator' || op.docId === 'm_other')
    ).toBe(false);
  });

  test('does nothing when there is no creator doc to identify, no duplicates, or the duplicate is already removed', async () => {
    const ops: RoomSettingsBatchOp[] = [];
    const deps = {
      allocateDocId: () => 'proof_x',
      commitBatchOps: async (captured: RoomSettingsBatchOp[]) => {
        ops.push(...captured);
      },
    };
    const duplicateOnly = makeMember({
      id: 'm_dup',
      name: 'علي',
      isCreator: false,
      userId: CREATOR_UID,
    });
    expect(
      await healCreatorDuplicateMembers(
        'room_1',
        '99',
        'CREATORTOKEN1234567890',
        CREATOR_UID,
        [duplicateOnly],
        deps
      )
    ).toEqual({ removedCount: 0 });

    const creator = makeMember({
      id: 'm_creator',
      name: 'علي',
      isCreator: true,
      userId: CREATOR_UID,
    });
    expect(
      await healCreatorDuplicateMembers(
        'room_1',
        '99',
        'CREATORTOKEN1234567890',
        CREATOR_UID,
        [creator],
        deps
      )
    ).toEqual({ removedCount: 0 });

    const alreadyRemoved = makeMember({
      id: 'm_dup2',
      name: 'علي',
      isCreator: false,
      userId: CREATOR_UID,
      status: 'removed',
    });
    expect(
      await healCreatorDuplicateMembers(
        'room_1',
        '99',
        'CREATORTOKEN1234567890',
        CREATOR_UID,
        [creator, alreadyRemoved],
        deps
      )
    ).toEqual({ removedCount: 0 });
    expect(ops).toHaveLength(0);
  });
});
