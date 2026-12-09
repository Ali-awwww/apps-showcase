// SPEC-ROOMUX R1 + R2 + R3 (render level) — the REAL RoomPage in jsdom
// with the Firestore-backed services mocked at the module boundary
// (subscribe/send/edit/delete), the real resume service on jsdom
// localStorage, and real timers. No network, no Firebase.
//
// Contract:
//   R1 — the chat is the only section in the scroll flow; members and
//     share live behind header buttons, exactly one panel at a time, with
//     the full members list + creator controls and the three share cards.
//   R2 — entry lands on the last message with no resume; a resume
//     position (scrollY > 0) wins.
//   R3 — delete / edit / reply through the real buttons and the mocked
//     service calls; a deleted message vanishes with no placeholder;
//     an edit shows «معدّلة»; a reply quotes and jumps.
import {
  afterAll,
  afterEach,
  describe,
  expect,
  mock,
  test,
} from 'bun:test';
import { JSDOM } from 'jsdom';

// --- jsdom globals, installed BEFORE React / the component load --------
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
});

const g = globalThis as Record<string, unknown>;
g.window = dom.window;
g.document = dom.window.document;
g.navigator = dom.window.navigator;
g.localStorage = dom.window.localStorage;
g.sessionStorage = dom.window.sessionStorage;
g.HTMLElement = dom.window.HTMLElement;
g.Element = dom.window.Element;
g.Node = dom.window.Node;
g.Event = dom.window.Event;
g.CustomEvent = dom.window.CustomEvent;
g.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
g.requestAnimationFrame = (cb: (...args: unknown[]) => void) =>
  setTimeout(() => cb(Date.now()), 0);
g.cancelAnimationFrame = (id: number) => clearTimeout(id);
g.IS_REACT_ACT_ENVIRONMENT = true;

const scrollIntoViewCalls: Array<{ el: Element; options?: unknown }> = [];
(
  dom.window.Element.prototype as unknown as Record<string, unknown>
).scrollIntoView = function (this: Element, options?: unknown) {
  scrollIntoViewCalls.push({ el: this, options });
};

const scrollToCalls: unknown[][] = [];
dom.window.scrollTo = ((...args: unknown[]) => {
  scrollToCalls.push(args);
}) as typeof dom.window.scrollTo;

// --- mutable canned backend -------------------------------------------
const ROOM_ID = 'room_1';
const ROOM_CODE = 'ABCD1234';
const CREATOR_UID = 'uid_creator';
const MEMBER_UID = 'uid_member2';
const MEMBER3_UID = 'uid_member3';

type CannedMember = {
  id: string;
  name: string;
  rank: string;
  status: 'approved';
  roomCode: string;
  preAllowed: boolean;
  isCreator: boolean;
  userId?: string;
  createdAt: Date;
  updatedAt: Date;
};

type CannedMessage = {
  id: string;
  senderName: string;
  senderRank: string;
  memberId: string;
  senderUid: string;
  text: string;
  replyToMessageId?: string;
  edited?: boolean;
  ts: Date;
};

