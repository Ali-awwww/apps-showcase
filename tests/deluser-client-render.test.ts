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
        roomsTotal: 0,
      },
      {
        uid: 'uid2',
        username: 'bob',
        usernameLower: 'bob',
        displayName: 'Bob',
        isDeveloper: false,
        status: 'active',
        createdAt: null,
        // 1 room shown of a true total of 3 (capped list → "+N more").
        rooms: [{ roomId: 'room1', roomName: 'Room One', role: 'creator' }],
        roomsTotal: 3,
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
        roomsTotal: 0,
      },
    ],
    logs: [],
    truncated: false,
  };
}

const dashboardCalls: unknown[][] = [];
const deleteCalls: Array<{ targetUser: { uid: string } }> = [];
let failNextDashboardLoad = false;
let hangNextDashboardLoad = false;

type DeleteImpl = (input: {
  targetUser: { uid: string };
}) => Promise<unknown>;
const defaultDeleteImpl: DeleteImpl = async (input) => ({
  uid: input.targetUser.uid,
  username: 'bob',
  counts: {},
  authDeleted: true,
  logId: 'log1',
});
let deleteImpl: DeleteImpl = defaultDeleteImpl;
let statusImpl: (input: unknown) => Promise<unknown> = async () => {};

// Snapshots of the REAL module, taken BEFORE the mock is registered
// (same fix-round pattern as chat-screen-comfort.test.ts).
const realDeveloper: Record<string, unknown> = {
  ...(await import('../src/services/developer')),
};

// The real error class, for the 409 notice test.
const DeveloperDeleteUserBlockedError = realDeveloper.DeveloperDeleteUserBlockedError as new (
  message: string,
  rooms: Array<{ id: string; name: string }>
) => Error;

mock.module('../src/services/developer', () => ({
  ...realDeveloper,
  fetchDeveloperDashboardData: async (...args: unknown[]) => {
    dashboardCalls.push(args);
    if (hangNextDashboardLoad) {
      return new Promise<never>(() => {});
    }
    if (failNextDashboardLoad) {
      failNextDashboardLoad = false;
      throw new Error('network down');
    }
    return cannedDashboard();
  },
  developerDeleteUser: async (input: { targetUser: { uid: string } }) => {
    deleteCalls.push(input);
    return deleteImpl(input);
  },
  developerSetAccountStatus: async (input: unknown) => statusImpl(input),
}));

