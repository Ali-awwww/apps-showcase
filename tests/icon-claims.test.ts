// SPEC-CHATAPI-1.0.0 §9 F5 / §10 — icon reservation: used/free
// computation from the loaded member list, join pick, the join gate,
// and the three-step change flow with rollback.
import {
  changeOwnRoomIcon,
  chooseIconForJoin,
  ensureIconClaim,
  freeIconsForMember,
  isIconAvailable,
  releaseIconClaim,
  usedIconsFromMembers,
  type IconClaim,
  type RoomMemberIconLike,
} from '../src/services/iconClaims';
import { PRESET_AVATAR_ICONS } from '../src/lib/avatars';
import type {
  RoomMemberRecord,
  RoomSettingsBatchOp,
} from '../src/services/rooms';

const MEMBERS: RoomMemberIconLike[] = [
  { id: 'mem1', userId: 'uid1', avatarType: 'icon', avatarIcon: 'shield', status: 'approved' },
  { id: 'mem2', userId: 'uid2', avatarType: 'icon', avatarIcon: 'crown', status: 'approved' },
  { id: 'mem3', userId: 'uid3', avatarType: 'image', avatarIcon: 'flame', status: 'approved' },
  { id: 'mem4', userId: 'uid4', avatarType: 'icon', avatarIcon: 'rocket', status: 'removed' },
];

describe('usedIconsFromMembers / isIconAvailable', () => {
  test('approved icon members hold their icons; images and removed members do not', () => {
    const used = usedIconsFromMembers(MEMBERS);
    expect([...used.keys()].sort()).toEqual(['crown', 'shield']);
    expect(used.get('shield')).toBe('mem1');
    expect(isIconAvailable('shield', MEMBERS)).toBe(false);
    expect(isIconAvailable('shield', MEMBERS, 'mem1')).toBe(true);
    expect(isIconAvailable('flame', MEMBERS)).toBe(true);
    expect(isIconAvailable('rocket', MEMBERS)).toBe(true);
  });

  test('the preset set has 20 icons (Q6)', () => {
    expect(PRESET_AVATAR_ICONS.length).toBe(20);
    expect(new Set(PRESET_AVATAR_ICONS.map((i) => i.id)).size).toBe(20);
  });

  test('freeIconsForMember lists the free icons in preset order', () => {
    const free = freeIconsForMember(MEMBERS, 'mem1');
    expect(free).toContain('shield');
    expect(free).not.toContain('crown');
    expect(free.length).toBe(19);
  });
});

describe('chooseIconForJoin', () => {
  test('profile icon when free, else first free icon', () => {
    expect(chooseIconForJoin(MEMBERS, 'sparkles')).toBe('sparkles');
    expect(chooseIconForJoin(MEMBERS, 'shield')).toBe('sparkles');
    expect(chooseIconForJoin(MEMBERS, undefined)).toBe('sparkles');
  });

  test('null when the whole set is exhausted', () => {
    const full: RoomMemberIconLike[] = PRESET_AVATAR_ICONS.map((icon, i) => ({
      id: `m${i}`,
      userId: `u${i}`,
      avatarType: 'icon',
      avatarIcon: icon.id,
      status: 'approved' as const,
    }));
    expect(chooseIconForJoin(full, 'shield')).toBe(null);
  });
});

