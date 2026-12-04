// Cycle 23, 546 — share URLs are built from the ROOT, not from the
// current pathname (src/lib/share.ts used to build the base from
// `${origin}${pathname}`, and the pathname never changes inside the
// SPA, so it stayed the entry pathname: a platform share from a
// session that entered via /app/phone-agent produced
// `…/app/phone-agent` (no hash) — the recipient opened the detail
// page, not home; an app share from a session that entered via
// /app/AW produced `…/app/AW#/app/phone-agent` — right destination,
// stale confusing pathname; a platform share from /new produced
// `…/new` — the recipient opened «ما الجديد», not home).
//
// These tests shim window.location ({ origin, pathname }) — no DOM,
// no render — in the style of tests/pathname-routing.test.ts.
import { buildAppShareUrl, buildPlatformShareUrl } from '../src/lib/share';

const ORIGIN = 'https://apps-showcase.pages.dev';

function setPath(pathname: string): void {
  (globalThis as unknown as { window: unknown }).window = {
    location: { origin: ORIGIN, pathname },
  };
}

describe('546 — share URLs are built from the root (share.ts)', () => {
  test('platform share from a deep-link pathname → the root (no stale path)', () => {
    setPath('/app/phone-agent');
    expect(buildPlatformShareUrl()).toBe(`${ORIGIN}/`);
    setPath('/new');
    expect(buildPlatformShareUrl()).toBe(`${ORIGIN}/`);
    setPath('/app/AW');
    expect(buildPlatformShareUrl()).toBe(`${ORIGIN}/`);
  });

  test('app share from a deep-link pathname → root + canonical hash (no stale path)', () => {
    setPath('/app/AW');
    expect(buildAppShareUrl('phone-agent')).toBe(
      `${ORIGIN}/#/app/phone-agent`
    );
    setPath('/new');
    expect(buildAppShareUrl('phone-agent')).toBe(
      `${ORIGIN}/#/app/phone-agent`
    );
    setPath('/app/phone-agent');
    expect(buildAppShareUrl('AW')).toBe(`${ORIGIN}/#/app/AW`);
  });

  test('root-entry controls are unchanged', () => {
    setPath('/');
    expect(buildPlatformShareUrl()).toBe(`${ORIGIN}/`);
    expect(buildAppShareUrl('phone-agent')).toBe(
      `${ORIGIN}/#/app/phone-agent`
    );
  });

  test('the slug encoding is unchanged (callers pass the clean route slug)', () => {
    // buildAppShareUrl still encodeURIComponent's its argument: a
    // raw repo name with a leading '-' keeps its %2D, exactly as
    // before — the fix is the BASE, not the encoding.
    setPath('/app/phone-agent');
    expect(buildAppShareUrl('-AW')).toBe(`${ORIGIN}/#/app/-AW`);
    expect(buildAppShareUrl('phone-agent')).toBe(
      `${ORIGIN}/#/app/phone-agent`
    );
  });
});
