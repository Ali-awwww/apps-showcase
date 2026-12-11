// SPEC-DELUSER-1.0.0 §7.3 — render assertions: the accounts tab shows a
// «حذف الحساب» button on ordinary rows and NO delete button on the
// developer row or the caller's own row; clicking it opens the inline
// confirm box; confirming calls the delete and reloads the list.
// The developer service is mocked at the module boundary (same
// mock.module pattern as tests/chat-screen-comfort.test.ts); the real
// DeveloperPage renders in jsdom.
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// --- mutable canned backend -------------------------------------------
const DEV_UID = 'uid9';

function cannedDashboard() {
  return {
    stats: { totalRooms: 0, totalAccounts: 3, totalMessages: 0 },
    rooms: [],
    accounts: [
      {
        uid: DEV_UID,
        username: 'dev',
        usernameLower: 'dev',
        displayName: 'المطور',
        isDeveloper: true,
        status: 'active',
        createdAt: null,
        rooms: [],
      },
      {
        uid: 'uid2',
        username: 'bob',
        usernameLower: 'bob',
        displayName: 'Bob',
        isDeveloper: false,
        status: 'active',
        createdAt: null,
        rooms: [],
      },
      {
        uid: 'uid3',
        username: 'carol',
        usernameLower: 'carol',
        displayName: 'Carol',
        isDeveloper: false,
        status: 'suspended',
        createdAt: null,
        rooms: [],
      },
    ],
    logs: [],
    truncated: false,
  };
}

const dashboardCalls: unknown[][] = [];
const deleteCalls: Array<{ targetUser: { uid: string } }> = [];

// Snapshots of the REAL module, taken BEFORE the mock is registered
// (same fix-round pattern as chat-screen-comfort.test.ts).
const realDeveloper: Record<string, unknown> = {
  ...(await import('../src/services/developer')),
};

mock.module('../src/services/developer', () => ({
  ...realDeveloper,
  fetchDeveloperDashboardData: async (...args: unknown[]) => {
    dashboardCalls.push(args);
    return cannedDashboard();
  },
  developerDeleteUser: async (input: { targetUser: { uid: string } }) => {
    deleteCalls.push(input);
    return {
      uid: input.targetUser.uid,
      username: 'bob',
      counts: {},
      authDeleted: true,
      logId: 'log1',
    };
  },
}));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { DeveloperPage } = await import('../src/pages/DeveloperPage');

function restoreRealModules() {
  mock.module('../src/services/developer', () => realDeveloper);
}

afterAll(() => {
  restoreRealModules();
});

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLDivElement | null = null;

const authSession: any = {
  authReady: true,
  user: { uid: DEV_UID, displayName: 'المطور' },
  profile: {
    uid: DEV_UID,
    username: 'dev',
    usernameLower: 'dev',
    displayName: 'المطور',
    isDeveloper: true,
    status: 'active',
    createdAt: null,
    updatedAt: null,
  },
};

async function mountDeveloperPage() {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      createElement(DeveloperPage, {
        authSession,
        onBackRooms: () => {},
        onBackHome: () => {},
      })
    );
  });
  await act(async () => {
    await sleep(20);
  });
}

async function openAccountsTab() {
  const tab = Array.from(document.querySelectorAll('button')).find((b) =>
    b.textContent?.includes('الحسابات')
  )!;
  await act(async () => {
    tab.click();
    await sleep(0);
  });
}

function buttonsWithText(text: string): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll('button')).filter(
    (b) => b.textContent?.trim() === text
  ) as HTMLButtonElement[];
}

function click(el: Element): Promise<void> {
  return act(async () => {
    (el as HTMLElement).click();
    await sleep(0);
  });
}

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  container?.remove();
  container = null;
  dashboardCalls.length = 0;
  deleteCalls.length = 0;
  dom.window.localStorage.clear();
});

describe('delete button render (SPEC-DELUSER §6.2)', () => {
  test('ordinary rows have «حذف الحساب»; the developer row has none; suspend stays', async () => {
    await mountDeveloperPage();
    await openAccountsTab();
    // bob (active) + carol (suspended, deletable) — the developer row
    // (uid9, the caller) has no delete button.
    expect(buttonsWithText('حذف الحساب')).toHaveLength(2);
    const devRow = Array.from(document.querySelectorAll('li')).find((li) =>
      li.textContent?.includes('@dev')
    )!;
    expect(
      Array.from(devRow.querySelectorAll('button')).some(
        (b) => b.textContent?.trim() === 'حذف الحساب'
      )
    ).toBe(false);
    // Suspend/reactivate untouched on the same rows.
    expect(buttonsWithText('إيقاف الحساب')).toHaveLength(1);
    expect(buttonsWithText('إعادة تفعيل الحساب')).toHaveLength(1);
  });

  test('clicking delete opens the inline confirm box with the pinned strings', async () => {
    await mountDeveloperPage();
    await openAccountsTab();
    await click(buttonsWithText('حذف الحساب')[0]);
    expect(document.body.textContent).toContain('@bob');
    expect(document.body.textContent).toContain('نهائياً');
    expect(document.body.textContent).toContain('لا يمكن التراجع');
    expect(buttonsWithText('تأكيد الحذف')).toHaveLength(1);
    expect(buttonsWithText('إلغاء')).toHaveLength(1);
    expect(deleteCalls).toHaveLength(0);
  });

  test('confirming calls the delete for that account and reloads the list', async () => {
    await mountDeveloperPage();
    await openAccountsTab();
    const loadsBefore = dashboardCalls.length;
    await click(buttonsWithText('حذف الحساب')[0]);
    await click(buttonsWithText('تأكيد الحذف')[0]);
    await act(async () => {
      await sleep(20);
    });
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0].targetUser.uid).toBe('uid2');
    expect(dashboardCalls.length).toBeGreaterThan(loadsBefore);
    expect(document.body.textContent).toContain('تم حذف حساب @bob نهائياً');
  });

  test('cancel closes the confirm box without deleting', async () => {
    await mountDeveloperPage();
    await openAccountsTab();
    await click(buttonsWithText('حذف الحساب')[0]);
    expect(buttonsWithText('تأكيد الحذف')).toHaveLength(1);
    await click(buttonsWithText('إلغاء')[0]);
    expect(buttonsWithText('تأكيد الحذف')).toHaveLength(0);
    expect(deleteCalls).toHaveLength(0);
  });
});