describe('changeOwnRoomIcon (three-step flow)', () => {
  function makeDeps() {
    const claims = new Map<string, string>();
    const memberIcons = new Map<string, string>([['mem1', 'shield']]);
    const calls: string[] = [];
    return {
      claims,
      memberIcons,
      calls,
      deps: {
        getUid: () => 'uid1',
        createClaim: async (_roomId: string, claim: IconClaim) => {
          if (claims.has(claim.iconId)) throw new Error('taken');
          claims.set(claim.iconId, claim.memberId);
          calls.push(`create:${claim.iconId}`);
        },
        updateMemberIcon: async (_roomId: string, memberId: string, iconId: string) => {
          memberIcons.set(memberId, iconId);
          calls.push(`update:${iconId}`);
        },
        deleteClaim: async (_roomId: string, iconId: string) => {
          claims.delete(iconId);
          calls.push(`delete:${iconId}`);
        },
        readMemberIcon: async (_roomId: string, memberId: string) => ({
          avatarType: 'icon',
          avatarIcon: memberIcons.get(memberId),
        }),
      },
    };
  }

  test('claims the new icon, updates the member, releases the old claim', async () => {
    const { claims, memberIcons, calls, deps } = makeDeps();
    const res = await changeOwnRoomIcon('room1', 'mem1', 'sparkles', deps);
    expect(res.previousIconId).toBe('shield');
    expect(claims.get('sparkles')).toBe('mem1');
    expect(claims.has('shield')).toBe(false);
    expect(memberIcons.get('mem1')).toBe('sparkles');
    expect(calls).toEqual(['create:sparkles', 'update:sparkles', 'delete:shield']);
  });

  test('a taken icon throws and writes nothing', async () => {
    const { claims, memberIcons, calls, deps } = makeDeps();
    claims.set('crown', 'mem2');
    await expect(changeOwnRoomIcon('room1', 'mem1', 'crown', deps)).rejects.toThrow(
      'مستخدمة'
    );
    expect(memberIcons.get('mem1')).toBe('shield');
    expect(calls).toEqual([]);
  });

  test('a failed member update rolls the new claim back', async () => {
    const { claims, memberIcons, deps } = makeDeps();
    const failing = {
      ...deps,
      updateMemberIcon: async () => {
        throw new Error('permission denied');
      },
    };
    await expect(
      changeOwnRoomIcon('room1', 'mem1', 'sparkles', failing)
    ).rejects.toThrow('permission denied');
    expect(claims.has('sparkles')).toBe(false);
    expect(memberIcons.get('mem1')).toBe('shield');
  });

  test('choosing the current icon is a no-op', async () => {
    const { calls, deps } = makeDeps();
    await changeOwnRoomIcon('room1', 'mem1', 'shield', deps);
    expect(calls).toEqual([]);
  });

  // REV-B1 regression: the PRODUCTION path passes the member's current
  // icon from the caller (RoomPage already has the loaded member doc) —
  // no readMemberIcon dep injected. The old claim must still be released.
  test('production path: currentIconId from the caller releases the old claim (REV-B1)', async () => {
    const { claims, memberIcons, calls, deps } = makeDeps();
    const { readMemberIcon: _unused, ...productionDeps } = deps;
    const res = await changeOwnRoomIcon('room1', 'mem1', 'sparkles', {
      ...productionDeps,
      currentIconId: 'shield',
    });
    expect(res.previousIconId).toBe('shield');
    expect(claims.get('sparkles')).toBe('mem1');
    expect(claims.has('shield')).toBe(false);
    expect(memberIcons.get('mem1')).toBe('sparkles');
    expect(calls).toEqual(['create:sparkles', 'update:sparkles', 'delete:shield']);
  });

  test('no current icon known: nothing is released', async () => {
    const { claims, memberIcons, calls, deps } = makeDeps();
    const { readMemberIcon: _unused, ...productionDeps } = deps;
    const res = await changeOwnRoomIcon('room1', 'mem1', 'sparkles', productionDeps);
    expect(res.previousIconId).toBe(null);
    expect(claims.get('sparkles')).toBe('mem1');
    expect(memberIcons.get('mem1')).toBe('sparkles');
    expect(calls).toEqual(['create:sparkles', 'update:sparkles']);
  });

  test('an unknown icon id is rejected', async () => {
    const { deps } = makeDeps();
    await expect(
      changeOwnRoomIcon('room1', 'mem1', 'not-an-icon', deps)
    ).rejects.toThrow('غير صالحة');
  });
});

describe('approveJoinRequest claims the new member icon (best effort)', () => {
  test('calls ensureIconClaim with the request avatar; a failing claim never fails approval', async () => {
    const { approveJoinRequest } = await import('../src/services/rooms');
    const claims: Array<{ roomId: string; memberId: string; uid: string; iconId: string }> = [];
    let seq = 0;
    const base = {
      listMembers: async () => [],
      allocateDocId: () => `doc_${++seq}`,
      commitBatchOps: async () => {},
    };
    const res = await approveJoinRequest(
      'room_99',
      'LIVE99',
      'CREATOR_TOKEN_1234567890ABCD',
      {
        id: 'req_1',
        name: 'خالد',
        requestedRank: 'عضو',
        uid: 'uid_khalid',
        avatarType: 'icon',
        avatarIcon: 'sparkles',
        createdAt: new Date(1000),
      },
      'عضو',
      {
        ...base,
        ensureIconClaim: async (roomId: string, memberId: string, uid: string, iconId: string) => {
          claims.push({ roomId, memberId, uid, iconId });
          return true;
        },
      }
    );
    expect(claims).toHaveLength(1);
    expect(claims[0]?.iconId).toBe('sparkles');
    expect(claims[0]?.memberId).toBe(res.memberId);
    expect(claims[0]?.uid).toBe('uid_khalid');
    // A throwing claim still approves.
    const res2 = await approveJoinRequest(
      'room_99',
      'LIVE99',
      'CREATOR_TOKEN_1234567890ABCD',
      {
        id: 'req_2',
        name: 'سارة',
        requestedRank: 'عضو',
        uid: 'uid_sara',
        avatarType: 'icon',
        avatarIcon: 'crown',
        createdAt: new Date(2000),
      },
      'عضو',
      {
        ...base,
        ensureIconClaim: async () => {
          throw new Error('taken');
        },
      }
    );
    expect(res2.memberId).not.toBe('');
  });
});

