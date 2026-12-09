// SPEC-CHATAPI-1.0.0 §9 F3 — mentions wired into send/edit, and the
// lastReadAt watermark (throttled, never throws).
import {
  editOwnMessage,
  markRoomAsRead,
  sendRoomMessage,
  type RoomMessageRecord,
} from '../src/services/rooms';

const ROOM_ID = 'room_99';
const MEMBER_UID = 'uid_member';
const OTHER_UID = 'uid_other';

function makeMessage(overrides: Partial<RoomMessageRecord> & { id: string }): RoomMessageRecord {
  return {
    senderName: 'خالد',
    senderRank: 'عضو',
    memberId: 'mem_member2',
    senderUid: MEMBER_UID,
    text: 'مرحبا',
    ts: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('sendRoomMessage with mentions', () => {
  test('explicit mentions are stored; self-mention is rejected', async () => {
    const written: Array<Record<string, unknown>> = [];
    await sendRoomMessage(
      ROOM_ID,
      'LIVE99',
      {
        senderName: 'خالد',
        senderRank: 'عضو',
        memberId: 'mem_member2',
        text: 'مرحباً @khalid',
        mentions: [OTHER_UID],
      },
      {
        getSenderUid: () => MEMBER_UID,
        writeMessageDoc: async (_roomId, payload) => {
          written.push(payload);
          return 'msg_new';
        },
      }
    );
    expect(written[0]?.mentions).toEqual([OTHER_UID]);
    await expect(
      sendRoomMessage(
        ROOM_ID,
        'LIVE99',
        {
          senderName: 'خالد',
          senderRank: 'عضو',
          memberId: 'mem_member2',
          text: 'أنا @me',
          mentions: [MEMBER_UID],
        },
        {
          getSenderUid: () => MEMBER_UID,
          writeMessageDoc: async () => 'msg_x',
        }
      )
    ).rejects.toThrow('قائمة الذكر غير صالحة.');
  });

  test('candidates resolve @username (username first, display fallback, max 10)', async () => {
    const written: Array<Record<string, unknown>> = [];
    await sendRoomMessage(
      ROOM_ID,
      'LIVE99',
      {
        senderName: 'خالد',
        senderRank: 'عضو',
        memberId: 'mem_member2',
        text: 'مرحباً @other و @خالد',
        mentionCandidates: [
          { uid: OTHER_UID, username: 'other', displayName: 'الآخر', status: 'approved' },
          { uid: MEMBER_UID, username: 'khalid', displayName: 'خالد', status: 'approved' },
        ],
      },
      {
        getSenderUid: () => MEMBER_UID,
        writeMessageDoc: async (_roomId, payload) => {
          written.push(payload);
          return 'msg_new';
        },
      }
    );
    // @other resolves; @خالد is the sender himself — never mentioned.
    expect(written[0]?.mentions).toEqual([OTHER_UID]);
  });

  test('no candidates and no mentions means no mentions field at all', async () => {
    const written: Array<Record<string, unknown>> = [];
    await sendRoomMessage(
      ROOM_ID,
      'LIVE99',
      { senderName: 'خالد', senderRank: 'عضو', memberId: 'mem_member2', text: 'عادي' },
      {
        getSenderUid: () => MEMBER_UID,
        writeMessageDoc: async (_roomId, payload) => {
          written.push(payload);
          return 'msg_new';
        },
      }
    );
    expect('mentions' in (written[0] ?? {})).toBe(false);
  });
});

describe('editOwnMessage recomputes mentions', () => {
  function readMessageDep(store: Map<string, RoomMessageRecord>) {
    return async (_roomId: string, messageId: string) =>
      store.get(`${ROOM_ID}/${messageId}`) ?? null;
  }

  test('edit with candidates writes the recomputed mentions; removing @ clears them', async () => {
    const store = new Map<string, RoomMessageRecord>([
      [
        `${ROOM_ID}/msg_1`,
        makeMessage({ id: 'msg_1', text: 'مرحباً @other', mentions: [OTHER_UID] }),
      ],
    ]);
    const patches: Array<Record<string, unknown>> = [];
    const candidates = [
      { uid: OTHER_UID, username: 'other', displayName: 'الآخر', status: 'approved' },
    ];
    await editOwnMessage(ROOM_ID, 'LIVE99', 'msg_1', { text: 'نص بلا ذكر' }, {
      getUid: () => MEMBER_UID,
      readMessage: readMessageDep(store),
      mentionCandidates: candidates,
      updateMessage: async (_r, _m, patch) => {
        patches.push(patch);
      },
    });
    expect(patches[0]).toEqual({ text: 'نص بلا ذكر', edited: true, mentions: [] });
  });

  test('edit without candidates keeps the exact old patch shape', async () => {
    const store = new Map<string, RoomMessageRecord>([
      [`${ROOM_ID}/msg_1`, makeMessage({ id: 'msg_1', text: 'قديم' })],
    ]);
    const patches: Array<Record<string, unknown>> = [];
    await editOwnMessage(ROOM_ID, 'LIVE99', 'msg_1', { text: 'جديد' }, {
      getUid: () => MEMBER_UID,
      readMessage: readMessageDep(store),
      updateMessage: async (_r, _m, patch) => {
        patches.push(patch);
      },
    });
    expect(patches[0]).toEqual({ text: 'جديد', edited: true });
  });
});

describe('markRoomAsRead', () => {
  test('writes once, throttles the second write within 30s, never throws', async () => {
    const writes: Array<{ roomId: string; uid: string }> = [];
    const deps = {
      writeRead: async (roomId: string, uid: string) => {
        writes.push({ roomId, uid });
      },
      nowMs: 1000,
    };
    expect(await markRoomAsRead(ROOM_ID, MEMBER_UID, deps)).toBe(true);
    expect(await markRoomAsRead(ROOM_ID, MEMBER_UID, { ...deps, nowMs: 20000 })).toBe(false);
    expect(await markRoomAsRead(ROOM_ID, MEMBER_UID, { ...deps, nowMs: 31000 })).toBe(true);
    expect(writes).toHaveLength(2);
    const failing = await markRoomAsRead('room_other', MEMBER_UID, {
      writeRead: async () => {
        throw new Error('offline');
      },
      nowMs: 50000,
    });
    expect(failing).toBe(false);
  });
});
