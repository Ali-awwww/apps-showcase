// Cycle 32 — backlog item 550: a «تابع التحديثات» line next to the
// per-app feed links on the detail page. The first complaint against
// sideloading is that nobody tells you about updates — a GitHub user
// discovers by chance they are several releases behind — and
// Obtainium (22,199 stars) became the reflexive recommendation
// because it watches the releases page and notifies the moment a
// release ships. The platform already owns the feed links (JSON 407
// + Atom 456) but no line explains how to use them for notification.
// The fix is one line beside the two feed links: paste the Atom link
// into Obtainium (obtainium.imranr.dev) to be notified on each new
// release — text + link only, no push notifications, no Firebase,
// no server code. (RESEARCH-25.md §4.1.)
//
// Wording note: the sentence follows the backlog's prescribed fix
// text (the spec), not an Ali example — no Ali example wording is
// used anywhere here.
import { readFileSync } from 'node:fs';

const DETAIL_SOURCE = readFileSync(
  new URL('../src/pages/AppDetailPage.tsx', import.meta.url),
  'utf8'
);

describe('cycle 32 — 550 (follow-updates line beside the feed links)', () => {
  test('the line tells the visitor to paste the Atom link into Obtainium', () => {
    // The sentence is split across JSX nodes (plain text + anchor),
    // so the source pins its fragments, not one contiguous string.
    expect(DETAIL_SOURCE.includes('تابع التحديثات')).toBe(true);
    expect(DETAIL_SOURCE.includes('الصق رابط Atom في')).toBe(true);
    expect(
      DETAIL_SOURCE.includes('Obtainium (obtainium.imranr.dev)')
    ).toBe(true);
    expect(DETAIL_SOURCE.includes('ليُعلمك عند كل إصدار جديد')).toBe(true);
  });

  test('Obtainium is a real outbound link to obtainium.imranr.dev', () => {
    expect(
      DETAIL_SOURCE.includes('href="https://obtainium.imranr.dev"')
    ).toBe(true);
    // Exactly one Obtainium link — one line, one place, no duplication.
    expect(
      DETAIL_SOURCE.split('href="https://obtainium.imranr.dev"').length - 1
    ).toBe(1);
    // Cycle 33, reviewer F2 (cycle 32): the old file-wide pins passed
    // even if target/rel sat on ANY anchor in the file (the feed links
    // carry them too). Pin them on the Obtainium anchor itself.
    const anchorAt = DETAIL_SOURCE.indexOf(
      'href="https://obtainium.imranr.dev"'
    );
    const openAt = DETAIL_SOURCE.lastIndexOf('<a', anchorAt);
    const closeAt = DETAIL_SOURCE.indexOf('>', anchorAt);
    expect(openAt).toBeGreaterThan(-1);
    expect(closeAt).toBeGreaterThan(openAt);
    const anchorTag = DETAIL_SOURCE.slice(openAt, closeAt);
    expect(anchorTag).toContain('target="_blank"');
    expect(anchorTag).toContain('rel="noopener noreferrer"');
  });

  test('the line sits beside the feed links, after the Atom link', () => {
    const atomAt = DETAIL_SOURCE.indexOf('خلاصة Atom');
    const obtainiumAt = DETAIL_SOURCE.indexOf(
      'href="https://obtainium.imranr.dev"'
    );
    const errorAt = DETAIL_SOURCE.indexOf('{hasAnyError && (');
    expect(atomAt).toBeGreaterThan(-1);
    expect(obtainiumAt).toBeGreaterThan(atomAt);
    // Still in the header area, before the error alert below it.
    expect(obtainiumAt).toBeLessThan(errorAt);
    // One rendered line — the colon form appears only in the <p>
    // itself (the cycle comment above spells it without a colon).
    expect(DETAIL_SOURCE.split('تابع التحديثات:').length - 1).toBe(1);
  });

  test('scope guard: text + link only — no push, no Firebase, no server code', () => {
    // Strip block comments first: the cycle comment above names the
    // excluded mechanisms in words, so the guard must pin the CODE,
    // not the comment.
    const code = DETAIL_SOURCE.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code.toLowerCase().includes('firebase')).toBe(false);
    expect(code.toLowerCase().includes('push')).toBe(false);
    expect(code.toLowerCase().includes('serviceworker')).toBe(false);
    expect(code.includes('PushManager')).toBe(false);
    expect(code.includes('Notification(')).toBe(false);
  });
});