describe('approveJoinRequest never creates a duplicate icon (REV-B3)', () => {
  function member(
    id: string,
    icon: string,
    uid: string,
    status: 'approved' | 'removed' = 'approved'
  ): RoomMemberRecord {
    return {
      id,
      name: `عضو ${id}`,
      rank: 'عضو',
      status,
      roomCode: 'LIVE99',
      preAllowed: false,
      isCreator: false,
      userId: uid,
      avatarType: 'icon',
      avatarIcon: icon as RoomMemberRecord['avatarIcon'],
      createdAt: null,
      updatedAt: null,
    };
  }

  async function approve(
    members: RoomMemberRecord[],
    requestIcon: string,
    requestUid = 'uid_new'
  ) {
    const { approveJoinRequest } = await import('../src/services/rooms');
    let seq = 0;
    const ops: RoomSettingsBatchOp[] = [];
    const claims: Array<{ memberId: string; uid: string; iconId: string }> = [];
    const res = await approveJoinRequest(
      'room_99',
      'LIVE99',
      'CREATOR_TOKEN_1234567890ABCD',
      {
        id: 'req_1',
        name: 'جديد',
        requestedRank: 'عضو',
        uid: requestUid,
        avatarType: 'icon',
        avatarIcon: requestIcon as 'shield',
        createdAt: new Date(1000),
      },
      'عضو',
      {
        listMembers: async () => members,
        allocateDocId: () => `doc_${++seq}`,
        commitBatchOps: async (o) => {
          ops.push(...o);
        },
        ensureIconClaim: async (_roomId, memberId, uid, iconId) => {
          claims.push({ memberId, uid, iconId });
          return true;
        },
      }
    );
    const memberOp = ops.find(
      (op) => op.collectionPath === 'rooms/room_99/members'
    );
    return { res, ops, claims, memberOp };
  }

  test('a taken profile icon is replaced by the first free icon in the member doc and the claim', async () => {
    const { res, claims, memberOp } = await approve(
      [member('mem1', 'shield', 'uid1'), member('mem2', 'crown', 'uid2')],
      'shield'
    );
    expect((memberOp?.data as any)?.avatarIcon).toBe('sparkles');
    expect(claims).toHaveLength(1);
    expect(claims[0]?.iconId).toBe('sparkles');
    expect(claims[0]?.memberId).toBe(res.memberId);
    expect(claims[0]?.uid).toBe('uid_new');
  });

  test('a free profile icon is kept as-is', async () => {
    const { claims, memberOp } = await approve(
      [member('mem1', 'shield', 'uid1')],
      'rocket'
    );
    expect((memberOp?.data as any)?.avatarIcon).toBe('rocket');
    expect(claims[0]?.iconId).toBe('rocket');
  });

  test('an exhausted set keeps the requested icon (member is prompted in-room)', async () => {
    const full = PRESET_AVATAR_ICONS.map((icon, i) =>
      member(`m${i}`, icon.id, `u${i}`)
    );
    const { claims, memberOp } = await approve(full, 'shield');
    expect((memberOp?.data as any)?.avatarIcon).toBe('shield');
    expect(claims[0]?.iconId).toBe('shield');
  });

  test('a re-approved member keeps their own icon when it matches the request', async () => {
    const { memberOp } = await approve(
      [
        member('mem_mine', 'shield', 'uid_new'),
        member('mem2', 'crown', 'uid2'),
      ],
      'shield',
      'uid_new'
    );
    expect(memberOp?.docId).toBe('mem_mine');
    expect((memberOp?.data as any)?.avatarIcon).toBe('shield');
  });

  test('a re-approved member whose requested icon is taken gets a free one', async () => {
    const { memberOp } = await approve(
      [
        member('mem_mine', 'rocket', 'uid_new'),
        member('mem2', 'shield', 'uid2'),
      ],
      'shield',
      'uid_new'
    );
    expect(memberOp?.docId).toBe('mem_mine');
    expect((memberOp?.data as any)?.avatarIcon).toBe('sparkles');
  });
});

describe('ensureIconClaim / releaseIconClaim (best effort)', () => {
  test('ensure returns false when taken and never throws', async () => {
    const taken = async () => {
      throw new Error('taken');
    };
    expect(
      await ensureIconClaim('room1', 'mem1', 'uid1', 'crown', {
        createClaim: taken,
      })
    ).toBe(false);
    expect(await ensureIconClaim('room1', 'mem1', 'uid1', 'nope', {})).toBe(false);
  });

  test('release swallows delete failures', async () => {
    await releaseIconClaim('room1', 'shield', {
      deleteClaim: async () => {
        throw new Error('gone');
      },
    });
  });
});
