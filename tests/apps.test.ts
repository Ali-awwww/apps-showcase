// Cycle 6 — catalog facts the build relies on: 257 (no app has
// screenshots, so the detail section stays hidden for all eight), item 6
// (scheme/webUrl inventory), and the short web label (293).
// Cycle 15, 482: the retired Rafeeq-source apps are hidden —
// the catalog is eight apps, phone-agent, sadiq-al-muslim and
// sibaq-al-maalumat are the three schemes (sibaq restored 2026-12-09),
// the market and sibaq are the two web URLs, and sibaq has both.
import { APPS_CATALOG, WEB_BUTTON_SHORT_LABEL } from '../src/data/apps';

describe('257 — screenshots section stays hidden with zero screenshots', () => {
  test('no app in the catalog declares screenshots', () => {
    for (const app of APPS_CATALOG) {
      expect(app.screenshots ?? []).toEqual([]);
    }
    expect(APPS_CATALOG.length).toBe(8);
  });
});

describe('item 6 — scheme / webUrl inventory', () => {
  test('exactly three apps declare an Android scheme', () => {
    const withScheme = APPS_CATALOG.filter((a) => a.androidScheme).map(
      (a) => a.repo
    );
    expect(withScheme).toEqual([
      'phone-agent',
      'sadiq-al-muslim',
      'sibaq-al-maalumat',
    ]);
  });

  test('exactly two apps have a live web version', () => {
    const withWeb = APPS_CATALOG.filter((a) => a.webUrl).map((a) => a.repo);
    expect(withWeb).toEqual(['abu-jrin-market', 'sibaq-al-maalumat']);
  });
  // Cycle 15, 482: the «only Sibaq has both» test was DELETED when
  // Sibaq retired (no app had both); restored 2026-12-09 Sibaq has
  // both again — the two inventory tests above pin exactly that
  // (sibaq-al-maalumat appears in both lists), so no separate
  // both-test is re-added; the AppCard comment pins the inventory
  // instead.
});

describe('293 — short web label', () => {
  test('the card row uses the short label', () => {
    expect(WEB_BUTTON_SHORT_LABEL).toBe('الويب');
  });
});
