// Cycle 8, (ح4) 334 (backlog 315): the release-meta line jumps one line
// when the release arrives — the loading placeholder is 1 line while the
// loaded meta wraps to 2 lines at narrow card widths. The fix reserves
// 2 lines via a container query only while the card's CONTENT box is
// narrower than META_LINE_NARROW_CARD_MAX_PX (430px).
//
// MODEL NOTE (fix round, R1): container queries measure the content
// box, not the border-box card — so `@max-[430px]` fires while the
// border-box card is < 470px below sm (p-5) / < 478px at sm+ (p-6).
// metaReservedLines models the threshold in border-box terms
// (card < 430), which is the CONSERVATIVE side: the runtime reserve
// is a superset of the model reserve, so the sweep below still proves
// coverage, and the runtime-model test further below replays the sweep
// with the true content-box reserve and pins the exact dead bands
// (395–501, 849–1023, 1277–1920 — re-derived in cycle 15, item 482,
// by qa/probe15-metaline.ts after the four retired apps left; the
// 1277–1920 lg band is NEW: the widest lg card (389px) now fits the
// 278.2px longest meta in 1 line, so the 2-line reserve is dead
// there). The cycle-8 report's dead bands (423–461 / 909–931) used
// the border-box model and were too narrow; REVIEW-8's R1 «466–525»
// sub-band is also wrong (below 640px the main padding is 16px, so
// the card reaches the 470px boundary at viewport 502, not 526).
//
// The reserve height is calc(2lh + 4px) = 36px (fix round, R2): a real
// wrapped 2-line meta is 16+4+16 with gap-y-1, not 2lh = 32px.
//
// These tests assert the arithmetic, not pixels on a screen (no visual
// check is possible here): the measured per-app item widths below come
// from the live /api/latest snapshot (2026-12-03, ~/workspace/tmp-parts/
// fonts6/latest.json) shaped with HarfBuzz + the repo fonts
// (script /tmp/sweep315.py — category Plex 400, tag JetBrains Mono 600,
// date Plex 400, size Mono 600; 8px gaps; 12px below sm, 13px at sm+).
// The sweep replays every viewport 320–1920 against those widths and
// the real grid geometry, and asserts the reserved lines always cover
// the lines the loaded meta actually needs. If a future release
// lengthens a tag/date past the ~12px safety margin, this sweep is the
// test that must go red — re-measure then, do not just bump the
// constant.
import { readFileSync } from 'node:fs';
import {
  META_LINE_NARROW_CARD_MAX_PX,
  metaLinesForItems,
  metaReservedLines,
  metaTextColumnWidth,
} from '../src/components/AppCard';
import { homeCardWidth } from '../src/components/GeminiChatbot';

const SOURCE = readFileSync(
  new URL('../src/components/AppCard.tsx', import.meta.url),
  'utf8'
);

// Per-app loaded-meta item widths: [category, ·, tag, ·, date, ·, size]
// at 13px (sm+) and 12px (below sm). Longest is وكيل الهاتف: 278.2px
// @13px, 260.5px @12px (cycle 15, 482 — re-derived by
// qa/probe15-metaline.ts; مساعد المسلم's 308.0/288.0 left with it).
const ITEMS_13: number[][] = [
  [28.73, 4.24, 46.8, 4.24, 79.55, 4.24, 54.6], // AW
  [28.73, 4.24, 46.8, 4.24, 79.55, 4.24, 54.6], // مشخّص الكراش
  [25.66, 4.24, 54.6, 4.24, 79.55, 4.24, 54.6], // فيب كودينغ
  [29.2, 4.24, 54.6, 4.24, 79.55, 4.24, 46.8], // سوق قرية أبو جرين
  [28.73, 4.24, 54.6, 4.24, 79.55, 4.24, 54.6], // وكيل الهاتف
];

const ITEMS_12: number[][] = [
  [26.52, 3.91, 43.2, 3.91, 73.43, 3.91, 50.4],
  [26.52, 3.91, 43.2, 3.91, 73.43, 3.91, 50.4],
  [23.69, 3.91, 50.4, 3.91, 73.43, 3.91, 50.4],
  [26.95, 3.91, 50.4, 3.91, 73.43, 3.91, 43.2],
  [26.52, 3.91, 50.4, 3.91, 73.43, 3.91, 50.4],
];

