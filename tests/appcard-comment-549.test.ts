// Cycle 35, item 549 (LOW) — a stale comment in AppCard.tsx named the
// retired apps sadiq and sibaq as if they were still live apps with a
// custom scheme («Only for apps that declare a custom scheme
// (phone-agent, sadiq, sibaq)»). In reality only phone-agent has a live
// androidScheme (src/data/apps.ts:20); the detail-page twin was already
// fixed in cycle 25 (item 264) to «only: phone-agent». These tests pin
// the fix: the AppCard comment names the live scheme apps, the stale
// enumeration is gone, the detail-page twin stays fixed, and the
// catalog ground truth still holds. Restored 2026-12-09: sadiq-al-muslim
// is live again with its own scheme, and sibaq-al-maalumat is live
// again too («سباق المعلومات اعد اظهاره», Ali 2026-12-07), so the
// inventory is three apps now (phone-agent, sadiq-al-muslim,
// sibaq-al-maalumat) — no retired name left in it.
// Written RED-first: every assertion below fails on the cycle-34 base
// (the stale tuple is still in AppCard.tsx:602 there) and passes only
// after the one-line comment fix lands.
import { readFileSync } from 'node:fs';
import { APPS_CATALOG } from '../src/data/apps';

const APPCARD_SOURCE = readFileSync(
  new URL('../src/components/AppCard.tsx', import.meta.url),
  'utf8'
);
const DETAIL_SOURCE = readFileSync(
  new URL('../src/pages/AppDetailPage.tsx', import.meta.url),
  'utf8'
);

// The «custom scheme» comment block in AppCard.tsx (the one that used
// to carry the stale enumeration). Scoped to the block itself — the
// file legitimately mentions sadiq/sibaq elsewhere, in historical
// measurement comments (RESEARCH-35 §6), which are out of scope.
function customSchemeComment(): string {
  const anchor = APPCARD_SOURCE.indexOf('custom scheme');
  expect(anchor).toBeGreaterThan(-1);
  const open = APPCARD_SOURCE.lastIndexOf('/*', anchor);
  const close = APPCARD_SOURCE.indexOf('*/', anchor);
  expect(open).toBeGreaterThan(-1);
  expect(close).toBeGreaterThan(open);
  return APPCARD_SOURCE.slice(open, close + 2);
}

describe('549 — the AppCard custom-scheme comment names only live apps', () => {
  test('the stale enumeration (phone-agent, sadiq, sibaq) is gone', () => {
    expect(APPCARD_SOURCE.includes('(phone-agent, sadiq, sibaq)')).toBe(
      false
    );
  });

  test('the comment names the three live scheme apps — no retired name inside it', () => {
    const comment = customSchemeComment();
    expect(comment.includes('phone-agent')).toBe(true);
    expect(comment.includes('sadiq-al-muslim')).toBe(true);
    expect(comment.includes('sibaq-al-maalumat')).toBe(true);
    expect(comment.includes('muslim-assistant')).toBe(false);
    expect(comment.includes('adhan-reminder')).toBe(false);
    expect(
      comment.includes('(phone-agent, sadiq-al-muslim, sibaq-al-maalumat)')
    ).toBe(true);
  });

  test('the detail-page twin stays fixed (only: phone-agent, sadiq-al-muslim, sibaq-al-maalumat)', () => {
    expect(
      DETAIL_SOURCE.includes('only: phone-agent, sadiq-al-muslim, sibaq-al-maalumat')
    ).toBe(true);
  });

  test('ground truth: phone-agent, sadiq-al-muslim and sibaq-al-maalumat declare a scheme', () => {
    const withScheme = APPS_CATALOG.filter((a) => a.androidScheme).map(
      (a) => a.repo
    );
    expect(withScheme).toEqual([
      'phone-agent',
      'sadiq-al-muslim',
      'sibaq-al-maalumat',
    ]);
  });
});
