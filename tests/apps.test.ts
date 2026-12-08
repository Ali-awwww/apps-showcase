// Cycle 6 — catalog facts the build relies on: 257 (no app has
// screenshots, so the detail section stays hidden for all seven), item 6
// (scheme/webUrl inventory), and the short web label (293).
// Cycle 15, 482: the retired Rafeeq-source apps are hidden —
// the catalog is seven apps, phone-agent and sadiq-al-muslim are the
// two schemes (sadiq restored 2026-12-09), the market is the only web
// URL, and no app has both.
import { APPS_CATALOG, WEB_BUTTON_SHORT_LABEL } from '../src/data/apps';

describe('257 — screenshots section stays hidden with zero screenshots', () => {
  test('no app in the catalog declares screenshots', () => {
    for (const app of APPS_CATALOG) {
      expect(app.screenshots ?? []).toEqual([]);
    }
    expect(APPS_CATALOG.length).toBe(7);
  });
});

describe('item 6 — scheme / webUrl inventory', () => {
  test('exactly two apps declare an Android scheme', () => {
    const withScheme = APPS_CATALOG.filter((a) => a.androidScheme).map(
      (a) => a.repo
    );
    expect(withScheme).toEqual(['phone-agent', 'sadiq-al-muslim']);
  });

  test('exactly one app has a live web version', () => {
    const withWeb = APPS_CATALOG.filter((a) => a.webUrl).map((a) => a.repo);
    expect(withWeb).toEqual(['abu-jrin-market']);
  });
  // Cycle 15, 482: the «only Sibaq has both» test is DELETED — no app
  // has both anymore (Sibaq is retired); the AppCard comment pins the
  // new inventory instead.
});

describe('293 — short web label', () => {
  test('the card row uses the short label', () => {
    expect(WEB_BUTTON_SHORT_LABEL).toBe('الويب');
  });
});
