// SPEC-CHATSCREEN-1.0.0 §8.3 — comfort redesign (R1–R6), render level.
// The REAL RoomPage in jsdom with the Firestore-backed services mocked
// at the module boundary (same harness pattern as room-page-layout.test.ts;
// the mount block is copied, not shared — see BUILD-CHATSCREEN-1.0.0.md).
// Written RED first: every assertion below fails against the pre-redesign
// code except the preservation ones (marked KEEP), which must pass both
// before and after the change.
import { readFileSync } from 'node:fs';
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
  status: 'approved';
  roomCode: string;
  isCreator: boolean;
  userId?: string;
  memberType?: 'human' | 'ai';
  createdAt: Date;
  updatedAt: Date;
};

type CannedMessage = {
  id: string;
  senderName: string;
  memberId: string;
  senderUid: string;
  text: string;
  replyToMessageId?: string;
  edited?: boolean;
  mentions?: string[];
  ts: Date;
};

function makeMember(overrides: Partial<CannedMember> & { id: string; name: string }): CannedMember {
  return {
    status: 'approved',
    roomCode: ROOM_CODE,
    isCreator: false,
    memberType: 'human',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function makeMessage(overrides: Partial<CannedMessage> & { id: string }): CannedMessage {
  return {
    senderName: 'خالد',
    memberId: 'mem_2',
    senderUid: MEMBER_UID,
    text: 'أهلا',
    ts: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

function defaultMembers(): CannedMember[] {
  return [
    makeMember({ id: 'mem_creator', name: 'علي', isCreator: true, userId: CREATOR_UID }),
    makeMember({ id: 'mem_2', name: 'خالد', userId: MEMBER_UID }),
    makeMember({ id: 'mem_3', name: 'سارة', userId: MEMBER3_UID }),
    makeMember({ id: 'mem_4', name: 'محمد' }),
    makeMember({ id: 'mem_5', name: 'ليلى' }),
  ];
}

function defaultMessages(): CannedMessage[] {
  return [
    makeMessage({ id: 'msg_1', text: 'أهلا بالجميع', ts: new Date('2026-01-01T00:00:00Z') }),
    makeMessage({ id: 'msg_2', senderName: 'علي', memberId: 'mem_creator', senderUid: CREATOR_UID, text: 'مرحبا بكم في الغرفة', ts: new Date('2026-01-01T00:01:00Z') }),
    makeMessage({ id: 'msg_3', senderName: 'سارة', memberId: 'mem_3', senderUid: MEMBER3_UID, text: 'مساء الخير', ts: new Date('2026-01-01T00:02:00Z') }),
  ];
}

let cannedMembers: CannedMember[] = defaultMembers();
let cannedMessages: CannedMessage[] = defaultMessages();
let cannedRequests: Array<{ decision: unknown }> = [];
let messagesListener: ((msgs: CannedMessage[]) => void) | null = null;

const sendCalls: Array<{ roomId: string; code: string; input: Record<string, unknown> }> = [];
const editCalls: Array<{ roomId: string; code: string; messageId: string; input: { text: string } }> = [];
const deleteCalls: Array<{ roomId: string; code: string; messageId: string }> = [];
const joinRequestsOpened: string[] = [];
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
  MESSAGE_CONSTRAINTS: {
    senderNameMinLength: 1,
    senderNameMaxLength: 60,
    textMinLength: 0,
    textMaxLength: 2000,
    codeMinLength: 1,
    codeMaxLength: 64,
  },
  normalizeRoomCode: (raw: string) =>
    String(raw ?? '').replace(/\s+/g, '').toUpperCase(),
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
  getCreatorSessionForRoom: (roomId: string) =>
    roomId === ROOM_ID
      ? {
          roomId,
          roomName: 'غرفة الاختبار',
          code: ROOM_CODE,
          creatorToken: 'tok_1234567890abcdef',
          creatorMemberId: 'mem_creator',
          creatorName: 'علي',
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
    cb({ requests: cannedRequests, members: [], history: [] });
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
        createdAt: new Date('2026-01-01T00:00:00Z'),
      })
    );
    return noop;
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
// canonical '../src/pages/RoomPage' AND from the '?room-layout-mock'
// instance: Bun's module registry is shared by all test files, so a plain
// import here would return a RoomPage bound to another file's mocks.
// (Typed via the wildcard in tests/globals.d.ts.)
const { RoomPage } = await import(
  '../src/pages/RoomPage.tsx?chat-screen-comfort-mock'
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
  cannedRequests = [];
  messagesListener = null;
  sendCalls.length = 0;
  editCalls.length = 0;
  deleteCalls.length = 0;
  joinRequestsOpened.length = 0;
  removedMembers.length = 0;
  scrollIntoViewCalls.length = 0;
  scrollToCalls.length = 0;
  dom.window.localStorage.clear();
});


// --- comfort-test helpers -------------------------------------------------

function chatSection(): HTMLElement {
  const el = document.querySelector<HTMLElement>(
    'section[aria-label="المحادثة"]'
  );
  if (!el) throw new Error('chat section not rendered');
  return el;
}

function messagesWrapper(): HTMLElement {
  const el = chatSection().querySelector<HTMLElement>('[aria-live="polite"]');
  if (!el) throw new Error('messages wrapper not rendered');
  return el;
}

function messageList(): HTMLOListElement {
  const el = chatSection().querySelector<HTMLOListElement>('ol');
  if (!el) throw new Error('message list not rendered');
  return el;
}

function pageButtonWithText(text: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll('button')).find((b) =>
    b.textContent?.includes(text)
  );
  if (!found) throw new Error(`button «${text}» not found`);
  return found as HTMLButtonElement;
}

