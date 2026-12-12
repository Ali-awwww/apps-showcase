// SPEC-FULLSCREEN-1.0.0 — entering a room opens a full-screen chat
// (WhatsApp-style) with a room-info button. Render level: the REAL
// RoomPage in jsdom with the Firestore-backed services mocked at the
// module boundary (same harness pattern as room-page-layout.test.ts;
// the mount block is copied, not shared), plus unit tests for the
// App-level route helper isFullscreenChatRoute.
//
// Written RED first per slice: each describe block fails against the
// pre-change code and goes green with its slice.
import {
  afterAll,
  afterEach,
  describe,
  expect,
  mock,
  test,
} from 'bun:test';
import { JSDOM } from 'jsdom';
import { isFullscreenChatRoute } from '../src/App';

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
const settingsOpened: string[] = [];
const backRoomsCalls: string[] = [];
const removedMembers: string[] = [];

const noop = () => {};
const asyncNoop = async () => {};

// FIX ROUND (F1) — snapshots of the REAL modules, taken BEFORE the
// mocks below are registered (same pattern as room-page-layout.test.ts:
// mock.module is process-global and mock.restore() does NOT un-mock).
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
    } | null) => void,
    onError?: () => void
  ) => {
    // Special ids drive the early-return states (SPEC-FULLSCREEN §3.4):
    // 'room_missing' -> info null (not_found); 'room_broken' -> the
    // error callback; 'room_slow' -> never calls back (loading).
    if (roomId === 'room_slow') return noop;
    if (roomId === 'room_missing') {
      queueMicrotask(() => cb(null));
      return noop;
    }
    if (roomId === 'room_broken') {
      queueMicrotask(() => onError?.());
      return noop;
    }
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
// Distinct module instance (query-busted) so this file's mocks bind
// the RoomPage it renders, like the '?room-layout-mock' instance.
const { RoomPage } = await import(
  '../src/pages/RoomPage.tsx?room-fullscreen-mock'
);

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
  const mountedRoomId = (propsOverrides.roomId as string | undefined) ?? ROOM_ID;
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
        onBackRooms: () => {
          backRoomsCalls.push(mountedRoomId);
        },
        onCreateAnother: noop,
        onOpenJoinRequests: (roomId: string) => {
          joinRequestsOpened.push(roomId);
        },
        onOpenSettings: (roomId: string) => {
          settingsOpened.push(roomId);
        },
        ...propsOverrides,
      })
    );
  });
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
  cannedMembers = defaultMembers();
  cannedMessages = defaultMessages();
  cannedRequests = [];
  messagesListener = null;
  sendCalls.length = 0;
  editCalls.length = 0;
  deleteCalls.length = 0;
  joinRequestsOpened.length = 0;
  settingsOpened.length = 0;
  backRoomsCalls.length = 0;
  removedMembers.length = 0;
  scrollIntoViewCalls.length = 0;
  scrollToCalls.length = 0;
  dom.window.localStorage.clear();
});

// --- slice 1: the route helper (SPEC-FULLSCREEN §7.1) -------------------
describe('isFullscreenChatRoute (SPEC-FULLSCREEN §3.1 / §7.1)', () => {
  test('true only for a bare /room/<id> route', () => {
    expect(isFullscreenChatRoute('/room/abc')).toBe(true);
    expect(isFullscreenChatRoute('/room/room_1')).toBe(true);
    // URL-encoded id: the route state is the raw encoded segment.
    expect(isFullscreenChatRoute('/room/abc%20def')).toBe(true);
  });

  test('false for every other route', () => {
    expect(isFullscreenChatRoute('/rooms')).toBe(false);
    expect(isFullscreenChatRoute('/room/')).toBe(false);
    expect(isFullscreenChatRoute('/room/abc/settings')).toBe(false);
    expect(isFullscreenChatRoute('/')).toBe(false);
    expect(isFullscreenChatRoute('/account')).toBe(false);
    expect(isFullscreenChatRoute('/join-requests')).toBe(false);
    expect(isFullscreenChatRoute('/join-requests/abc')).toBe(false);
    expect(isFullscreenChatRoute('/room/abc/extra')).toBe(false);
    expect(isFullscreenChatRoute('/room')).toBe(false);
    expect(isFullscreenChatRoute('')).toBe(false);
  });
});

// --- slice 2: the shell hides in fullscreen mode (SPEC-FULLSCREEN §3.1 /
// §7.2) — source pins, the same pattern the routing tests use: no test
// in this repo renders the full App, so the guard is pinned at source
// level and the helper above is unit-tested.
import { readFileSync } from 'node:fs';

