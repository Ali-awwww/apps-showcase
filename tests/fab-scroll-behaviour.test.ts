// Item 324 (cycle 8): the floating «اسأل المساعد» button used to stay
// hidden after any downward scroll until the user scrolled back UP — at
// the bottom of a long page it was unreachable, not just hidden. The
// cycle-8 fix re-shows it 400ms after scrolling stops. The old test in
// chatbot-minimise.test.ts pins that fix by SOURCE-STRING matching only
// (it checks the setTimeout/clearTimeout strings exist) — it never
// simulates a scroll.
//
// This file is the behavioural proof: it renders the REAL component in
// jsdom, dispatches real window scroll events at real scroll positions,
// waits real time, and asserts the FAB's classes AND that a click on it
// actually opens the chat window. Contract (spec §5.1):
//   - hidden while scrolling down (past 80px);
//   - clickable again after scrolling stops (<= ~400ms + transition) at
//     ANY scroll position, including the bottom of a long page;
//   - visible at the top.
//
// Notes on what jsdom can and cannot prove:
//   - jsdom has no layout and no hit-testing: el.click() would reach the
//     button even with `pointer-events-none` in its class list. So
//     "not clickable while hidden" is asserted via the class gate
//     (`pointer-events-none` + `opacity-0`), which is what blocks
//     hit-testing in a real browser; "clickable again" is asserted by
//     the class gate lifting AND a real click opening the dialog.
//   - jsdom's window.scrollTo is unimplemented, so scroll position is
//     driven by a scrollY getter + a dispatched 'scroll' event —
//     exactly what the component's handler reads.
//   - Real timers are used (not fake ones): the 400ms delay is the
//     behaviour under test, and a real wait keeps React's act() honest.
import { JSDOM } from 'jsdom';

// --- jsdom globals, installed BEFORE React / the component load --------
const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
});

let currentScrollY = 0;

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

// jsdom does not implement Element.scrollIntoView (called when the chat
// window opens) — stub it; it is irrelevant to the FAB contract.
(
  dom.window.Element.prototype as unknown as Record<string, unknown>
).scrollIntoView = () => {};
// the position through a getter the test controls.
Object.defineProperty(dom.window, 'scrollY', {
  configurable: true,
  get: () => currentScrollY,
});

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { GeminiChatbot } = await import('../src/components/GeminiChatbot');

// --- helpers -------------------------------------------------------------
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const FAB_LABEL = 'افتح نافذة مساعد المنصة';

function fab(): HTMLButtonElement {
  const el = document.querySelector<HTMLButtonElement>(
    `button[aria-label="${FAB_LABEL}"]`
  );
  if (!el) throw new Error('FAB not rendered (closed state expected)');
  return el;
}

function fabIsHidden(): boolean {
  const cls = fab().className;
  return (
    cls.includes('pointer-events-none') &&
    cls.includes('opacity-0') &&
    cls.includes('translate-y-24')
  );
}

function fabIsShown(): boolean {
  const cls = fab().className;
  return (
    !cls.includes('pointer-events-none') &&
    cls.includes('opacity-100') &&
    cls.includes('translate-y-0')
  );
}

async function scrollToY(y: number): Promise<void> {
  await act(async () => {
    currentScrollY = y;
    dom.window.dispatchEvent(new dom.window.Event('scroll'));
  });
}

// Wait out the 400ms re-show timer (plus margin) inside act() so the
// setFabHidden(false) it fires is flushed before we assert.
async function waitForReshow(ms = 500): Promise<void> {
  await act(async () => {
    await sleep(ms);
  });
}

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLDivElement | null = null;

async function mountChatbot(): Promise<void> {
  currentScrollY = 0;
  dom.window.localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      createElement(GeminiChatbot, {
        releases: {},
        readmes: {},
        route: '/',
      })
    );
  });
}

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = null;
  container?.remove();
  container = null;
  currentScrollY = 0;
});