describe('message bubbles (SPEC-CHATSCREEN R1)', () => {
  test('own messages sit right with a blue tint, others left with grey', async () => {
    await mountRoomPage();
    const own = messageLi('msg_2'); // علي — same uid as the session user
    const other = messageLi('msg_1'); // خالد — another member
    // Alignment lives on the <li>; the tint lives on the bubble div
    // inside it (li children: [0] = name/time header ABOVE the bubble,
    // [1] = the tinted bubble). Tinting the <li> itself would also tint
    // the header, which R1.4 puts outside the bubble.
    const ownBubble = own.children[1] as HTMLElement;
    const otherBubble = other.children[1] as HTMLElement;
    expect(own.className).toContain('ml-auto');
    expect(ownBubble.className).toContain('bg-sky-500/25');
    expect(ownBubble.className).not.toContain('bg-slate-700/40');
    expect(other.className).toContain('mr-auto');
    expect(otherBubble.className).toContain('bg-slate-700/40');
    expect(otherBubble.className).not.toContain('bg-sky-500/25');
    expect(own.className).not.toBe(other.className);
  });

  test('sender name + time render small ABOVE the bubble body', async () => {
    await mountRoomPage();
    const li = messageLi('msg_1');
    const name = Array.from(li.querySelectorAll('span')).find((s) =>
      s.textContent?.includes('خالد')
    )!;
    expect(name.className).toContain('text-xs');
    expect(name.className).not.toContain('text-sm');
    const time = li.querySelector('time')!;
    expect(time.className).toContain('text-[11px]');
    // DOM order: the name/time header precedes the message text.
    const headerPos = li.innerHTML.indexOf('خالد');
    const textPos = li.innerHTML.indexOf('أهلا بالجميع');
    expect(headerPos).toBeGreaterThan(-1);
    expect(textPos).toBeGreaterThan(-1);
    expect(headerPos).toBeLessThan(textPos);
  });

  test('KEEP: a message that mentions me keeps the gold treatment', async () => {
    await mountRoomPage();
    await pushMessages([
      ...cannedMessages,
      makeMessage({
        id: 'msg_4',
        senderName: 'سارة',
        memberId: 'mem_3',
        senderUid: MEMBER3_UID,
        text: 'مرحبا @علي',
        mentions: [CREATOR_UID],
        ts: new Date('2026-01-01T00:03:00Z'),
      }),
    ]);
    const li = messageLi('msg_4');
    expect(li.className).toContain('border-amber-300');
    expect(li.textContent).toContain('ذُكرت');
    // Gold tint on the message itself (old code: on the <li>) or on the
    // bubble inside it (new code) — either placement keeps the treatment.
    const goldOnSelf = li.className.includes('bg-amber-950/25');
    const goldInside = li.querySelector('[class*="bg-amber-950"]') !== null;
    expect(goldOnSelf || goldInside).toBe(true);
  });

  test('KEEP: reply-jump highlight ring still lands on the target', async () => {
    await mountRoomPage();
    await pushMessages([
      ...cannedMessages,
      makeMessage({
        id: 'msg_4',
        senderName: 'علي',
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
    await click(quoteBtn);
    expect(messageLi('msg_1').className).toContain('border-amber-300');
  });
});

describe('composer inside the card (SPEC-CHATSCREEN-FIX1)', () => {
  test('the composer form is in-flow inside the card, not fixed', async () => {
    await mountRoomPage();
    const section = chatSection();
    const form = section.querySelector('form')!;
    expect(form.className).not.toContain('fixed');
    expect(form.className).not.toContain('bottom-0');
    expect(form.className).not.toContain('z-30');
    // Last child of the card, directly below the messages container —
    // never nested inside the scroll area (it must not scroll away).
    expect(section.lastElementChild).toBe(form);
    expect(messagesWrapper().contains(form)).toBe(false);
  });

  test('the messages area is its own scroll container', async () => {
    await mountRoomPage();
    expect(messagesWrapper().className).toContain('overflow-y-auto');
  });

  test('no separate «إرفاق» text button; an icon button lives inside the input', async () => {
    await mountRoomPage();
    expect(
      Array.from(document.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'إرفاق'
      )
    ).toBe(undefined);
    const attach = document.querySelector<HTMLButtonElement>(
      'button[aria-label="إرفاق"]'
    )!;
    expect(attach).not.toBeNull();
    expect(attach.textContent?.trim()).toBe('');
    // Same relative container as the textarea — i.e. inside the input box.
    const textarea = document.querySelector<HTMLTextAreaElement>(
      '#chat-message-text'
    )!;
    expect(attach.closest('div.relative')).toBe(
      textarea.closest('div.relative')
    );
    expect(attach.className).toContain('min-h-[44px]');
    expect(attach.className).toContain('min-w-[44px]');
  });

  test('KEEP: clicking the attach icon still opens the file input', async () => {
    await mountRoomPage();
    const mediaInput = document.querySelector<HTMLInputElement>(
      '#chat-media-input'
    )!;
    let opened = false;
    mediaInput.click = () => {
      opened = true;
    };
    const attach =
      document.querySelector<HTMLButtonElement>(
        'button[aria-label="إرفاق"]'
      ) ??
      (Array.from(document.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'إرفاق'
      ) as HTMLButtonElement);
    await click(attach);
    expect(opened).toBe(true);
  });

  test('KEEP: send stays the prominent blue button', async () => {
    await mountRoomPage();
    const send = chatSection().querySelector<HTMLButtonElement>(
      'form button[type="submit"]'
    )!;
    expect(send.className).toContain('cyber-btn-primary');
    expect(send.textContent).toContain('إرسال');
  });

  test('resume restores into the messages container, not window scroll', async () => {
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
    expect(messagesWrapper().scrollTop).toBe(420);
    expect(scrollToCalls).toHaveLength(0);
    expect(
      scrollIntoViewCalls.filter((c) => c.el === messagesEndDiv())
    ).toHaveLength(0);
  });
});

describe('compact one-line header (SPEC-CHATSCREEN R3)', () => {
  test('the «تم فتح الغرفة» badge is gone when unlocked', async () => {
    await mountRoomPage();
    expect(document.body.textContent).not.toContain('تم فتح الغرفة');
  });

  test('the locked badge «غرفة برمز دخول» still shows on a locked room', async () => {
    const memberProfile = makeProfile({
      uid: MEMBER_UID,
      username: 'khaled',
      usernameLower: 'khaled',
      displayName: 'خالد',
    });
    await mountRoomPage({
      authSession: makeAuthSession(memberProfile),
      initialRoom: null,
      userRooms: [],
    });
    expect(document.body.textContent).toContain('غرفة برمز دخول');
  });

  test('room name + counts + info sit on one non-wrapping top-bar row; the description lives in info', async () => {
    await mountRoomPage();
    const infoBtn = document.querySelector(
      'button[aria-label="معلومات الغرفة"]'
    )!;
    const row = infoBtn.parentElement!;
    expect(row.className).toContain('flex');
    expect(row.className).not.toContain('flex-wrap');
    expect(row.textContent).toContain('غرفة الاختبار');
    expect(row.textContent).toContain('5 عضو');
    // No header card any more: no «الأعضاء»/«مشاركة» buttons and no
    // description in the chat view — both live in the info screen.
    expect(
      document.querySelector('button[aria-controls="room-members-panel"]')
    ).toBeNull();
    expect(document.body.textContent).not.toContain('وصف الغرفة');
    await click(infoBtn);
    expect(document.body.textContent).toContain('وصف الغرفة');
  });
});

describe('one unified action-button style (SPEC-CHATSCREEN R4)', () => {
  test('the info-screen settings button keeps the shared action-button style; «إنشاء غرفة أخرى» is gone', async () => {
    cannedRequests = [{ decision: null }, { decision: null }];
    await mountRoomPage();
    // SPEC-FULLSCREEN §1.4: «إنشاء غرفة أخرى» is deleted from the
    // room view (creation stays on the room list).
    expect(document.body.textContent).not.toContain('إنشاء غرفة أخرى');
    await click(
      document.querySelector('button[aria-label="معلومات الغرفة"]')!
    );
    const settings = pageButtonWithText('الإعدادات');
    // The settings button reuses the shared action-button style,
    // full-width in the info screen.
    expect(settings.className).toContain('border-sky-400/40');
    expect(settings.className).toContain('bg-[#081530]');
    expect(settings.className).toContain('w-full');
    // The join-requests count badge still renders inside the panel's
    // button.
    const requests = Array.from(
      document.querySelectorAll('#room-members-panel button')
    ).find((b) => b.textContent?.includes('طلبات الدخول'))!;
    expect(requests.textContent).toContain('(2)');
    // The back button is NOT an action button — it keeps its own style.
    const back = document.querySelector(
      'button[aria-label="العودة إلى الدردشة"]'
    )!;
    expect(back.className).not.toContain('bg-[#081530]');
  });
});

describe('eye comfort: spacing + text (SPEC-CHATSCREEN R5)', () => {
  test('gap between messages grows to space-y-4', async () => {
    await mountRoomPage();
    expect(messageList().className).toContain('space-y-4');
    expect(messageList().className).not.toContain('space-y-3');
  });

  test('message body text is at least text-base on all widths', async () => {
    await mountRoomPage();
    const body = messageLi('msg_1').querySelector('p')!;
    expect(body.className).toContain('text-base');
    expect(body.className).not.toContain('text-sm');
    expect(body.className).toContain('leading-relaxed');
  });
});

describe('calm dotted messages panel (SPEC-CHATSCREEN R6)', () => {
  test('the messages area carries the new panel class, defined in index.css', async () => {
    await mountRoomPage();
    expect(messagesWrapper().className).toContain('chat-panel-dots');
    const css = readFileSync(
      new URL('../src/index.css', import.meta.url),
      'utf8'
    );
    expect(css).toContain('.chat-panel-dots');
    // VERY faint dots only: every rgba alpha in the panel class <= 0.05,
    // no photo, no strong gradient.
    const blockStart = css.indexOf('.chat-panel-dots');
    const blockEnd = css.indexOf('}', blockStart);
    const block = css.slice(blockStart, blockEnd);
    expect(block).toContain('radial-gradient');
    expect(block).not.toContain('url(');
    // Only the DOT pattern's alphas are bounded (<= 0.05); the panel
    // border is a separate, stronger rgba and is not a dot.
    const gradStart = block.indexOf('radial-gradient');
    const gradEnd = block.indexOf(';', gradStart);
    const gradient = block.slice(gradStart, gradEnd);
    const alphas = [...gradient.matchAll(/rgba\([^)]*?,\s*(0?\.\d+)\)/g)].map(
      (m) => Number(m[1])
    );
    expect(alphas.length).toBeGreaterThan(0);
    for (const a of alphas) expect(a).toBeLessThanOrEqual(0.05);
  });

  test('no photo background is added to the chat area', async () => {
    await mountRoomPage();
    // Canned messages carry no media, so any <img> in the chat section
    // would be a background/decoration image — there must be none.
    expect(chatSection().querySelector('img')).toBeNull();
    expect(messagesWrapper().getAttribute('style') ?? '').not.toContain(
      'background-image'
    );
  });

  test('the floating-bar background is gone; the composer has an in-card separator', async () => {
    await mountRoomPage();
    const form = chatSection().querySelector('form')!;
    expect(form.textContent).not.toBeNull();
    expect(form.querySelector('[class*="bg-[#030712]"]')).toBeNull();
    const separator = form.querySelector('[class*="border-sky-400/15"]');
    expect(separator).not.toBeNull();
  });
});

describe('composer in-flow clearance (SPEC-CHATSCREEN-FIX1)', () => {
  test('the last message is not hidden behind the composer: no pb-32 dead space', async () => {
    await mountRoomPage();
    const cls = messagesWrapper().className;
    expect(cls).not.toContain('pb-32');
    expect(cls).toContain('pb-2');
    expect(cls).toContain('sm:pb-4');
    // SPEC-FULLSCREEN §3.2: the flex chain owns the height now — the
    // viewport-relative max-height is gone.
    expect(cls).toContain('flex-1');
    expect(cls).toContain('min-h-0');
    expect(cls).not.toContain('max-h-[');
    expect(messagesEndDiv()).not.toBeNull();
  });

  test('the page does not reserve floating-bar clearance', async () => {
    await mountRoomPage();
    const main = document.querySelector('main')!;
    expect(main.className).not.toContain('pb-40');
    // SPEC-FULLSCREEN §3.2: no pt-8/pb-12 on the room main any more —
    // the top bar and the composer own their margins.
    expect(main.className).not.toContain('pb-12');
    expect(main.className).toContain('h-full');
  });

  test('KEEP: send still works from the moved composer', async () => {
    await mountRoomPage();
    const textarea = document.querySelector<HTMLTextAreaElement>(
      '#chat-message-text'
    )!;
    setTextareaValue(textarea, 'رسالة اختبار');
    const form = chatSection().querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(
        new dom.window.Event('submit', { bubbles: true, cancelable: true })
      );
      await sleep(20);
    });
    expect(sendCalls).toHaveLength(1);
    expect((sendCalls[0].input as Record<string, unknown>).text).toBe(
      'رسالة اختبار'
    );
  });
});
