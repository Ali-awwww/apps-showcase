// Requirement C — resume where you left off (SPEC-SCR §3).
// TDD RED: written against the intended API before the implementation exists.
import {
  clearResumeDraft,
  clearResumeState,
  readResumeState,
  resolveResumeEntry,
  resumeStorageKey,
  saveResumeState,
  type ResumeState,
  type ResumeStore,
} from '../src/services/resume';
import { clearLocalSessionId, logoutAccount } from '../src/services/auth';

function makeMemoryStore(): ResumeStore & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    get: (uid: string) => entries.get(resumeStorageKey(uid)) ?? null,
    set: (uid: string, raw: string) => {
      entries.set(resumeStorageKey(uid), raw);
    },
    remove: (uid: string) => {
      entries.delete(resumeStorageKey(uid));
    },
  };
}

function makeResume(overrides?: Partial<ResumeState>): ResumeState {
  return {
    roomId: 'room_1',
    roomName: 'غرفة الاختبار',
    scrollY: 420,
    draft: 'مسودة لم تُرسل بعد',
    updatedAt: Date.now(),
    ...overrides,
  };
}

describe('resume state storage (SPEC-SCR §3.2)', () => {
  test('resume is stored per uid under a versioned key and round-trips', () => {
    expect(resumeStorageKey('uid_1')).toBe('apps_showcase_resume_v1:uid_1');
    const store = makeMemoryStore();
    expect(readResumeState('uid_1', store)).toBeNull();
    saveResumeState('uid_1', makeResume(), store);
    const read = readResumeState('uid_1', store);
    expect(read?.roomId).toBe('room_1');
    expect(read?.roomName).toBe('غرفة الاختبار');
    expect(read?.scrollY).toBe(420);
    expect(read?.draft).toBe('مسودة لم تُرسل بعد');
    expect(readResumeState('uid_2', store)).toBeNull();
  });

  test('garbage or wrong-shaped stored values read as no resume, never throw', () => {
    const store = makeMemoryStore();
    store.set('uid_1', 'not json{{{');
    expect(readResumeState('uid_1', store)).toBeNull();
    store.set('uid_1', JSON.stringify({ roomId: 42 }));
    expect(readResumeState('uid_1', store)).toBeNull();
    store.set('uid_1', JSON.stringify({ roomId: '' }));
    expect(readResumeState('uid_1', store)).toBeNull();
    store.set('uid_1', JSON.stringify({ roomId: 'room_1' }));
    const minimal = readResumeState('uid_1', store);
    expect(minimal?.roomId).toBe('room_1');
    expect(minimal?.scrollY).toBe(0);
    expect(minimal?.draft).toBe('');
  });

  test('negative scroll positions are clamped to 0 on save', () => {
    const store = makeMemoryStore();
    saveResumeState('uid_1', makeResume({ scrollY: -50 }), store);
    expect(readResumeState('uid_1', store)?.scrollY).toBe(0);
  });

  test('clearResumeDraft keeps the room and scroll but empties the draft', () => {
    const store = makeMemoryStore();
    saveResumeState('uid_1', makeResume(), store);
    clearResumeDraft('uid_1', store);
    const read = readResumeState('uid_1', store);
    expect(read?.roomId).toBe('room_1');
    expect(read?.scrollY).toBe(420);
    expect(read?.draft).toBe('');
  });

  test('clearResumeState removes the whole entry', () => {
    const store = makeMemoryStore();
    saveResumeState('uid_1', makeResume(), store);
    clearResumeState('uid_1', store);
    expect(readResumeState('uid_1', store)).toBeNull();
  });
});

describe('resolveResumeEntry validation (SPEC-SCR §3.2)', () => {
  test('entry is shown only while the user is still a member or creator of that room', () => {
    const resume = makeResume();
    expect(
      resolveResumeEntry(resume, [
        { roomId: 'room_1', role: 'member' },
      ])?.roomId
    ).toBe('room_1');
    expect(
      resolveResumeEntry(resume, [
        { roomId: 'room_1', role: 'creator' },
      ])?.roomId
    ).toBe('room_1');
    // Pending / rejected / removed: no entry, silently.
    expect(
      resolveResumeEntry(resume, [{ roomId: 'room_1', role: 'pending' }])
    ).toBeNull();
    expect(
      resolveResumeEntry(resume, [{ roomId: 'room_1', role: 'rejected' }])
    ).toBeNull();
    expect(
      resolveResumeEntry(resume, [{ roomId: 'room_1', role: 'removed' }])
    ).toBeNull();
    // Room gone from the list (deleted / left): no entry, no dead link.
    expect(
      resolveResumeEntry(resume, [{ roomId: 'room_2', role: 'member' }])
    ).toBeNull();
    expect(resolveResumeEntry(resume, [])).toBeNull();
    expect(
      resolveResumeEntry(null, [{ roomId: 'room_1', role: 'member' }])
    ).toBeNull();
  });
});

describe('logout clears resume state (SPEC-SCR §3.2)', () => {
  test('logoutAccount clears the resume entry and the session id for the signed-in uid', async () => {
    const resumeStore = makeMemoryStore();
    saveResumeState('uid_1', makeResume(), resumeStore);
    const sessionEntries = new Map<string, string>();
    const sessionStore = {
      get: (uid: string) => sessionEntries.get(`apps_showcase_session_v1:${uid}`) ?? null,
      set: (uid: string, id: string) => {
        sessionEntries.set(`apps_showcase_session_v1:${uid}`, id);
      },
      remove: (uid: string) => {
        sessionEntries.delete(`apps_showcase_session_v1:${uid}`);
      },
    };
    sessionStore.set('uid_1', 'AAAAAAAAAAAAAAAAAAAAAAAA');
    let signedOut = false;
    await logoutAccount({
      getCurrentUid: () => 'uid_1',
      signOutUser: async () => {
        signedOut = true;
      },
      sessionStore,
      resumeStore,
    });
    expect(signedOut).toBe(true);
    expect(readResumeState('uid_1', resumeStore)).toBeNull();
    expect(sessionStore.get('uid_1')).toBeNull();
    // clearLocalSessionId is also safe to call with the same store.
    clearLocalSessionId('uid_1', sessionStore);
    expect(sessionStore.get('uid_1')).toBeNull();
  });
});