function makeMember(overrides: Partial<CannedMember> & { id: string; name: string }): CannedMember {
  return {
    rank: 'عضو',
    status: 'approved',
    roomCode: ROOM_CODE,
    preAllowed: false,
    isCreator: false,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function makeMessage(overrides: Partial<CannedMessage> & { id: string }): CannedMessage {
  return {
    senderName: 'خالد',
    senderRank: 'عضو',
    memberId: 'mem_2',
    senderUid: MEMBER_UID,
    text: 'أهلا',
    ts: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function defaultMembers(): CannedMember[] {
  return [
    makeMember({ id: 'mem_creator', name: 'علي', rank: 'قائد', isCreator: true, preAllowed: true, userId: CREATOR_UID }),
    makeMember({ id: 'mem_2', name: 'خالد', rank: 'عضو', userId: MEMBER_UID }),
    makeMember({ id: 'mem_3', name: 'سارة', rank: 'مشرف', userId: MEMBER3_UID }),
    makeMember({ id: 'mem_4', name: 'محمد', rank: 'نائب' }),
    makeMember({ id: 'mem_5', name: 'ليلى', rank: 'عضو' }),
  ];
}

function defaultMessages(): CannedMessage[] {
  return [
    makeMessage({ id: 'msg_1', text: 'أهلا بالجميع', ts: new Date('2026-01-01T00:00:00Z') }),
    makeMessage({ id: 'msg_2', senderName: 'علي', senderRank: 'قائد', memberId: 'mem_creator', senderUid: CREATOR_UID, text: 'مرحبا بكم في الغرفة', ts: new Date('2026-01-01T00:01:00Z') }),
    makeMessage({ id: 'msg_3', senderName: 'سارة', senderRank: 'مشرف', memberId: 'mem_3', senderUid: MEMBER3_UID, text: 'مساء الخير', ts: new Date('2026-01-01T00:02:00Z') }),
  ];
}

let cannedMembers: CannedMember[] = defaultMembers();
let cannedMessages: CannedMessage[] = defaultMessages();
let messagesListener: ((msgs: CannedMessage[]) => void) | null = null;

const sendCalls: Array<{ roomId: string; code: string; input: Record<string, unknown> }> = [];
const editCalls: Array<{ roomId: string; code: string; messageId: string; input: { text: string } }> = [];
const deleteCalls: Array<{ roomId: string; code: string; messageId: string }> = [];
const joinRequestsOpened: string[] = [];
const rankChanges: Array<{ memberId: string; rank: string }> = [];
const removedMembers: string[] = [];

const noop = () => {};
const asyncNoop = async () => {};

// FIX ROUND (F1) — snapshots of the REAL modules, taken BEFORE the
// mocks below are registered. Bun's mock.module is process-global:
// the mock registry is shared by every test file, and mock.restore()
// does NOT un-mock a module (verified against Bun 1.4.4: a fresh
// import after mock.restore() still returns the mock). So a mock
// registered here used to poison every file that imports these
// modules afterwards (rooms-create-share, single-session,
// room-message-actions all failed with this file's mock values when
// it loaded first). The snapshots are plain spread copies — NOT the
// live namespaces, which Bun re-points at the mock once it is
// registered — and restoreRealModules() below re-registers them, so
// files that load after this one get the real modules again.
const realRooms: Record<string, unknown> = {
  ...(await import('../src/services/rooms')),
};
const realAuth: Record<string, unknown> = {
  ...(await import('../src/services/auth')),
};
const realQrcode: Record<string, unknown> = {
  ...(await import('qrcode')),
};

mock.module('../src/services/rooms', () => ({
  DEFAULT_ROOM_RANKS: ['قائد', 'نائب', 'مشرف', 'عضو'],
  MESSAGE_CONSTRAINTS: {
    senderNameMinLength: 1,
    senderNameMaxLength: 60,
    senderRankMaxLength: 40,
    textMinLength: 0,
    textMaxLength: 2000,
    codeMinLength: 1,
    codeMaxLength: 64,
  },
  normalizeRoomCode: (raw: string) =>
    String(raw ?? '').replace(/\s+/g, '').toUpperCase(),
  claimPreAllowedMember: asyncNoop,
  clearVisitorSessionForRoom: noop,
  creatorMemberFromUserRoom: () => null,
  deleteMessage: async (roomId: string, code: string, messageId: string) => {
    deleteCalls.push({ roomId, code, messageId });
  },
  editOwnMessage: async (
    roomId: string,
    code: string,
    messageId: string,
    input: { text: string }
  ) => {
    editCalls.push({ roomId, code, messageId, input });
  },
  findPreAllowedApprovedMember: () => null,
  getCreatorSessionForRoom: (roomId: string) =>
    roomId === ROOM_ID
      ? {
          roomId,
          roomName: 'غرفة الاختبار',
          code: ROOM_CODE,
          creatorToken: 'tok_1234567890abcdef',
          creatorMemberId: 'mem_creator',
          creatorName: 'علي',
          ranks: ['قائد', 'نائب', 'مشرف', 'عضو'],
        }
      : null,
  getRoomMemberById: async (_roomId: string, memberId: string) =>
    cannedMembers.find((m) => m.id === memberId) ?? null,
  getVisitorSessionForRoom: () => null,
  healCreatorDuplicateMembers: asyncNoop,
  markRoomPresenceOffline: asyncNoop,
  removeMember: async (
    _roomId: string,
    _code: string,
    _token: string,
    member: CannedMember
  ) => {
    removedMembers.push(member.id);
  },
  repairRoomCodeSync: async () => ({
    code: ROOM_CODE,
    updatedMembersCount: 0,
    updatedRecordsCount: 0,
    totalMembersCount: cannedMembers.length,
  }),
  resolveCreatorDirectEntry: () => ({ canEnter: false, member: null }),
  saveVisitorSessionForRoom: noop,
  sendRoomMessage: async (
    roomId: string,
    code: string,
    input: Record<string, unknown>
  ) => {
    sendCalls.push({ roomId, code, input });
    return { messageId: 'msg_new' };
  },
  submitJoinRequest: async () => {
    throw new Error('not used in this test');
  },
  subscribeCreatorRoomState: (
    _roomId: string,
    _code: string,
    cb: (state: { requests: unknown[]; members: unknown[]; history: unknown[] }) => void
  ) => {
    cb({ requests: [], members: [], history: [] });
    return noop;
  },
  subscribeJoinDecision: () => noop,
  subscribeRoomMember: () => noop,
  subscribeRoomMembers: (
    _roomId: string,
    _code: string,
    cb: (list: CannedMember[]) => void
  ) => {
    cb(cannedMembers);
    return noop;
  },
  subscribeRoomMessages: (
    _roomId: string,
    _code: string,
    cb: (list: CannedMessage[]) => void
  ) => {
    messagesListener = cb;
    cb(cannedMessages);
    return noop;
  },
  subscribeRoomPresence: (
    _roomId: string,
    _code: string,
    cb: (list: never[]) => void
  ) => {
    cb([]);
    return noop;
  },
  subscribeRoomPublicInfo: (
    roomId: string,
    cb: (info: {
      id: string;
      name: string;
      description: string;
      ranks: string[];
      createdAt: Date;
    }) => void
  ) => {
    // Delivered asynchronously, like real Firestore: a synchronous
    // callback here would re-run the hydration effect (roomInfo.name
    // change) and cancel its in-flight member fetch.
    queueMicrotask(() =>
      cb({
        id: roomId,
        name: 'غرفة الاختبار',
        description: 'وصف الغرفة',
        ranks: ['قائد', 'نائب', 'مشرف', 'عضو'],
        createdAt: new Date('2026-01-01T00:00:00Z'),
      })
    );
    return noop;
  },
  updateMemberRank: async (
    _roomId: string,
    _code: string,
    _token: string,
    member: CannedMember,
    nextRank: string
  ) => {
    rankChanges.push({ memberId: member.id, rank: nextRank });
  },
  updateOwnRoomMemberProfile: asyncNoop,
  upsertRoomPresence: asyncNoop,
  verifyRoomCodeAndFetchMembers: async () => [],
}));

mock.module('../src/services/auth', () => ({
  AuthOperationError: class AuthOperationError extends Error {
    readonly isProviderDisabled = false;
    readonly isIncompleteAccount = false;
    constructor(message: string) {
      super(message);
      this.name = 'AuthOperationError';
    }
  },
  DISPLAY_NAME_CONSTRAINTS: { minLength: 1, maxLength: 60 },
  PASSWORD_CONSTRAINTS: { minLength: 6, maxLength: 128 },
  SESSION_EXPELLED_MESSAGE: 'تم تسجيل الدخول إلى هذا الحساب من جهاز آخر',
  USERNAME_CONSTRAINTS: {
    minLength: 2,
    maxLength: 32,
    pattern: /^[\p{L}\p{N}_.-]{2,32}$/u,
  },
  deleteIncompleteAccount: asyncNoop,
  isAuthenticatedSession: (s: { authReady: boolean; user: unknown }) =>
    Boolean(s.authReady && s.user),
  isDeveloperSession: () => false,
  isOrphanSession: () => false,
  isSuspendedSession: (s: { profile?: { status?: string } | null }) =>
    s.profile?.status === 'suspended',
  loginWithUsername: async () => {
    throw new Error('not used in this test');
  },
  logoutAccount: asyncNoop,
  registerAccount: async () => {
    throw new Error('not used in this test');
  },
  upsertUserRoomEntry: asyncNoop,
  saveUserRoomIdentity: async () => ({}),
  uploadUserAvatarFile: async () => '',
  validateUsernameInput: () => ({ valid: true as const, normalized: '' }),
}));

// qrcode needs a real canvas in jsdom; the QR bytes are irrelevant here.
mock.module('qrcode', () => ({
  default: { toDataURL: async () => 'data:image/png;base64,AAAA' },
}));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
// The query string makes this a DISTINCT module instance from the
// canonical '../src/pages/RoomPage': Bun's module registry is shared
// by all test files, so if another file (room-members-presence-avatar)
// already evaluated RoomPage with the real services, a plain import
// here would return that cached real-bound instance and these tests
// would hit real Firestore. The query-busted instance is evaluated
// fresh with the mocks above in place; its own relative imports
// (services, components) still resolve to the shared canonical
// modules, so nothing else is duplicated. (Typed via the wildcard in
// tests/globals.d.ts.)
const { RoomPage } = await import(
  '../src/pages/RoomPage.tsx?room-layout-mock'
);

// The mocks above have served their purpose once RoomPage is bound
// to them — but the restore MUST NOT run here. Bun's import bindings
// are live views of the mock registry: re-registering the real modules
// now would re-point RoomPage's own imports at the real services
// before any test runs (that mistake cost a full red run of this
// file). The restore runs in afterAll below, after every test in this
// file has finished; test files run sequentially, so no other file
// loads while the mocks are registered.
function restoreRealModules() {
  mock.module('../src/services/rooms', () => realRooms);
  mock.module('../src/services/auth', () => realAuth);
  mock.module('qrcode', () => realQrcode);
}

// --- helpers -------------------------------------------------------------
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLDivElement | null = null;

function makeProfile(
  overrides: Partial<UserProfileRecord> = {}
): UserProfileRecord {
  return {
    uid: CREATOR_UID,
    username: 'ali',
    usernameLower: 'ali',
    displayName: 'علي',
    isDeveloper: false,
    status: 'active',
    roomProfileCompleted: true,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

import type { AuthSessionState, UserProfileRecord } from '../src/services/auth';

function makeAuthSession(profile: ReturnType<typeof makeProfile>) {
  return {
    authReady: true,
    user: {
      uid: profile.uid,
      displayName: profile.displayName,
    } as AuthSessionState['user'],
    profile,
  };
}

const CREATOR_INITIAL_ROOM = {
  roomId: ROOM_ID,
  name: 'غرفة الاختبار',
  description: 'وصف الغرفة',
  code: ROOM_CODE,
  creatorToken: 'tok_1234567890abcdef',
  creatorMemberId: 'mem_creator',
  creatorName: 'علي',
  ranks: ['قائد', 'نائب', 'مشرف', 'عضو'],
};

async function mountRoomPage(propsOverrides: Record<string, unknown> = {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      createElement(RoomPage, {
        roomId: ROOM_ID,
        authSession: makeAuthSession(makeProfile()),
        userRooms: [],
        initialRoom: CREATOR_INITIAL_ROOM,
        onBackHome: noop,
        onBackRooms: noop,
        onCreateAnother: noop,
        onOpenJoinRequests: (roomId: string) => {
          joinRequestsOpened.push(roomId);
        },
        onOpenSettings: noop,
        ...propsOverrides,
      })
    );
  });
  // Flush the async hydration / subscription state updates.
  await act(async () => {
    await sleep(20);
  });
}

async function mountAsMember() {
  const memberProfile = makeProfile({
    uid: MEMBER_UID,
    username: 'khaled',
    usernameLower: 'khaled',
    displayName: 'خالد',
  });
  await mountRoomPage({
    authSession: makeAuthSession(memberProfile),
    initialRoom: null,
    userRooms: [
      {
        roomId: ROOM_ID,
        roomName: 'غرفة الاختبار',
        role: 'member',
        roomCode: ROOM_CODE,
        memberId: 'mem_2',
        memberName: 'خالد',
        rank: 'عضو',
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      },
    ],
  });
}

function pushMessages(next: CannedMessage[]) {
  cannedMessages = next;
  return act(async () => {
    messagesListener?.(next);
    await sleep(0);
  });
}

function messagesEndDiv(): Element {
  const el = document.querySelector('section[aria-label="المحادثة"] ol + div');
  if (!el) throw new Error('messages end marker not rendered');
  return el;
}

function messageLi(messageId: string): HTMLLIElement {
  const el = document.querySelector<HTMLLIElement>(`#room-message-${messageId}`);
  if (!el) throw new Error(`message ${messageId} not rendered`);
  return el;
}

function actionButtons(li: HTMLLIElement): HTMLButtonElement[] {
  return Array.from(li.querySelectorAll('button'));
}

function buttonWithText(li: HTMLLIElement, text: string): HTMLButtonElement {
  const found = actionButtons(li).find(
    (b) => b.textContent?.trim() === text
  );
  if (!found) throw new Error(`button «${text}» not found in message row`);
  return found;
}

function click(el: Element): Promise<void> {
  return act(async () => {
    (el as HTMLElement).click();
    await sleep(0);
  });
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    dom.window.HTMLTextAreaElement.prototype,
    'value'
  )!.set!;
  setter.call(textarea, value);
  textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
}

// FIX ROUND (F1): the three mock.module registrations above are
// process-global in Bun — without a restore they leak into every test
// file that imports the same modules afterwards (rooms-create-share,
// single-session and room-message-actions all failed with this file's
// mock values when it ran first). mock.restore() does NOT un-mock a
// module (verified in Bun 1.4.4), so the restore is done by
// re-registering the real-module snapshots taken at the top of this
// file. The restore runs here — and ONLY here, not at the top level:
// Bun's import bindings are live views of the mock registry, so
// re-registering earlier would re-point RoomPage's own imports at the
// real services before the tests run. Test files run sequentially, so
// no other file loads while this file's mocks are registered, and
// every file that loads after this one gets the real modules.
afterAll(() => {
  restoreRealModules();
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  container?.remove();
  container = null;
  // Reset the canned backend for the next test (no beforeEach global in
  // this repo — the reset lives here, after each test).
  cannedMembers = defaultMembers();
  cannedMessages = defaultMessages();
  messagesListener = null;
  sendCalls.length = 0;
  editCalls.length = 0;
  deleteCalls.length = 0;
  joinRequestsOpened.length = 0;
  rankChanges.length = 0;
  removedMembers.length = 0;
  scrollIntoViewCalls.length = 0;
  scrollToCalls.length = 0;
  dom.window.localStorage.clear();
});

describe('room page layout (SPEC-ROOMUX R1)', () => {
  test('the chat is the only section in the scroll flow; members/share sections are gone', async () => {
    await mountRoomPage();
    expect(document.querySelector('section[aria-label="المحادثة"]')).not.toBeNull();
    // The old bottom sections must not render at all — scrolling the chat
    // can never reveal them.
    expect(document.querySelector('section[aria-label="الأعضاء والرتب"]')).toBeNull();
    expect(document.body.textContent).not.toContain('قائمة الأعضاء ورتبهم');
    expect(document.body.textContent).not.toContain('طرق مشاركة الغرفة');
    // The chat itself still renders with its messages.
    expect(document.body.textContent).toContain('أهلا بالجميع');
    expect(document.body.textContent).toContain('مرحبا بكم في الغرفة');
  });

  test('header has «الأعضاء» (with the correct count) and «مشاركة» buttons', async () => {
    await mountRoomPage();
    const membersBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-controls="room-members-panel"]'
    );
    expect(membersBtn).not.toBeNull();
    expect(membersBtn!.textContent).toContain('الأعضاء');
    // 5 distinct people (SCR E count), not the raw doc count.
    expect(membersBtn!.textContent).toContain('5');
    const shareBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-controls="room-share-panel"]'
    );
    expect(shareBtn).not.toBeNull();
    expect(shareBtn!.textContent).toContain('مشاركة');
  });

  test('«الأعضاء» opens the panel with the FULL members list + creator controls; share stays closed', async () => {
    await mountRoomPage();
    await click(
      document.querySelector('button[aria-controls="room-members-panel"]')!
    );
    const panel = document.querySelector('#room-members-panel');
    expect(panel).not.toBeNull();
    for (const name of ['علي', 'خالد', 'سارة', 'محمد', 'ليلى']) {
      expect(panel!.textContent).toContain(name);
    }
    // Creator controls from the old bottom section: rank select, إخراج,
    // and the join-requests button.
    expect(
      panel!.querySelector('select[aria-label="تغيير رتبة خالد"]')
    ).not.toBeNull();
    expect(
      Array.from(panel!.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === 'إخراج'
      )
    ).toBe(true);
    expect(panel!.textContent).toContain('طلبات الدخول');
    // Exactly one panel at a time: the share panel is not open.
    expect(document.querySelector('#room-share-panel')).toBeNull();
    // The close control hides it again.
    await click(
      panel!.querySelector('button[aria-label="إغلاق لوحة الأعضاء"]')!
    );
    expect(document.querySelector('#room-members-panel')).toBeNull();
  });

  test('«مشاركة» opens the share panel with the three cards unchanged; members closes', async () => {
    await mountRoomPage();
    await click(
      document.querySelector('button[aria-controls="room-members-panel"]')!
    );
    expect(document.querySelector('#room-members-panel')).not.toBeNull();
    await click(
      document.querySelector('button[aria-controls="room-share-panel"]')!
    );
    // Opening share closes members (mutually exclusive).
    expect(document.querySelector('#room-members-panel')).toBeNull();
    const panel = document.querySelector('#room-share-panel');
    expect(panel).not.toBeNull();
    expect(panel!.textContent).toContain('طرق مشاركة الغرفة');
    expect(panel!.textContent).toContain(ROOM_CODE);
    expect(panel!.textContent).toContain('نسخ الرمز');
    expect(panel!.textContent).toContain('تحميل الصورة');
    expect(panel!.textContent).toContain('نسخ الرابط');
    await click(
      panel!.querySelector('button[aria-label="إغلاق لوحة المشاركة"]')!
    );
    expect(document.querySelector('#room-share-panel')).toBeNull();
  });

  test('opening/closing a panel does not reset the draft or the messages', async () => {
    await mountRoomPage();
    const input = document.querySelector<HTMLTextAreaElement>('#chat-message-text')!;
    await act(async () => {
      setTextareaValue(input, 'مسودة لا تضيع');
    });
    expect(
      document.querySelector<HTMLTextAreaElement>('#chat-message-text')!.value
    ).toBe('مسودة لا تضيع');
    await click(
      document.querySelector('button[aria-controls="room-members-panel"]')!
    );
    await click(
      document.querySelector('button[aria-controls="room-share-panel"]')!
    );
    expect(
      document.querySelector<HTMLTextAreaElement>('#chat-message-text')!.value
    ).toBe('مسودة لا تضيع');
    expect(document.body.textContent).toContain('أهلا بالجميع');
  });

  test('creator controls in the panel call through (rank change + remove)', async () => {
    await mountRoomPage();
    await click(
      document.querySelector('button[aria-controls="room-members-panel"]')!
    );
    const panel = document.querySelector('#room-members-panel')!;
    const select = panel.querySelector<HTMLSelectElement>(
      'select[aria-label="تغيير رتبة خالد"]'
    )!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        dom.window.HTMLSelectElement.prototype,
        'value'
      )!.set!;
      setter.call(select, 'مشرف');
      select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      await sleep(0);
    });
    expect(rankChanges).toEqual([{ memberId: 'mem_2', rank: 'مشرف' }]);
    const khaledRow = Array.from(panel.querySelectorAll('li')).find((li) =>
      li.textContent?.includes('خالد')
    )!;
    const removeBtn = Array.from(khaledRow.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'إخراج'
    )!;
    await click(removeBtn);
    expect(removedMembers).toEqual(['mem_2']);
  });
});