describe('metaReservedLines (item 334 — width-aware reserve)', () => {
  test('the threshold is 430px, keeping ~42px of margin over the binding boundary', () => {
    // The threshold is UNCHANGED at 430px — but its rationale moved
    // with the longest meta (cycle 15, 482; qa/probe15-metaline.ts):
    // the binding boundary is now 388.2px (longest meta 278.2 @13px +
    // 110px of card chrome), so 430px keeps a ~42px safety margin —
    // a slightly longer tag/date in a future release still lands
    // inside the reserved region instead of jumping. The old
    // «~400px is WRONG» claim died with مساعد المسلم: cards 400–418px
    // need 2 lines only against a 308.0px meta; against 278.2px they
    // need 1, so 400px would cover today — it is NOT kept because the
    // margin would shrink to ~12px, not because it breaks coverage.
    // Either way the direction is safe: the reserve covers the flip.
    expect(META_LINE_NARROW_CARD_MAX_PX).toBe(430);
    expect(metaReservedLines(429)).toBe(2);
    expect(metaReservedLines(430)).toBe(1);
  });

  test('the reserve is not a blanket 2 lines', () => {
    // The rejected alternative (a 2lh reserve always) leaves a dead line
    // in every card at 395–767 and 849–1023 (and 1277–1920 at lg — the
    // re-derived dead bands below). The reserve must be 1 line
    // somewhere real — e.g. viewport 600 (1-col card 552px) and 1000
    // (2-col card ~464px) — and 2 lines where the meta wraps.
    // NOTE: this asserts the border-box MODEL function; at runtime the
    // container query measures the content box, so a 464px card at sm+
    // (content box 416 < 430) really does reserve 2 lines — the
    // runtime-model test below pins the true dead bands.
    expect(metaReservedLines(552)).toBe(1);
    expect(metaReservedLines(464)).toBe(1);
    expect(metaReservedLines(360)).toBe(2);
  });

  test('the reserved lines always cover the loaded lines, 320–1920', () => {
    // Full sweep, same model as /tmp/sweep315.py: card width from the
    // real grid (homeCardWidth — source-pinned by the 327 tests),
    // text column from the card padding + 48px icon + 14px gap, lines
    // from the greedy wrap of the measured items.
    for (let vw = 320; vw <= 1920; vw += 1) {
      const card = homeCardWidth(vw);
      const textCol = metaTextColumnWidth(card, vw);
      const items = vw < 640 ? ITEMS_12 : ITEMS_13;
      const needed = Math.max(
        ...items.map((it) => metaLinesForItems(it, textCol))
      );
      expect(metaReservedLines(card)).toBeGreaterThanOrEqual(needed);
      expect(needed).toBeLessThanOrEqual(2);
    }
  });

  test('the wrap model matches the measured flips', () => {
    // Longest meta (وكيل الهاتف, 278.2px @13px): fits at text column
    // 278.7 (viewport 849) and wraps at 278.0 (viewport 848) — the
    // razor-thin flip the 430px threshold absorbs with margin.
    const pa13 = ITEMS_13[4];
    expect(metaLinesForItems(pa13, 278.7)).toBe(1);
    expect(metaLinesForItems(pa13, 270)).toBe(2);
    // Below sm the longest meta is 260.5px @12px: fits at 261.0
    // (viewport 395), wraps at 260.0 (viewport 394).
    const pa12 = ITEMS_12[4];
    expect(metaLinesForItems(pa12, 261.0)).toBe(1);
    expect(metaLinesForItems(pa12, 252)).toBe(2);
  });

  test('the runtime (content-box) reserve covers the loaded lines, and the dead bands are exactly 395–501, 849–1023 and 1277–1920', () => {
    // Fix round, R1: the container query measures the card's CONTENT
    // box (card − 2×padding: p-5 below sm, p-6 at sm+), so the runtime
    // reserve is 2 lines while content-box < 430 — a superset of the
    // border-box model above. Coverage must hold under the TRUE
    // reserve too, and the dead bands (reserve 2, meta needs 1) are
    // exactly viewports 395–501, 849–1023 and 1277–1920 (re-derived
    // in cycle 15 by qa/probe15-metaline.ts — the first two bands
    // moved down from 423/909 as the longest meta shrank 308.0 →
    // 278.2, and the 1277–1920 lg band is NEW: at lg the widest card
    // is 389px, whose 279px text column now fits the 278.2px meta in
    // 1 line, so the reserve is dead from viewport 1277, where the
    // card first reaches 388.33px).
    const dead: number[] = [];
    for (let vw = 320; vw <= 1920; vw += 1) {
      const card = homeCardWidth(vw);
      const contentBox = card - 2 * (vw < 640 ? 20 : 24);
      const runtimeReserved =
        contentBox < META_LINE_NARROW_CARD_MAX_PX ? 2 : 1;
      const textCol = metaTextColumnWidth(card, vw);
      const items = vw < 640 ? ITEMS_12 : ITEMS_13;
      const needed = Math.max(
        ...items.map((it) => metaLinesForItems(it, textCol))
      );
      expect(runtimeReserved).toBeGreaterThanOrEqual(needed);
      expect(needed).toBeLessThanOrEqual(2);
      if (runtimeReserved === 2 && needed === 1) dead.push(vw);
    }
    const ranges: [number, number][] = [];
    for (const vw of dead) {
      const last = ranges[ranges.length - 1];
      if (last && vw === last[1] + 1) last[1] = vw;
      else ranges.push([vw, vw]);
    }
    expect(ranges).toEqual([
      [395, 501],
      [849, 1023],
      [1277, 1920],
    ]);
  });

  test('the source wires the container query', () => {
    // The article is a @container and the meta line reserves 2 lines
    // only below a 430px content box. The researcher's ~400px variant
    // must NOT be present.
    expect(SOURCE.includes('@container')).toBe(true);
    // Fix round, R2: the reserve is calc(2lh + 4px) = 36px — a real
    // wrapped 2-line meta is 16+4+16 (gap-y-1), not 2lh = 32px, so
    // the bare 2lh reserve must NOT be on the meta line anymore.
    expect(SOURCE.includes('@max-[430px]:min-h-[calc(2lh_+_4px)]')).toBe(
      true
    );
    // NOTE: the old class is built by concatenation, not written
    // literally anywhere in this repo — Tailwind scans test files
    // too, so a literal old-class string here would generate that
    // dead rule in the built CSS. Cycle 12: the 400px variant below
    // gets the same treatment (it was the last literal class string
    // in a negative assertion; the bare variant generated no rule
    // today, but the pattern is the rule).
    const OLD_RESERVE_CLASS = '@max-[430px]:min-h-[' + '2lh]';
    expect(SOURCE.includes(OLD_RESERVE_CLASS)).toBe(false);
    const OLD_400_VARIANT = '@max-[' + '400px]';
    expect(SOURCE.includes(OLD_400_VARIANT)).toBe(false);
  });
});
