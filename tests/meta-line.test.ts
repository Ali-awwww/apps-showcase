// Cycle 8, (ح4) 334 (backlog 315): the release-meta line jumps one line
// when the release arrives — the loading placeholder is 1 line while the
// loaded meta wraps to 2 lines at narrow card widths. The fix reserves
// 2 lines via a container query only while the card's CONTENT box is
// narrower than META_LINE_NARROW_CARD_MAX_PX (430px).
//
// MODEL NOTE (fix round, R1): container queries measure the content
// box, not the border-box card — so `@max-[430px]` fires while the
// border-box card is < 470px below sm (p-5) / < 478px at sm+ (p-6).
//
// Cycle 26, item 399: metaReservedLines used to model the threshold in
// border-box terms (card < 430), which was the CONSERVATIVE side —
// until the count segment moved the binding boundary to 453.1px, past
// 430, and the border-box model under-covered (cards 430–453,
// viewports 932–978) with no third tier for the 3-line bands. The
// model now takes the viewport and computes the content box exactly
// as the container query does (card − 2×padding) — the model IS the
// runtime reserve, so the sweep below proves the real reserve. The
// dead bands are re-derived in cycle 26 (review/qa26/sweep26-399.py):
// 325–337 (3-line tier, needed 2), 456–501 and 979–1023 (2-line tier,
// needed 1). The old lg dead band 1277–1920 is GONE:
// the widest lg card (389px) has a 279px text column, which no longer
// fits the 343.1px longest meta in 1 line, so the 2-line reserve is
// always needed at lg. The cycle-8 report's dead bands (423–461 /
// 909–931) used the border-box model and were too narrow; REVIEW-8's
// R1 «466–525» sub-band is also wrong (below 640px the main padding
// is 16px, so the card reaches the 470px content-box boundary at
// viewport 502, not 526).
//
// The reserve height is calc(2lh + 4px) = 36px (fix round, R2): a real
// wrapped 2-line meta is 16+4+16 with gap-y-1, not 2lh = 32px. The
// 3-line tier (cycle 26) reserves calc(3lh + 8px) = 56px.
//
// These tests assert the arithmetic, not pixels on a screen (no visual
// check is possible here): the measured per-app item widths below come
// from the live /api/latest snapshot (2026-12-03, ~/workspace/tmp-parts/
// fonts6/latest.json) shaped with HarfBuzz + the repo fonts
// (script /tmp/sweep315.py — category Plex 400, tag JetBrains Mono 600,
// date Plex 400, size Mono 600; 8px gaps; 12px below sm, 13px at sm+),
// plus the count segment measured the same way in cycle 26
// (review/qa26/measure26-399.py — digits Mono 600, «تنزيل» Plex 400).
// The sweep replays every viewport 320–1920 against those widths and
// the real grid geometry, and asserts the reserved lines always cover
// the lines the loaded meta actually needs. If a future release
// lengthens a tag/date past the ~25px safety margin, this sweep is the
// test that must go red — re-measure then, do not just bump the
// constant.
import { readFileSync } from 'node:fs';
import {
  META_LINE_NARROW_CARD_MAX_PX,
  META_LINE_THREE_LINE_MAX_PX,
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
//
// Cycle 26, item 399: the count segment «N تنزيل» appends [·, count]
// to every app whose count is shown (AW's 0 is hidden — decision 1 —
// so AW keeps 7 items). Count widths measured with the same HarfBuzz
// setup (review/qa26/measure26-399.py): «5 تنزيل» 39.95px @13 / 36.88
// @12; any two-digit count («13/17/19 تنزيل») 47.75px @13 / 44.08 @12.
// New longest meta is فيب كودينغ: 343.1px @13px, 321.6px @12px.
// AW's tag is corrected 46.8 → 54.6 @13 (43.2 → 50.4 @12): the pinned
// 46.8 was v1.0.9 (6 chars, Dec-3 snapshot); live AW is v1.0.17
// (7 chars) — same length as every other live tag.
const ITEMS_13: number[][] = [
  [28.73, 4.24, 54.6, 4.24, 79.55, 4.24, 54.6], // AW (count 0, hidden)
  [28.73, 4.24, 46.8, 4.24, 79.55, 4.24, 54.6, 4.24, 47.75], // مشخّص الكراش (17)
  [25.66, 4.24, 54.6, 4.24, 79.55, 4.24, 54.6, 4.24, 47.75], // فيب كودينغ (13)
  [29.2, 4.24, 54.6, 4.24, 79.55, 4.24, 46.8, 4.24, 47.75], // سوق قرية أبو جرين (19)
  [28.73, 4.24, 54.6, 4.24, 79.55, 4.24, 54.6, 4.24, 39.95], // وكيل الهاتف (5)
];

const ITEMS_12: number[][] = [
  [26.52, 3.91, 50.4, 3.91, 73.43, 3.91, 50.4],
  [26.52, 3.91, 43.2, 3.91, 73.43, 3.91, 50.4, 3.91, 44.08],
  [23.69, 3.91, 50.4, 3.91, 73.43, 3.91, 50.4, 3.91, 44.08],
  [26.95, 3.91, 50.4, 3.91, 73.43, 3.91, 43.2, 3.91, 44.08],
  [26.52, 3.91, 50.4, 3.91, 73.43, 3.91, 50.4, 3.91, 36.88],
];

describe('metaReservedLines (item 334 — width-aware reserve)', () => {
  test('the threshold is 430px, keeping ~25px of margin over the binding boundary', () => {
    // The threshold is UNCHANGED at 430px — but its rationale moved
    // with the longest meta (cycle 26, item 399): the binding boundary
    // is now 453.1px (longest meta 343.1 @13px + 110px of card chrome),
    // so the 430px content-box threshold — which fires while the card
    // is < 478px at sm+ — keeps a ~25px safety margin (46px below sm,
    // where the boundary is 423.6px against cards to 470px). A
    // slightly longer tag/date in a future release still lands inside
    // the reserved region instead of jumping. The old «~400px is
    // WRONG» claim died with مساعد المسلم (cycle 15) and the old
    // ~42px margin died with the count segment (cycle 26).
    // Either way the direction is safe: the reserve covers the flip.
    expect(META_LINE_NARROW_CARD_MAX_PX).toBe(430);
    expect(META_LINE_THREE_LINE_MAX_PX).toBe(266);
    // Content-box boundaries: 430px content-box is a 478px card at
    // sm+ (p-6) and a 470px card below sm (p-5).
    expect(metaReservedLines(477, 1024)).toBe(2);
    expect(metaReservedLines(478, 1024)).toBe(1);
    // Phone (<640): tag+size only, 1 line reserved from a 121px
    // content box up (viewport 334), 2 below it — no dead line.
    expect(metaReservedLines(158, 360)).toBe(1);
    expect(metaReservedLines(144, 333)).toBe(2);
    expect(metaReservedLines(145, 334)).toBe(1);
    // 3-line tier boundary: the tier is EXCLUSIVE, like the
    // container query it models (`not (width >= 266px)` — verified in
    // the built CSS). Content-box 265.67px (a 313.67px card, viewport
    // 1053) reserves 3; content-box exactly 266.0px (a 314px card,
    // viewport 1054) reserves 2 — which is exactly what its 2-line
    // meta needs.
    expect(metaReservedLines(313, 1053)).toBe(3);
    expect(metaReservedLines(314, 1054)).toBe(2);
    expect(metaReservedLines(315, 1054)).toBe(2);
    expect(metaReservedLines(138, 320)).toBe(2);
  });

  test('the reserve is not a blanket 2 lines', () => {
    // The rejected alternative (a 2lh reserve always) leaves a dead line
    // in every card. The reserve must be 1 line somewhere real — e.g.
    // viewport 600 (1-col card 568px, content box 528px) — and 2 lines
    // where the meta wraps, e.g. viewport 1000 (2-col card ~464px,
    // content box 416px < 430).
    expect(metaReservedLines(568, 700)).toBe(1);
    expect(metaReservedLines(464, 1000)).toBe(2);
    expect(metaReservedLines(158, 360)).toBe(1);
  });

  test('the reserved lines always cover the loaded lines, 320–1920', () => {
    // Full sweep, same model as /tmp/sweep315.py: card width from the
    // real grid (homeCardWidth — source-pinned by the 327 tests),
    // text column from the card padding + 48px icon + 14px gap, lines
    // from the greedy wrap of the measured items. Cycle 26: the meta
    // needs 3 lines in two bands (320–324, 1024–1053), so the ceiling
    // is 3, not 2 — and the reserve has a third tier to match.
    for (let vw = 320; vw <= 1920; vw += 1) {
      const card = homeCardWidth(vw);
      const textCol = metaTextColumnWidth(card, vw);
      const items =
        vw < 640
          ? ITEMS_12.map((it) => [it[2], it[3], it[6]])
          : ITEMS_13;
      const needed = Math.max(
        ...items.map((it) => metaLinesForItems(it, textCol))
      );
      expect(metaReservedLines(card, vw)).toBeGreaterThanOrEqual(needed);
      expect(needed).toBeLessThanOrEqual(3);
    }
  });

  test('the wrap model matches the measured flips', () => {
    // Longest meta (فيب كودينغ, 343.1px @13px — the count segment
    // moved it from وكيل الهاتف's 278.2px): fits at text column 343.2
    // and wraps at 343.0 — the razor-thin flip the 430px threshold
    // absorbs with margin.
    const vibe13 = ITEMS_13[2];
    expect(metaLinesForItems(vibe13, 343.2)).toBe(1);
    expect(metaLinesForItems(vibe13, 343.0)).toBe(2);
    // Below sm the longest meta is 321.6px @12px: fits at 321.7,
    // wraps at 321.0.
    const vibe12 = ITEMS_12[2];
    expect(metaLinesForItems(vibe12, 321.7)).toBe(1);
    expect(metaLinesForItems(vibe12, 321.0)).toBe(2);
  });

  test('the reserve covers the loaded lines, and the only dead band is 979–1023', () => {
    // Cycle 26, item 399: metaReservedLines IS the runtime reserve now
    // (content-box model — see the MODEL NOTE above), so this sweep
    // proves the real reserve. The dead bands (reserve > needed) are
    // exactly viewports 325–337 (3-line tier, needed 2) and
    // 456–501 and 979–1023 (2-line tier, needed 1), re-derived
    // by review/qa26/sweep26-399.py. The old bands (395–501,
    // 849–1023, 1277–1920) moved as the longest meta grew 278.2 →
    // 343.1 with the count segment; the lg band is gone entirely —
    // at lg the meta never fits on 1 line anymore, so the 2-line
    // reserve is always needed there. The 3-line bands where the
    // reserve is exactly needed (320–324, 1024–1053) are pinned by
    // the coverage assertion above, not by the dead bands.
    const dead: number[] = [];
    for (let vw = 320; vw <= 1920; vw += 1) {
      const card = homeCardWidth(vw);
      const textCol = metaTextColumnWidth(card, vw);
      const items =
        vw < 640
          ? ITEMS_12.map((it) => [it[2], it[3], it[6]])
          : ITEMS_13;
      const needed = Math.max(
        ...items.map((it) => metaLinesForItems(it, textCol))
      );
      const reserved = metaReservedLines(card, vw);
      expect(reserved).toBeGreaterThanOrEqual(needed);
      expect(needed).toBeLessThanOrEqual(3);
      if (reserved > needed) dead.push(vw);
    }
    const ranges: [number, number][] = [];
    for (const vw of dead) {
      const last = ranges[ranges.length - 1];
      if (last && vw === last[1] + 1) last[1] = vw;
      else ranges.push([vw, vw]);
    }
    // Card-center cycle: phone reserve is width-aware (2 lines only
    // below a 121px content box), so the phone dead band is gone.
    expect(ranges).toEqual([[979, 1023]]);
  });

  test('the source wires the container query', () => {
    // The article is a @container and the meta line reserves 2 lines
    // only below a 430px content box — plus 3 lines only below a
    // 266px content box (cycle 26, item 399). The researcher's ~400px
    // variant must NOT be present.
    expect(SOURCE.includes('@container')).toBe(true);
    // Fix round, R2: the reserve is calc(2lh + 4px) = 36px — a real
    // wrapped 2-line meta is 16+4+16 (gap-y-1), not 2lh = 32px, so
    // the bare 2lh reserve must NOT be on the meta line anymore.
    // Phone-layout cycle: reserve moved to .meta-reserve in index.css.
    expect(SOURCE.includes('meta-reserve')).toBe(true);
    // Cycle 26: the 3-line tier is calc(3lh + 8px) = 56px — three
    // 16px lines plus two 4px gaps.
    const CSS = readFileSync(
      new URL('../src/index.css', import.meta.url),
      'utf8'
    );
    expect(CSS.includes('@container (width < 430px)')).toBe(true);
    expect(CSS.includes('@container (width < 266px)')).toBe(true);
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