describe('auto-last-message on entry (SPEC-ROOMUX R2)', () => {
  test('entry with no resume scrolls to the last message once', async () => {
    await mountRoomPage();
    const endCalls = scrollIntoViewCalls.filter(
      (c) => c.el === messagesEndDiv()
    );
    expect(endCalls).toHaveLength(1);
    expect(scrollToCalls).toHaveLength(0);
  });

  test('a resume position wins over the last-message scroll', async () => {
    dom.window.localStorage.setItem(
      `apps_showcase_resume_v1:${CREATOR_UID}`,
      JSON.stringify({
        roomId: ROOM_ID,
        roomName: 'غرفة الاختبار',
        scrollY: 420,
        draft: '',
        updatedAt: Date.now(),
      })
    );
    await mountRoomPage();
    expect(scrollToCalls).toHaveLength(1);
    expect((scrollToCalls[0][0] as { top: number }).top).toBe(420);
    expect(
      scrollIntoViewCalls.filter((c) => c.el === messagesEndDiv())
    ).toHaveLength(0);
  });

  test('empty room: no scroll call, no error', async () => {
    cannedMessages = [];
    await mountRoomPage();
    expect(scrollIntoViewCalls).toHaveLength(0);
    expect(scrollToCalls).toHaveLength(0);
    expect(document.body.textContent).toContain('لا رسائل بعد');
  });
});