describe('FAB scroll behaviour (item 324 — behavioural)', () => {
  test('FAB is visible and clickable at the top before any scrolling', async () => {
    await mountChatbot();
    expect(fabIsShown()).toBe(true);
    await act(async () => {
      fab().click();
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  test('FAB hides while scrolling down past 80px', async () => {
    await mountChatbot();
    await scrollToY(500);
    expect(fabIsHidden()).toBe(true);
    // The class gate is what blocks hit-testing in a real browser:
    // pointer-events-none must be present while hidden.
    expect(fab().className.includes('pointer-events-none')).toBe(true);
  });

  test('FAB comes back after scrolling stops mid-page and is clickable', async () => {
    await mountChatbot();
    await scrollToY(500);
    expect(fabIsHidden()).toBe(true);
    await waitForReshow();
    expect(fabIsShown()).toBe(true);
    await act(async () => {
      fab().click();
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  test('FAB comes back after scrolling stops at the BOTTOM of a long page and is clickable (324 core case)', async () => {
    await mountChatbot();
    // A long detail page: scroll down in steps to the bottom.
    await scrollToY(1200);
    await scrollToY(2600);
    await scrollToY(5000);
    expect(fabIsHidden()).toBe(true);
    await waitForReshow();
    // Still at the bottom (y=5000, never scrolled back up) — the
    // pre-cycle-8 behaviour left it hidden here forever.
    expect(currentScrollY).toBe(5000);
    expect(fabIsShown()).toBe(true);
    await act(async () => {
      fab().click();
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  test('FAB shows immediately on scrolling up, without waiting for the timer', async () => {
    await mountChatbot();
    await scrollToY(500);
    expect(fabIsHidden()).toBe(true);
    await scrollToY(200);
    expect(fabIsShown()).toBe(true);
  });

  test('continuous scrolling keeps the FAB hidden until 400ms after the LAST scroll event', async () => {
    await mountChatbot();
    await scrollToY(500);
    expect(fabIsHidden()).toBe(true);
    // 250ms in — before the 400ms timer — scroll further down.
    await act(async () => {
      await sleep(250);
    });
    await scrollToY(900);
    // 250ms after the second scroll: the first timer must have been
    // cleared and re-armed, so the FAB is still hidden.
    await act(async () => {
      await sleep(250);
    });
    expect(fabIsHidden()).toBe(true);
    await waitForReshow();
    expect(fabIsShown()).toBe(true);
  });

  test('a scroll event with no movement (e.g. at the bottom) does not hide the FAB', async () => {
    await mountChatbot();
    await scrollToY(5000);
    await waitForReshow();
    expect(fabIsShown()).toBe(true);
    // Same y again — y > lastY is false, so no hide and no timer.
    await scrollToY(5000);
    expect(fabIsShown()).toBe(true);
  });

  test('small scrolls at the top (y <= 80) never hide the FAB', async () => {
    await mountChatbot();
    await scrollToY(40);
    expect(fabIsShown()).toBe(true);
    await scrollToY(80);
    expect(fabIsShown()).toBe(true);
  });

  test('minimised chat: FAB hides on scroll down, returns after stopping, and reopens the window', async () => {
    await mountChatbot();
    await act(async () => {
      fab().click();
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    // Minimise: the reopen button must come back visible (the
    // minimise handler clears the scroll-hide flag).
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="تصغير نافذة المساعد"]'
        )!
        .click();
    });
    const reopenFab = () =>
      document.querySelector<HTMLButtonElement>(
        'button[aria-label="إعادة فتح نافذة المساعد"]'
      )!;
    expect(reopenFab().className.includes('pointer-events-none')).toBe(false);
    await scrollToY(500);
    expect(reopenFab().className.includes('pointer-events-none')).toBe(true);
    await waitForReshow();
    expect(reopenFab().className.includes('pointer-events-none')).toBe(false);
    await act(async () => {
      reopenFab().click();
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });

  test('closing the open window returns a visible FAB', async () => {
    await mountChatbot();
    await act(async () => {
      fab().click();
    });
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="إغلاق نافذة المساعد"]'
        )!
        .click();
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(fabIsShown()).toBe(true);
  });
});
