// SECFIX-1 FIX-1 — room-code minimum length 1 → 8 (F1 narrowed).
// RED-first: a 7-char custom code is rejected at create/edit; an 8-char
// code passes validation; rooms created earlier with a shorter code are
// grandfathered — the read path (verify) still accepts them.
import {
  ROOM_CONSTRAINTS,
  createRoom,
  verifyRoomCodeAndFetchMembers,
  type RoomMemberRecord,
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

describe('SECFIX-1 FIX-1 — custom room codes must be at least 8 chars', () => {
  test('ROOM_CONSTRAINTS.codeMinLength is 8', () => {
    expect(ROOM_CONSTRAINTS.codeMinLength).toBe(8);
  });

  test('createRoom rejects a 7-char code with the length message', async () => {
    await expect(
      createRoom({ name: 'غرفة اختبار', code: 'ABC1234' })
    ).rejects.toThrow('يجب أن يكون رمز الدخول بين 8 و64 حرفاً.');
  });

  test('createRoom rejects a 1-char code with the length message', async () => {
    await expect(
      createRoom({ name: 'غرفة اختبار', code: 'A' })
    ).rejects.toThrow('يجب أن يكون رمز الدخول بين 8 و64 حرفاً.');
  });

  test('createRoom with an 8-char code passes the length check (fails later, at auth — never on length)', async () => {
    try {
      await createRoom({ name: 'غرفة اختبار', code: 'ABCDEFGH' });
    } catch (err) {
      expect(err instanceof Error ? err.message : '').not.toContain(
        'يجب أن يكون رمز الدخول بين'
      );
      return;
    }
    // If it ever succeeds in this env, the length check passed too.
  });

  test('grandfathered: a room stored with a 2-char code still verifies', async () => {
    const members = await verifyRoomCodeAndFetchMembers('room-99', '99', {
      readRoomDoc: async () => ({ code: '99' }),
      queryMembersByCode: async () => [
        makeMember({ id: 'm1', name: 'علي', isCreator: true, roomCode: '99' }),
      ],
    });
    expect(members.map((m) => m.id)).toEqual(['m1']);
  });
});