describe('message actions (SPEC-ROOMUX R3.3)', () => {
  test('own message: رد + تعديل + حذف; another’s (as creator): رد + حذف, no تعديل', async () => {
    await mountRoomPage();
    const ownTexts = actionButtons(messageLi('msg_2')).map((b) =>
      b.textContent?.trim()
    );
    expect(ownTexts).toContain('رد');
    expect(ownTexts).toContain('تعديل');
    expect(ownTexts).toContain('حذف');
    const othersTexts = actionButtons(messageLi('msg_1')).map((b) =>
      b.textContent?.trim()
    );
    expect(othersTexts).toContain('رد');
    expect(othersTexts).toContain('حذف');
    expect(othersTexts).not.toContain('تعديل');
  });

  test('as a plain member: another’s message shows رد only', async () => {
    await mountAsMember();
    const othersTexts = actionButtons(messageLi('msg_2')).map((b) =>
      b.textContent?.trim()
    );
    expect(othersTexts).toEqual(['رد']);
    const ownTexts = actionButtons(messageLi('msg_1')).map((b) =>
      b.textContent?.trim()
    );
    expect(ownTexts).toContain('رد');
    expect(ownTexts).toContain('تعديل');
    expect(ownTexts).toContain('حذف');
  });

  test('delete: two-step confirm, then the message vanishes with no placeholder', async () => {
    await mountRoomPage();
    await click(buttonWithText(messageLi('msg_1'), 'حذف'));
    // Inline confirm — no browser confirm() dialog.
    expect(
      actionButtons(messageLi('msg_1')).map((b) => b.textContent?.trim())
    ).toContain('تأكيد الحذف؟');
    expect(deleteCalls).toHaveLength(0);
    await click(buttonWithText(messageLi('msg_1'), 'تأكيد الحذف؟'));
    expect(deleteCalls).toEqual([
      { roomId: ROOM_ID, code: ROOM_CODE, messageId: 'msg_1' },
    ]);
    // The live subscription drops the message.
    await pushMessages(
      cannedMessages.filter((m) => m.id !== 'msg_1')
    );
    expect(document.querySelector('#room-message-msg_1')).toBeNull();
    expect(document.body.textContent).not.toContain('أهلا بالجميع');
    expect(document.body.textContent).not.toContain('تم حذف');
  });

  test('delete confirm can be cancelled', async () => {
    await mountRoomPage();
    await click(buttonWithText(messageLi('msg_1'), 'حذف'));
    await click(buttonWithText(messageLi('msg_1'), 'إلغاء'));
    expect(deleteCalls).toHaveLength(0);
    expect(document.querySelector('#room-message-msg_1')).not.toBeNull();
    expect(
      actionButtons(messageLi('msg_1')).map((b) => b.textContent?.trim())
    ).toContain('حذف');
  });

  test('edit: inline editor, save calls the service, «معدّلة» appears', async () => {
    await mountRoomPage();
    await click(buttonWithText(messageLi('msg_2'), 'تعديل'));
    const editor = messageLi('msg_2').querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="تعديل الرسالة"]'
    )!;
    expect(editor.value).toBe('مرحبا بكم في الغرفة');
    await act(async () => {
      setTextareaValue(editor, 'مرحبا بكم جميعا');
    });
    await click(buttonWithText(messageLi('msg_2'), 'حفظ'));
    expect(editCalls).toEqual([
      {
        roomId: ROOM_ID,
        code: ROOM_CODE,
        messageId: 'msg_2',
        // SPEC-CHATAPI-1.0.0 §9 F3: the edit always carries the
        // recomputed mentions (empty here — the new text mentions nobody).
        input: { text: 'مرحبا بكم جميعا', mentions: [] },
      },
    ]);
    await pushMessages(
      cannedMessages.map((m) =>
        m.id === 'msg_2'
          ? { ...m, text: 'مرحبا بكم جميعا', edited: true }
          : m
      )
    );
    expect(messageLi('msg_2').textContent).toContain('مرحبا بكم جميعا');
    expect(messageLi('msg_2').textContent).toContain('معدّلة');
    expect(
      messageLi('msg_2').querySelector('textarea[aria-label="تعديل الرسالة"]')
    ).toBeNull();
  });

  test('reply: quote bar, send carries replyToMessageId, rendered quote jumps to the original', async () => {
    await mountRoomPage();
    await click(buttonWithText(messageLi('msg_1'), 'رد'));
    expect(document.body.textContent).toContain('الرد على خالد:');
    expect(document.body.textContent).toContain('أهلا بالجميع');
    const input = document.querySelector<HTMLTextAreaElement>('#chat-message-text')!;
    await act(async () => {
      setTextareaValue(input, 'أتفق معك');
    });
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('form button[type="submit"]')!
        .click();
      await sleep(20);
    });
    expect(sendCalls).toHaveLength(1);
    expect(sendCalls[0].input.replyToMessageId).toBe('msg_1');
    expect(sendCalls[0].input.text).toBe('أتفق معك');
    // The quote bar clears after sending.
    expect(document.body.textContent).not.toContain('الرد على خالد:');

    // A rendered reply shows the quote; tapping it jumps to the original.
    const before = scrollIntoViewCalls.length;
    await pushMessages([
      ...cannedMessages,
      makeMessage({
        id: 'msg_4',
        senderName: 'علي',
        senderRank: 'قائد',
        memberId: 'mem_creator',
        senderUid: CREATOR_UID,
        text: 'أتفق معك',
        replyToMessageId: 'msg_1',
        ts: new Date('2026-01-01T00:03:00Z'),
      }),
    ]);
    const quoteBtn = messageLi('msg_4').querySelector<HTMLButtonElement>(
      'button[aria-label^="الانتقال إلى الرسالة المقتبسة"]'
    )!;
    expect(quoteBtn.textContent).toContain('خالد');
    await click(quoteBtn);
    const jumps = scrollIntoViewCalls.slice(before);
    expect(jumps.some((c) => c.el === messageLi('msg_1'))).toBe(true);
    expect(messageLi('msg_1').className).toContain('border-amber-300');
  });

  test('reply whose target is gone renders no quote block at all', async () => {
    await mountRoomPage();
    await pushMessages([
      ...cannedMessages,
      makeMessage({
        id: 'msg_4',
        senderName: 'علي',
        senderRank: 'قائد',
        memberId: 'mem_creator',
        senderUid: CREATOR_UID,
        text: 'رد على رسالة غير موجودة',
        replyToMessageId: 'msg_gone',
        ts: new Date('2026-01-01T00:03:00Z'),
      }),
    ]);
    expect(
      messageLi('msg_4').querySelector(
        'button[aria-label^="الانتقال إلى الرسالة المقتبسة"]'
      )
    ).toBeNull();
    // No quote block: the (deleted) target's sender name never appears.
    expect(messageLi('msg_4').textContent).not.toContain('خالد');
  });

  test('reply target can be cancelled from the quote bar', async () => {
    await mountRoomPage();
    await click(buttonWithText(messageLi('msg_1'), 'رد'));
    expect(document.body.textContent).toContain('الرد على خالد:');
    const bar = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'إلغاء' && b.closest('form')
    )!;
    await click(bar);
    expect(document.body.textContent).not.toContain('الرد على خالد:');
    const input = document.querySelector<HTMLTextAreaElement>('#chat-message-text')!;
    await act(async () => {
      setTextareaValue(input, 'بدون رد');
    });
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>('form button[type="submit"]')!
        .click();
      await sleep(20);
    });
    expect(sendCalls).toHaveLength(1);
    expect('replyToMessageId' in sendCalls[0].input).toBe(false);
  });
});

