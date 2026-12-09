// SPEC-ROOMUX §3 (R3) — delete / edit / reply at the service level.
// TDD RED: written against the intended API before the implementation exists.
// The service owns the friendly client-side checks (ownership, text rules,
// reply-target existence in the SAME room); the Firestore rules are the
// server-side backstop (probed in tests/message-rules.test.ts).
import {
  deleteMessage,
  editOwnMessage,
  sendRoomMessage,
  type RoomMessageRecord,
} from '../src/services/rooms';

const ROOM_ID = 'room_99';
const OTHER_ROOM_ID = 'room_other';
const CREATOR_UID = 'uid_creator';
const MEMBER_UID = 'uid_member';
const OTHER_UID = 'uid_other';

function makeMessage(
  overrides: Partial<RoomMessageRecord> & { id: string }
): RoomMessageRecord {
  return {
    senderName: 'خالد',
    senderRank: 'عضو',
    memberId: 'mem_member2',
    senderUid: MEMBER_UID,
    text: 'مرحبا بالجميع',
    ts: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

interface MessageStore {
  messages: Map<string, RoomMessageRecord>;
}

function makeStore(initial: RoomMessageRecord[] = []): MessageStore {
  const messages = new Map<string, RoomMessageRecord>();
  for (const m of initial) {
    messages.set(`${ROOM_ID}/${m.id}`, m);
  }
  return { messages };
}

function readMessageDep(store: MessageStore) {
  return async (
    roomId: string,
    messageId: string
  ): Promise<RoomMessageRecord | null> => {
    return store.messages.get(`${roomId}/${messageId}`) ?? null;
  };
}

describe('editOwnMessage (SPEC-ROOMUX R3.1)', () => {
  test('edit own message ok: sets edited: true, text changed, nothing else', async () => {
    const store = makeStore([
      makeMessage({ id: 'msg_1', text: 'النص القديم' }),
    ]);
    const writtenPatches: Array<{
      roomId: string;
      messageId: string;
      patch: Record<string, unknown>;
    }> = [];
    await editOwnMessage(ROOM_ID, 'LIVE99', 'msg_1', { text: 'النص الجديد' }, {
      getUid: () => MEMBER_UID,
      readMessage: readMessageDep(store),
      updateMessage: async (roomId, messageId, patch) => {
        writtenPatches.push({ roomId, messageId, patch });
        const prev = store.messages.get(`${roomId}/${messageId}`);
        if (prev) store.messages.set(`${roomId}/${messageId}`, { ...prev, ...patch });
      },
    });

    expect(writtenPatches).toHaveLength(1);
    expect(writtenPatches[0].patch).toEqual({ text: 'النص الجديد', edited: true });
    const after = store.messages.get(`${ROOM_ID}/msg_1`)!;
    expect(after.text).toBe('النص الجديد');
    expect(after.edited).toBe(true);
    // Nothing else changed: ownership and identity fields untouched.
    expect(after.senderUid).toBe(MEMBER_UID);
    expect(after.memberId).toBe('mem_member2');
    expect(after.senderName).toBe('خالد');
    expect(after.ts).toEqual(new Date('2026-01-01T00:00:00Z'));
  });

  test("edit another's message throws", async () => {
    const store = makeStore([makeMessage({ id: 'msg_1' })]);
    // FIX ROUND (QA §4 M3): the old test used a THROWING updateMessage,
    // so it passed even with the owner check deleted — a write failure
    // looked like an ownership rejection. The write mock below is
    // non-throwing and records every patch, so the test only passes if
    // the service itself rejects with the ownership error BEFORE
    // writing anything.
    const writtenPatches: Array<Record<string, unknown>> = [];
    await expect(
      editOwnMessage(ROOM_ID, 'LIVE99', 'msg_1', { text: 'تعديل' }, {
        getUid: () => OTHER_UID,
        readMessage: readMessageDep(store),
        updateMessage: async (_roomId, _messageId, patch) => {
          writtenPatches.push(patch);
        },
      })
    ).rejects.toThrow('لا يمكنك تعديل هذه الرسالة.');
    expect(writtenPatches).toHaveLength(0);
    expect(store.messages.get(`${ROOM_ID}/msg_1`)!.text).toBe('مرحبا بالجميع');
  });

  test('edit with empty text throws; edit with over-long text throws', async () => {
    const store = makeStore([makeMessage({ id: 'msg_1' })]);
    const deps = {
      getUid: () => MEMBER_UID,
      readMessage: readMessageDep(store),
      updateMessage: async () => {
        throw new Error('must not be called');
      },
    };
    await expect(
      editOwnMessage(ROOM_ID, 'LIVE99', 'msg_1', { text: '   ' }, deps)
    ).rejects.toThrow();
    await expect(
      editOwnMessage(ROOM_ID, 'LIVE99', 'msg_1', { text: 'x'.repeat(2001) }, deps)
    ).rejects.toThrow();
  });

  test('edit of a missing message throws', async () => {
    const store = makeStore([]);
    await expect(
      editOwnMessage(ROOM_ID, 'LIVE99', 'msg_gone', { text: 'تعديل' }, {
        getUid: () => MEMBER_UID,
        readMessage: readMessageDep(store),
        updateMessage: async () => {
          throw new Error('must not be called');
        },
      })
    ).rejects.toThrow();
  });

  test('edit never writes senderUid / ts / memberId (patch keys are text + edited only)', async () => {
    const store = makeStore([makeMessage({ id: 'msg_1' })]);
    const writtenPatches: Array<Record<string, unknown>> = [];
    await editOwnMessage(ROOM_ID, 'LIVE99', 'msg_1', { text: 'جديد' }, {
      getUid: () => MEMBER_UID,
      readMessage: readMessageDep(store),
      updateMessage: async (_roomId, _messageId, patch) => {
        writtenPatches.push(patch);
      },
    });
    expect(writtenPatches).toHaveLength(1);
    expect(Object.keys(writtenPatches[0]).sort()).toEqual(['edited', 'text']);
  });
});

describe('deleteMessage (SPEC-ROOMUX R3.1)', () => {
  function deleteDeps(store: MessageStore, callerUid: string) {
    return {
      getUid: () => callerUid,
      readMessage: readMessageDep(store),
      readRoom: async (_roomId: string) => ({ creatorUid: CREATOR_UID }),
      deleteMessageDoc: async (roomId: string, messageId: string) => {
        store.messages.delete(`${roomId}/${messageId}`);
      },
    };
  }

  test('delete own message ok', async () => {
    const store = makeStore([makeMessage({ id: 'msg_1' })]);
    await deleteMessage(ROOM_ID, 'LIVE99', 'msg_1', deleteDeps(store, MEMBER_UID));
    expect(store.messages.has(`${ROOM_ID}/msg_1`)).toBe(false);
  });

  test('delete by the room creator ok (any message in his room)', async () => {
    const store = makeStore([makeMessage({ id: 'msg_1' })]);
    await deleteMessage(ROOM_ID, 'LIVE99', 'msg_1', deleteDeps(store, CREATOR_UID));
    expect(store.messages.has(`${ROOM_ID}/msg_1`)).toBe(false);
  });

  test("delete another's message by a non-creator throws and the message stays", async () => {
    const store = makeStore([makeMessage({ id: 'msg_1' })]);
    // FIX ROUND (QA §4 M3, same pattern as the edit test): the store
    // assertion below already catches a missing owner/creator check
    // (the message would be gone), but count the delete attempts too,
    // so the test also proves the service never reached the write.
    const deps = deleteDeps(store, OTHER_UID);
    let deleteAttempts = 0;
    const origDelete = deps.deleteMessageDoc!;
    deps.deleteMessageDoc = async (roomId, messageId) => {
      deleteAttempts++;
      await origDelete(roomId, messageId);
    };
    await expect(
      deleteMessage(ROOM_ID, 'LIVE99', 'msg_1', deps)
    ).rejects.toThrow('لا يمكنك حذف هذه الرسالة.');
    expect(deleteAttempts).toBe(0);
    expect(store.messages.has(`${ROOM_ID}/msg_1`)).toBe(true);
  });

  test('delete of a missing message throws', async () => {
    const store = makeStore([]);
    await expect(
      deleteMessage(ROOM_ID, 'LIVE99', 'msg_gone', deleteDeps(store, MEMBER_UID))
    ).rejects.toThrow();
  });
});

describe('sendRoomMessage with replyToMessageId (SPEC-ROOMUX R3.1)', () => {
  const baseInput = {
    senderName: 'خالد',
    senderRank: 'عضو',
    memberId: 'mem_member2',
  };

  test('reply send includes replyToMessageId in the payload', async () => {
    const store = makeStore([makeMessage({ id: 'msg_1' })]);
    const written: Array<Record<string, unknown>> = [];
    const result = await sendRoomMessage(
      ROOM_ID,
      'LIVE99',
      { ...baseInput, text: 'رد على رسالتك', replyToMessageId: 'msg_1' },
      {
        getSenderUid: () => MEMBER_UID,
        readMessage: readMessageDep(store),
        writeMessageDoc: async (_roomId, payload) => {
          written.push(payload);
          return 'msg_reply';
        },
      }
    );
    expect(result.messageId).toBe('msg_reply');
    expect(written).toHaveLength(1);
    expect(written[0].replyToMessageId).toBe('msg_1');
    expect(written[0].text).toBe('رد على رسالتك');
  });

  test('reply to a missing target throws and nothing is written', async () => {
    const store = makeStore([]);
    const written: Array<Record<string, unknown>> = [];
    await expect(
      sendRoomMessage(
        ROOM_ID,
        'LIVE99',
        { ...baseInput, text: 'رد', replyToMessageId: 'msg_gone' },
        {
          getSenderUid: () => MEMBER_UID,
          readMessage: readMessageDep(store),
          writeMessageDoc: async (_roomId, payload) => {
            written.push(payload);
            return 'msg_reply';
          },
        }
      )
    ).rejects.toThrow();
    expect(written).toHaveLength(0);
  });

  test('reply to a message from ANOTHER room throws (lookup is scoped to this room)', async () => {
    // The target exists — but only under the other room's path.
    const otherStore = makeStore([]);
    otherStore.messages.set(
      `${OTHER_ROOM_ID}/msg_other`,
      makeMessage({ id: 'msg_other', senderUid: OTHER_UID })
    );
    const written: Array<Record<string, unknown>> = [];
    await expect(
      sendRoomMessage(
        ROOM_ID,
        'LIVE99',
        { ...baseInput, text: 'رد', replyToMessageId: 'msg_other' },
        {
          getSenderUid: () => MEMBER_UID,
          readMessage: readMessageDep(otherStore),
          writeMessageDoc: async (_roomId, payload) => {
            written.push(payload);
            return 'msg_reply';
          },
        }
      )
    ).rejects.toThrow();
    expect(written).toHaveLength(0);
  });

  test('reply with a malformed replyToMessageId throws', async () => {
    const store = makeStore([makeMessage({ id: 'msg_1' })]);
    await expect(
      sendRoomMessage(
        ROOM_ID,
        'LIVE99',
        { ...baseInput, text: 'رد', replyToMessageId: 'msg 1!' },
        {
          getSenderUid: () => MEMBER_UID,
          readMessage: readMessageDep(store),
          writeMessageDoc: async () => 'msg_reply',
        }
      )
    ).rejects.toThrow();
  });

  test('plain send without a reply carries no replyToMessageId', async () => {
    const store = makeStore([makeMessage({ id: 'msg_1' })]);
    const written: Array<Record<string, unknown>> = [];
    await sendRoomMessage(ROOM_ID, 'LIVE99', { ...baseInput, text: 'عادية' }, {
      getSenderUid: () => MEMBER_UID,
      readMessage: readMessageDep(store),
      writeMessageDoc: async (_roomId, payload) => {
        written.push(payload);
        return 'msg_plain';
      },
    });
    expect(written).toHaveLength(1);
    expect('replyToMessageId' in written[0]).toBe(false);
  });
});