const { act, createElement } = await import('react');
const { ApiError } = await import('../src/services/apiClient');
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
  deleteImpl = defaultDeleteImpl;
  statusImpl = async () => {};
  failNextDashboardLoad = false;
  hangNextDashboardLoad = false;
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
    // Two «إلغاء»: the flipped delete toggle + the confirm-box cancel.
    expect(buttonsWithText('إلغاء')).toHaveLength(2);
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

  test('rooms render: true count + name chip + role badge; empty state when none', async () => {
    await mountDeveloperPage();
    await openAccountsTab();
    // bob: 1 room shown of a true total of 3.
    expect(document.body.textContent).toContain('الغرف التي فيها (3):');
    expect(document.body.textContent).toContain('Room One');
    expect(document.body.textContent).toContain('منشئ');
    expect(document.body.textContent).toContain('+2 غرف أخرى');
    // carol (and the developer row) are genuinely in no room.
    expect(document.body.textContent).toContain('لا ينتمي إلى أي غرفة حالياً.');
  });

  test('first tap flips the toggle to «إلغاء» and opens the confirm with the new wording', async () => {
    await mountDeveloperPage();
    await openAccountsTab();
    await click(buttonsWithText('حذف الحساب')[0]);
    // The toggle itself visibly changed.
    expect(buttonsWithText('حذف الحساب')).toHaveLength(1);
    expect(buttonsWithText('إلغاء')).toHaveLength(2);
    expect(document.body.textContent).toContain('تأكيد الحذف النهائي');
    // The promise lists messages, and the live room count.
    expect(document.body.textContent).toContain('ورسائله');
    expect(document.body.textContent).toContain('وهو عضو في 3 غرفة');
    expect(deleteCalls).toHaveLength(0);
  });

  test('busyKey regression: while another action runs, the confirm button is disabled and no delete fires', async () => {
    await mountDeveloperPage();
    await openAccountsTab();
    // Open bob's confirm first.
    await click(buttonsWithText('حذف الحساب')[0]);
    expect(buttonsWithText('تأكيد الحذف')).toHaveLength(1);
    // Start carol's suspend and leave it hanging: another busyKey.
    let resolveSuspend!: () => void;
    statusImpl = () =>
      new Promise<void>((resolve) => {
        resolveSuspend = resolve;
      });
    await click(buttonsWithText('إعادة تفعيل الحساب')[0]);
    await act(async () => {
      await sleep(0);
    });
    const confirm = buttonsWithText('تأكيد الحذف')[0];
    expect(confirm.disabled).toBe(true);
    // A tap on the disabled button issues no request and leaves the
    // confirm open (the old silent no-op is impossible).
    await click(confirm);
    expect(deleteCalls).toHaveLength(0);
    expect(buttonsWithText('تأكيد الحذف')).toHaveLength(1);
    await act(async () => {
      resolveSuspend();
      await sleep(10);
    });
  });

  test('error notices: every failure names its reason', async () => {
    await mountDeveloperPage();
    await openAccountsTab();
    const cases: Array<{ throwImpl: () => never; contains: string[] }> = [
      {
        throwImpl: () => {
          throw new Error('خدمة حذف حسابات الدخول غير مهيأة حالياً.');
        },
        contains: ['خدمة حذف حسابات الدخول غير مهيأة حالياً.'],
      },
      {
        throwImpl: () => {
          throw new DeveloperDeleteUserBlockedError(
            'لا يمكن حذف هذا الحساب لأنه منشئ الغرف التالية: «Room One». احذف هذه الغرف أولاً ثم أعد المحاولة.',
            [{ id: 'room1', name: 'Room One' }]
          );
        },
        contains: ['Room One', 'احذف هذه الغرف أولاً'],
      },
      {
        throwImpl: () => {
          throw new Error('الحساب غير موجود.');
        },
        contains: ['الحساب غير موجود.'],
      },
      {
        throwImpl: () => {
          throw new Error(
            'تم حذف بيانات الحساب من قاعدة البيانات، لكن تعذّر حذف حساب الدخول (Firebase Auth). أعد المحاولة لحذف حساب الدخول.'
          );
        },
        contains: ['أعد المحاولة لحذف حساب الدخول'],
      },
    ];
    for (const c of cases) {
      deleteImpl = async () => c.throwImpl();
      await click(buttonsWithText('حذف الحساب')[0]);
      await click(buttonsWithText('تأكيد الحذف')[0]);
      await act(async () => {
        await sleep(20);
      });
      for (const s of c.contains) {
        expect(document.body.textContent).toContain(s);
      }
      // The confirm stays open after a failure (retryable); close it
      // via the toggle before the next case.
      await click(buttonsWithText('إلغاء')[0]);
    }
    expect(deleteCalls).toHaveLength(4);
  });

  test('success with a failed refresh still reports success and asks for a reload', async () => {
    await mountDeveloperPage();
    await openAccountsTab();
    failNextDashboardLoad = true;
    await click(buttonsWithText('حذف الحساب')[0]);
    await click(buttonsWithText('تأكيد الحذف')[0]);
    await act(async () => {
      await sleep(20);
    });
    expect(deleteCalls).toHaveLength(1);
    expect(document.body.textContent).toContain('تم حذف حساب @bob نهائياً');
    expect(document.body.textContent).toContain(
      'أعد تحميل الصفحة لرؤية القائمة المحدّثة.'
    );
  });

  // SPEC-DELUSER-FIX2 §6 tests 4–6 (RED on HEAD 8aa2159).
  test('4. failure notice is inline inside the acted-on account card and scrolled into view', async () => {
    // jsdom has no scrollIntoView: stub it so the test can observe
    // which element the page scrolled to.
    const elProto = (globalThis as any).Element.prototype;
    elProto.scrollIntoView = function (this: any) {
      this.__scrolledIntoView = true;
    };
    deleteImpl = async () => {
      throw new Error('خدمة حذف حسابات الدخول غير مهيأة حالياً.');
    };
    await mountDeveloperPage();
    await openAccountsTab();
    await click(buttonsWithText('حذف الحساب')[0]);
    await click(buttonsWithText('تأكيد الحذف')[0]);
    await act(async () => {
      await sleep(20);
    });
    // The error text must live INSIDE bob's card subtree, not only in
    // the page-level banner at the top.
    const bobRow = Array.from(document.querySelectorAll('li')).find((li) =>
      li.textContent?.includes('@bob')
    )!;
    const inline = bobRow.querySelector('[data-user-notice="uid2"]');
    expect(inline).not.toBeNull();
    expect(inline!.textContent).toContain(
      'خدمة حذف حسابات الدخول غير مهيأة حالياً.'
    );
    // The page scrolled the inline notice into view.
    expect((inline as any).__scrolledIntoView).toBe(true);
    // The page-level banner stays as a secondary copy.
    expect(document.body.textContent).toContain(
      'خدمة حذف حسابات الدخول غير مهيأة حالياً.'
    );
    delete elProto.scrollIntoView;
  });

  test('5. success notice does not wait for a hung dashboard refresh', async () => {
    await mountDeveloperPage();
    await openAccountsTab();
    // Hang only the post-delete refresh: the mount load above must
    // complete so the accounts list renders.
    hangNextDashboardLoad = true;
    await click(buttonsWithText('حذف الحساب')[0]);
    await click(buttonsWithText('تأكيد الحذف')[0]);
    await act(async () => {
      await sleep(50);
    });
    // The DELETE resolved: the success notice is already visible even
    // though the refresh never returns.
    expect(document.body.textContent).toContain('تم حذف حساب @bob نهائياً');
    // The confirm closed and the button re-enabled (busyKey cleared).
    expect(buttonsWithText('تأكيد الحذف')).toHaveLength(0);
    const deleteButtons = buttonsWithText('حذف الحساب');
    expect(deleteButtons).toHaveLength(2);
    expect(deleteButtons.every((b) => !b.disabled)).toBe(true);
  });

  test('6. after a timeout error the confirm stays open, enabled, and a re-tap retries the delete', async () => {
    let calls = 0;
    deleteImpl = async (input) => {
      calls += 1;
      if (calls === 1) {
        throw new ApiError(
          0,
          'انتهت مهلة الاتصال. تحقق من الاتصال وأعد المحاولة.',
          undefined,
          'timeout'
        );
      }
      return defaultDeleteImpl(input);
    };
    await mountDeveloperPage();
    await openAccountsTab();
    await click(buttonsWithText('حذف الحساب')[0]);
    await click(buttonsWithText('تأكيد الحذف')[0]);
    await act(async () => {
      await sleep(20);
    });
    // The timeout notice says the delete may or may not have happened.
    expect(document.body.textContent).toContain('انتهت مهلة الاتصال');
    expect(document.body.textContent).toContain('قد يكون الحذف تم أو لم يتم');
    expect(document.body.textContent).toContain('أعد المحاولة');
    // The confirm is still open and its button is enabled for retry.
    expect(buttonsWithText('تأكيد الحذف')).toHaveLength(1);
    expect(buttonsWithText('تأكيد الحذف')[0].disabled).toBe(false);
    // One-tap retry: the second tap fires a new DELETE and succeeds.
    await click(buttonsWithText('تأكيد الحذف')[0]);
    await act(async () => {
      await sleep(20);
    });
    expect(deleteCalls).toHaveLength(2);
    expect(document.body.textContent).toContain('تم حذف حساب @bob نهائياً');
  });
});