describe('shell hiding (SPEC-FULLSCREEN §3.1 / §7.2)', () => {
  const appSrc = readFileSync(
    new URL('../src/App.tsx', import.meta.url),
    'utf8'
  );

  test('Navbar, Footer and GeminiChatbot render only when NOT a fullscreen chat route', () => {
    expect(appSrc).toContain(
      'const isFullscreenChat = isFullscreenChatRoute(route)'
    );
    // Each of the three shell pieces is behind the same guard — exactly
    // three guarded renders, none unconditional, in the App return.
    const returnBlock = appSrc.slice(appSrc.lastIndexOf('return ('));
    const guards = [...returnBlock.matchAll(/\{\s*!isFullscreenChat && \(/g)];
    expect(guards.length).toBe(3);
    expect(returnBlock).toContain('<Navbar');
    expect(returnBlock).toContain('<Footer />');
    expect(returnBlock).toContain('<GeminiChatbot');
  });

  test('the fullscreen root is h-dvh overflow-hidden; the normal root keeps min-h-screen', () => {
    expect(appSrc).toContain('h-dvh overflow-hidden');
    expect(appSrc).toContain('min-h-screen flex flex-col');
    // The page wrapper becomes a flex column that owns the height in
    // fullscreen mode (the room column fills it, min-h-0 lets it shrink).
    expect(appSrc).toContain('flex-1 min-h-0 flex flex-col');
  });

  test('CyberBackground stays rendered in both modes', () => {
    const returnBlock = appSrc.slice(appSrc.lastIndexOf('return ('));
    expect(returnBlock).toContain('<CyberBackground />');
  });
});

// --- slice 3: the WhatsApp-style top bar + full-height flex column -----
describe('chat top bar + flex height chain (SPEC-FULLSCREEN §3.2 / §7.3 / §7.6)', () => {
  test('the top bar shows back + room name + member counts + info button; back calls onBackRooms', async () => {
    await mountRoomPage();
    const back = document.querySelector<HTMLButtonElement>(
      'button[aria-label="العودة إلى غرف الدردشة"]'
    );
    expect(back).not.toBeNull();
    const info = document.querySelector<HTMLButtonElement>(
      'button[aria-label="معلومات الغرفة"]'
    );
    expect(info).not.toBeNull();
    // Name + one status line: 5 members (canned), online count after it.
    const topBar = back!.parentElement!;
    expect(topBar.textContent).toContain('غرفة الاختبار');
    expect(topBar.textContent).toContain('5 عضو');
    expect(topBar.textContent).toContain('متواجد');
    // The old header affordances are gone from the chat view.
    expect(document.body.textContent).not.toContain('إنشاء غرفة أخرى');
    expect(
      document.querySelector('button[aria-controls="room-members-panel"]')
    ).toBeNull();
    expect(
      document.querySelector('button[aria-controls="room-share-panel"]')
    ).toBeNull();
    await click(back!);
    expect(backRoomsCalls).toEqual([ROOM_ID]);
  });

  test('the height chain is flex: main h-full, chat section flex-1, messages flex-1 min-h-0 with no computed max-h', async () => {
    await mountRoomPage();
    const main = document.querySelector('main')!;
    expect(main.className).toContain('h-full');
    expect(main.className).toContain('min-h-0');
    expect(main.className).toContain('flex flex-col');
    expect(main.className).not.toContain('pt-8');
    expect(main.className).not.toContain('pb-12');
    const chat = document.querySelector<HTMLElement>(
      'section[aria-label="المحادثة"]'
    )!;
    expect(chat.className).toContain('flex-1');
    expect(chat.className).toContain('min-h-0');
    expect(chat.className).toContain('flex flex-col');
    const list = chat.querySelector<HTMLElement>('[aria-live="polite"]')!;
    expect(list.className).toContain('flex-1');
    expect(list.className).toContain('min-h-0');
    expect(list.className).toContain('overflow-y-auto');
    expect(list.className).not.toContain('max-h-[');
    expect(list.className).not.toContain('min-h-[260px]');
    // The inner «المحادثة» title row is gone — the top bar owns the title.
    expect(chat.querySelector('h2')).toBeNull();
    expect(document.body.textContent).not.toContain('من الأقدم إلى الأحدث');
  });

  test('FIX1 preserved: the composer is the last child of the chat section, in flow, not fixed', async () => {
    await mountRoomPage();
    const chat = document.querySelector<HTMLElement>(
      'section[aria-label="المحادثة"]'
    )!;
    const form = chat.querySelector('form')!;
    expect(chat.lastElementChild).toBe(form);
    expect(form.className).not.toContain('fixed');
    expect(form.className).not.toContain('bottom-0');
    // The composer still sends.
    const textarea = document.querySelector<HTMLTextAreaElement>(
      '#chat-message-text'
    )!;
    setTextareaValue(textarea, 'رسالة من ملء الشاشة');
    await act(async () => {
      form.dispatchEvent(
        new dom.window.Event('submit', { bubbles: true, cancelable: true })
      );
      await sleep(20);
    });
    expect(sendCalls).toHaveLength(1);
    expect((sendCalls[0].input as Record<string, unknown>).text).toBe(
      'رسالة من ملء الشاشة'
    );
  });
});

// --- slice 4: the info screen (SPEC-FULLSCREEN §3.3 / §7.4 / §7.5) -----
async function openInfoScreen(): Promise<void> {
  await mountRoomPage();
  await click(
    document.querySelector('button[aria-label="معلومات الغرفة"]')!
  );
}

function infoHeading(): HTMLHeadingElement {
  const h1 = document.querySelector<HTMLHeadingElement>('h1');
  if (!h1) throw new Error('info screen h1 not rendered');
  return h1;
}

describe('info screen (SPEC-FULLSCREEN §3.3 / §7.4 / §7.5)', () => {
  test('info button opens the info screen; its back button returns to chat', async () => {
    await mountRoomPage();
    expect(document.querySelector('section[aria-label="المحادثة"]')).not.toBeNull();
    await click(
      document.querySelector('button[aria-label="معلومات الغرفة"]')!
    );
    expect(infoHeading().textContent).toContain('معلومات الغرفة');
    // The chat is gone while info is open (one screen at a time).
    expect(document.querySelector('section[aria-label="المحادثة"]')).toBeNull();
    expect(document.querySelector('#chat-message-text')).toBeNull();
    await click(
      document.querySelector('button[aria-label="العودة إلى الدردشة"]')!
    );
    expect(document.querySelector('section[aria-label="المحادثة"]')).not.toBeNull();
    expect(document.querySelector('#chat-message-text')).not.toBeNull();
  });

  test('tapping the room name opens the info screen too', async () => {
    await mountRoomPage();
    const nameBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('غرفة الاختبار')
    )!;
    await click(nameBtn);
    expect(infoHeading().textContent).toContain('معلومات الغرفة');
  });

  test('info shows identity + the three share cards + the full members list', async () => {
    await openInfoScreen();
    // Identity: name + description + one status line.
    expect(document.body.textContent).toContain('غرفة الاختبار');
    expect(document.body.textContent).toContain('وصف الغرفة');
    expect(document.body.textContent).toContain('5 عضو');
    // Share: the same three cards as before, with the code visible.
    expect(document.body.textContent).toContain('طرق مشاركة الغرفة');
    expect(document.body.textContent).toContain(ROOM_CODE);
    expect(document.body.textContent).toContain('نسخ الرمز');
    expect(document.body.textContent).toContain('تحميل الصورة');
    expect(document.body.textContent).toContain('نسخ الرابط');
    // Members: the full list, creator marked, inside the info screen.
    const panel = document.querySelector('#room-members-panel')!;
    expect(panel).not.toBeNull();
    for (const name of ['علي', 'خالد', 'سارة', 'محمد', 'ليلى']) {
      expect(panel.textContent).toContain(name);
    }
    expect(panel.textContent).toContain('منشئ الغرفة');
  });

  test('copy code / copy link really copy (stubbed clipboard); QR download is enabled', async () => {
    const copied: string[] = [];
    Object.defineProperty(dom.window.navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
      configurable: true,
    });
    await openInfoScreen();
    const copyCode = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'نسخ الرمز'
    )!;
    await click(copyCode);
    expect(copied).toContain(ROOM_CODE);
    expect(copyCode.textContent).toContain('تم نسخ الرمز');
    const copyLink = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'نسخ الرابط'
    )!;
    await click(copyLink);
    expect(copied.some((t) => t.includes(ROOM_ID))).toBe(true);
    expect(copyLink.textContent).toContain('تم نسخ الرابط');
    const qrDownload = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'تحميل الصورة'
    ) as HTMLButtonElement;
    expect(qrDownload.disabled).toBe(false);
    await click(qrDownload);
  });

  test('creator: settings button calls onOpenSettings; join-requests button calls onOpenJoinRequests', async () => {
    cannedRequests = [{ decision: null }, { decision: null }];
    await openInfoScreen();
    const settings = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'الإعدادات'
    )!;
    await click(settings);
    expect(settingsOpened).toEqual([ROOM_ID]);
    const requests = Array.from(
      document.querySelectorAll('#room-members-panel button')
    ).find((b) => b.textContent?.includes('طلبات الدخول'))!;
    expect(requests.textContent).toContain('(2)');
    await click(requests);
    expect(joinRequestsOpened).toEqual([ROOM_ID]);
  });

  test('creator: removing a member works from the info screen', async () => {
    await openInfoScreen();
    const panel = document.querySelector('#room-members-panel')!;
    const khaledRow = Array.from(panel.querySelectorAll('li')).find((li) =>
      li.textContent?.includes('خالد')
    )!;
    const removeBtn = Array.from(khaledRow.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'إخراج'
    )!;
    await click(removeBtn);
    expect(removedMembers).toEqual(['mem_2']);
  });

  test('opening/closing the info screen does not reset the draft or the messages', async () => {
    await mountRoomPage();
    const input = document.querySelector<HTMLTextAreaElement>('#chat-message-text')!;
    await act(async () => {
      setTextareaValue(input, 'مسودة لا تضيع');
    });
    await click(
      document.querySelector('button[aria-label="معلومات الغرفة"]')!
    );
    await click(
      document.querySelector('button[aria-label="العودة إلى الدردشة"]')!
    );
    expect(
      document.querySelector<HTMLTextAreaElement>('#chat-message-text')!.value
    ).toBe('مسودة لا تضيع');
    expect(document.body.textContent).toContain('أهلا بالجميع');
  });

  test('as a plain member: no settings button in the info screen', async () => {
    await mountAsMember();
    // A plain member enters through the gate — the canned backend
    // unlocks via the synced member entry; the info screen opens.
    const infoBtn = document.querySelector(
      'button[aria-label="معلومات الغرفة"]'
    );
    expect(infoBtn).not.toBeNull();
    await click(infoBtn!);
    expect(infoHeading().textContent).toContain('معلومات الغرفة');
    expect(
      Array.from(document.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'الإعدادات'
      )
    ).toBe(undefined);
  });
});

