// SECFIX-1 FIX-3 — unified room-gate message (F3).
// RED-first: a missing room and a wrong code surface the byte-identical
// UI string «الرمز غير صحيح» — the gate no longer tells a prober whether
// the room exists. The distinction stays in logs only, never in UI.
// Scope is the JOIN GATE only: room search by name stays public exactly
// as-is (Ali, 2026-12-10 00:02 — Q5 decided).
import { readFileSync } from 'node:fs';
import {
  verifyRoomCodeAndFetchMembers,
  type RoomMemberRecord,
} from '../src/services/rooms';

function makeMember(
  overrides: Partial<RoomMemberRecord> & { id: string; name: string }
): RoomMemberRecord {
  return {
    rank: 'عضو',
    status: 'approved',
    roomCode: 'ABCDEFGH',
    preAllowed: true,
    isCreator: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

async function errorMessage(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return '<no error>';
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

describe('SECFIX-1 FIX-3 — missing room and wrong code show one message', () => {
  test('verify: missing room rejects with «الرمز غير صحيح», not «الغرفة غير موجودة.»', async () => {
    const msg = await errorMessage(
      verifyRoomCodeAndFetchMembers('room-missing', 'ABCDEFGH', {
        readRoomDoc: async () => null,
        queryMembersByCode: async () => [],
      })
    );
    expect(msg).toBe('الرمز غير صحيح');
  });

  test('verify: wrong code rejects with the byte-identical string', async () => {
    const missing = await errorMessage(
      verifyRoomCodeAndFetchMembers('room-missing', 'ABCDEFGH', {
        readRoomDoc: async () => null,
        queryMembersByCode: async () => [],
      })
    );
    const wrong = await errorMessage(
      verifyRoomCodeAndFetchMembers('room-1', 'WRONGCOD', {
        readRoomDoc: async () => ({ code: 'ABCDEFGH' }),
        queryMembersByCode: async () => [],
        verifyMessagesByCode: async () => {
          throw new Error('الرمز غير صحيح');
        },
      })
    );
    expect(wrong).toBe('الرمز غير صحيح');
    expect(missing).toBe(wrong);
  });

  test('verifyRoomCodeAndFetchMembers never throws «الغرفة غير موجودة.»', () => {
    const source = readFileSync(
      new URL('../src/services/rooms.ts', import.meta.url),
      'utf8'
    );
    const start = source.indexOf(
      'export async function verifyRoomCodeAndFetchMembers'
    );
    const end = source.indexOf(
      'export function findPreAllowedApprovedMember',
      start
    );
    const fnSource = source.slice(start, end);
    expect(fnSource.includes('الغرفة غير موجودة')).toBe(false);
  });

  test('RoomPage maps every gate failure to «الرمز غير صحيح» (no distinct missing-room branch)', () => {
    const source = readFileSync(
      new URL('../src/pages/RoomPage.tsx', import.meta.url),
      'utf8'
    );
    expect(source.includes("setVerifyError('الغرفة غير موجودة.')")).toBe(false);
  });

  test('search is untouched: searchRooms still returns room names (Q5 decided — keep as-is)', () => {
    const source = readFileSync(
      new URL('../src/services/rooms.ts', import.meta.url),
      'utf8'
    );
    expect(source.includes('export async function searchRooms')).toBe(true);
    expect(source.includes('name: typeof data.name')).toBe(true);
  });
});
