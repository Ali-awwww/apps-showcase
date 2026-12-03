// Cycle 6 — catalog facts the build relies on: 257 (no app has
// screenshots, so the detail section stays hidden for all nine), item 6
// (scheme/webUrl inventory), and the short web label (293).
import { APPS_CATALOG, WEB_BUTTON_SHORT_LABEL } from '../src/data/apps';

describe('257 — screenshots section stays hidden with zero screenshots', () => {
  test('no app in the catalog declares screenshots', () => {
    for (const app of APPS_CATALOG) {
      expect(app.screenshots ?? []).toEqual([]);
    }
    expect(APPS_CATALOG.length).toBe(9);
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

  test('only Sibaq has both a scheme and a web URL', () => {
    const both = APPS_CATALOG.filter(
      (a) => a.androidScheme && a.webUrl
    ).map((a) => a.repo);
    expect(both).toEqual(['sibaq-al-maalumat']);
  });
});

describe('293 — short web label', () => {
  test('the card row uses the short label', () => {
    expect(WEB_BUTTON_SHORT_LABEL).toBe('الويب');
  });
});