// --- slice 5: gate states + early returns in the fullscreen shell ------
describe('gate states + early returns (SPEC-FULLSCREEN §3.4 / §7.8)', () => {
  function fullscreenMain(): HTMLElement {
    const main = document.querySelector<HTMLElement>('main')!;
    expect(main.className).toContain('h-full');
    expect(main.className).toContain('min-h-0');
    expect(main.className).toContain('flex flex-col');
    return main;
  }

  test('code gate: mini top bar (back + name + locked badge) + code form, back works', async () => {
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
    fullscreenMain();
    const back = document.querySelector<HTMLButtonElement>(
      'button[aria-label="العودة إلى غرف الدردشة"]'
    );
    expect(back).not.toBeNull();
    expect(document.body.textContent).toContain('غرفة الاختبار');
    // The locked badge stays as the state indicator (SPEC-CHATSCREEN R3.1).
    expect(document.body.textContent).toContain('غرفة برمز دخول');
    expect(document.body.textContent).toContain('أدخل رمز الغرفة للدخول');
    expect(document.querySelector('#enter-room-code-input')).not.toBeNull();
    // No info button before unlock — share needs verifiedCode.
    expect(
      document.querySelector('button[aria-label="معلومات الغرفة"]')
    ).toBeNull();
    await click(back!);
    expect(backRoomsCalls).toEqual([ROOM_ID]);
  });

  test('loading state renders in the fullscreen shell with a working back button', async () => {
    await mountRoomPage({
      roomId: 'room_slow',
      initialRoom: null,
      userRooms: [],
    });
    fullscreenMain();
    expect(document.body.textContent).toContain('جاري تحميل بيانات الغرفة');
    const back = document.querySelector<HTMLButtonElement>(
      'button[aria-label="العودة إلى غرف الدردشة"]'
    );
    expect(back).not.toBeNull();
    await click(back!);
    expect(backRoomsCalls).toEqual(['room_slow']);
  });

  test('room not found renders in the fullscreen shell with a working back button', async () => {
    await mountRoomPage({
      roomId: 'room_missing',
      initialRoom: null,
      userRooms: [],
    });
    fullscreenMain();
    expect(document.body.textContent).toContain('الغرفة غير موجودة');
    expect(document.body.textContent).toContain('إنشاء غرفة جديدة');
    const back = document.querySelector<HTMLButtonElement>(
      'button[aria-label="العودة إلى غرف الدردشة"]'
    );
    expect(back).not.toBeNull();
    await click(back!);
    expect(backRoomsCalls).toEqual(['room_missing']);
  });

  test('load error renders in the fullscreen shell with a working back button', async () => {
    await mountRoomPage({
      roomId: 'room_broken',
      initialRoom: null,
      userRooms: [],
    });
    fullscreenMain();
    expect(document.body.textContent).toContain('تعذر تحميل بيانات الغرفة');
    const back = document.querySelector<HTMLButtonElement>(
      'button[aria-label="العودة إلى غرف الدردشة"]'
    );
    expect(back).not.toBeNull();
    await click(back!);
    expect(backRoomsCalls).toEqual(['room_broken']);
  });
});
