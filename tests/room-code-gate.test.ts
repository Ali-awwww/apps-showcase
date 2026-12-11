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
    status: 'approved',
    roomCode: '99',
    isCreator: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}


// ---- API stub (SPEC-D1 S10: the Firestore SDK is gone; settings and
// repair go through the API, the code sync itself is one atomic D1
// batch server-side) ---------------------------------------------------
type ApiCall = { url: string; init: { method?: string; body?: string } };
function makeApiFetch(
  handler: (call: ApiCall) => { status: number; payload: Record<string, unknown> }
): { fetchImpl: typeof fetch; calls: ApiCall[] } {
  const calls: ApiCall[] = [];
  const fetchImpl = (async (url: unknown, init?: { method?: string; body?: string }) => {
    const call: ApiCall = { url: String(url), init: { method: init?.method, body: init?.body } };
    calls.push(call);
    const { status, payload } = handler(call);
    return new Response(JSON.stringify(payload), { status });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}
const TOK = async () => 'tok';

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
    // SPEC-D1 S10: the live code is re-read through POST verify-code
    // now (the server does not take an oldCode). A stale oldCode is
    // refused before any PATCH is sent, so nothing changes anywhere.
    const { fetchImpl, calls } = makeApiFetch((call) => {
      if (call.url.endsWith('/verify-code')) {
        return { status: 400, payload: { ok: false, error: 'الرمز غير صحيح' } };
      }
      return { status: 200, payload: { ok: true, room: {} } };
    });
    await expect(
      updateRoomSettings(
        {
          roomId: 'room-99',
          oldCode: 'STALE111',
          creatorToken: 'TOKEN_1234567890123456',
          name: 'غرفة الاختبار',
          code: 'NEW77777',
        },
        { fetchImpl, getIdToken: TOK }
      )
    ).rejects.toThrow('تم إيقاف الحفظ لتجنب انقسام الغرفة');
    // Only the verify call went out — no settings PATCH.
    expect(calls.map((c) => c.url)).toEqual(['/api/rooms/room-99/verify-code']);
  });

  test('updateRoomSettings applies atomically: a failed PATCH changes nothing (the server batch is the rollback)', async () => {
    // SPEC-D1 S10: the member/message code sync moved server-side
    // into one D1 batch (contract-tested in d1-new-endpoints: the
    // settings fan-out). The client sends exactly one PATCH; when it
    // fails, nothing was applied anywhere — there is no client-side
    // rollback pass any more.
    const { fetchImpl, calls } = makeApiFetch((call) => {
      if (call.url.endsWith('/verify-code')) {
        return { status: 200, payload: { ok: true, valid: true } };
      }
      return { status: 500, payload: { ok: false, error: 'تعذر حفظ الإعدادات حالياً.' } };
    });
    await expect(
      updateRoomSettings(
        {
          roomId: 'room-99',
          oldCode: 'OLD11111',
          creatorToken: 'TOKEN_1234567890123456',
          name: 'غرفة ٩٩',
          code: 'NEW99999',
        },
        { fetchImpl, getIdToken: TOK }
      )
    ).rejects.toThrow('تعذر حفظ الإعدادات حالياً.');
    expect(calls.map((c) => c.url)).toEqual([
      '/api/rooms/room-99/verify-code',
      '/api/rooms/room-99/settings',
    ]);
    const patch = JSON.parse(calls[1]?.init.body ?? '{}') as Record<string, unknown>;
    expect(patch.code).toBe('NEW99999');
  });

  test('repairRoomCodeSync finds the live code among the candidates and reports the member count', async () => {
    // SPEC-D1 S10: the client cannot discover the live code on its
    // own any more (verify-code only validates a candidate), so the
    // page supplies its candidates; the member/message re-sync itself
    // is server-owned (the settings fan-out). The repair confirms
    // which candidate is live and reports how many members it covers.
    const { fetchImpl, calls } = makeApiFetch((call) => {
      if (call.url.endsWith('/verify-code')) {
        const body = JSON.parse(call.init.body ?? '{}') as { code?: string };
        return body.code === '99'
          ? { status: 200, payload: { ok: true, valid: true } }
          : { status: 400, payload: { ok: false, error: 'الرمز غير صحيح' } };
      }
      if (call.url.endsWith('/members')) {
        return {
          status: 200,
          payload: {
            ok: true,
            members: [
              { id: 'creator-1', name: 'أبو معاذ', status: 'approved', isCreator: true, createdAt: null, updatedAt: null },
              { id: 'member-2', name: 'خالد', status: 'approved', isCreator: false, createdAt: null, updatedAt: null },
              { id: 'member-3', name: 'سعد', status: 'approved', isCreator: false, createdAt: null, updatedAt: null },
            ],
          },
        };
      }
      return { status: 404, payload: { ok: false, error: 'غير موجود.' } };
    });
    const result = await repairRoomCodeSync(
      {
        roomId: 'room-99',
        creatorToken: 'TOKEN_1234567890123456',
        fallbackCode: 'OLD11111',
        extraCandidateCodes: ['99'],
      },
      { fetchImpl, getIdToken: TOK }
    );
    expect(result.code).toBe('99');
    expect(result.updatedMembersCount).toBe(0);
    expect(result.updatedRecordsCount).toBe(0);
    expect(result.totalMembersCount).toBe(3);
    expect(calls.map((c) => c.url)).toContain('/api/rooms/room-99/verify-code');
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

