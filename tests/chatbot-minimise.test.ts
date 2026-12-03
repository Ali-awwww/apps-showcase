// Cycle 7, fix round 2 (backlog item 322): the open chat window covered
// a whole app card at every width and the QR code on the detail page.
// The fix is (a) a minimise/fold control — the window body hides and the
// compact floating button returns, one tap reopens, transcript untouched
// — and (b) a narrower open window (below `sm`: min(viewport − 64px,
// 312px); `sm` and up: 312px, was 420px, then 340px in fix round 2).
// Fix round 3: 340px still covered a whole card at 1024–1085 (the 3-col
// card there is only 304px wide), so the cap is 312px; and the QR model
// was wrong — the QR row is `md:flex-row`, not `lg`, and the box is
// 180px wide with an 18px offset (label capped at max-w-[150px]), so
// the QR is [74, 218] at 768 and [82, 226] at 1024 and up.
//
// These tests assert the arithmetic, not pixels on a screen (no visual
// check is possible here): the exported pure functions in
// GeminiChatbot.tsx must match the Tailwind classes on the <section>,
// and the component source must wire the minimise toggle the way the
// geometry assumes. Widths are in px from the viewport's left edge;
// the window is RTL `dir`, but its box is anchored left in both cases.
import { readFileSync } from 'node:fs';
import {
  chatWindowCoversWholeCard,
  chatWindowFoldedWidth,
  chatWindowOpenLeft,
  chatWindowOpenWidth,
  chatWindowQrOverlap,
  detailQrRange,
  foldedButtonQrOverlap,
  homeCardWidth,
  homeContentWidth,
  leftmostHomeCardRange,
} from '../src/components/GeminiChatbot';

const SOURCE = readFileSync(
  new URL('../src/components/GeminiChatbot.tsx', import.meta.url),
  'utf8'
);
const DETAIL_SOURCE = readFileSync(
  new URL('../src/pages/AppDetailPage.tsx', import.meta.url),
  'utf8'
);
const QR_BOX_SOURCE = readFileSync(
  new URL('../src/components/QrCodeBox.tsx', import.meta.url),
  'utf8'
);

describe('chatWindowOpenWidth (item 322b — narrowing)', () => {
  test('below sm it is viewport − 64px, capped at 312px', () => {
    expect(chatWindowOpenWidth(360)).toBe(296);
    // 390 − 64 = 326, so the 312px cap binds here (was 326 at the
    // round-2 cap of 340px).
    expect(chatWindowOpenWidth(390)).toBe(312);
    expect(chatWindowOpenWidth(500)).toBe(312);
    expect(chatWindowOpenWidth(639)).toBe(312);
  });

  test('at sm and up it is 312px (was 420px, then 340px)', () => {
    expect(chatWindowOpenWidth(640)).toBe(312);
    expect(chatWindowOpenWidth(768)).toBe(312);
    expect(chatWindowOpenWidth(1024)).toBe(312);
    expect(chatWindowOpenWidth(1280)).toBe(312);
  });

  test('the source carries the matching Tailwind classes', () => {
    expect(SOURCE.includes('w-[calc(100vw-64px)]')).toBe(true);
    expect(SOURCE.includes('max-w-[312px]')).toBe(true);
    // The old 420px width must be gone (written split so Tailwind's
    // scanner cannot pick the dead class up from this file).
    expect(SOURCE.includes('sm:w-[' + '420px]')).toBe(false);
    // And so must the round-2 cap of 340px.
    expect(SOURCE.includes('max-w-[' + '340px]')).toBe(false);
  });
});

describe('chatWindowCoversWholeCard (item 322 — open state)', () => {
  test('the open window covers NO whole card at any width 320–1920', () => {
    // Fix round 3 (QA F3): the shipped tests only asked about
    // 360/390/768/1280 and missed the whole band 1024–1085, where the
    // 340px window swallowed the 304px 3-col card. Sweep every width.
    for (let vw = 320; vw <= 1920; vw += 1) {
      expect(chatWindowCoversWholeCard(vw)).toBe(false);
    }
  });

  test('the tightest strip over 320–1920 is 8px, at 1024', () => {
    const strip = (vw: number) => {
      const card = leftmostHomeCardRange(vw);
      const winRight = chatWindowOpenLeft(vw) + chatWindowOpenWidth(vw);
      return card[1] - winRight;
    };
    let minStrip = Infinity;
    let minVw = -1;
    for (let vw = 320; vw <= 1920; vw += 1) {
      const s = strip(vw);
      if (s < minStrip) {
        minStrip = s;
        minVw = vw;
      }
    }
    expect(minVw).toBe(1024);
    expect(minStrip).toBe(8);
  });

  test('a visible strip of the leftmost card stays out at each width', () => {
    // strip = card right edge − window right edge.
    const strip = (vw: number) => {
      const card = leftmostHomeCardRange(vw);
      const winRight = chatWindowOpenLeft(vw) + chatWindowOpenWidth(vw);
      return card[1] - winRight;
    };
    expect(strip(360)).toBe(36);
    expect(strip(390)).toBe(50);
    // 768 is no longer the tightest margin: the 312px window leaves
    // 44px there (was 16px at the 340px cap).
    expect(strip(768)).toBe(44);
    // 1024 is the binding width: 304px card [32, 336] vs window
    // [16, 328] — an 8px strip. At 1085 the strip is already 28.3px.
    expect(strip(1024)).toBe(8);
    expect(Math.abs(strip(1085) - 28.33)).toBeLessThan(0.01);
    expect(Math.abs(strip(1280) - 93.33)).toBeLessThan(0.01);
  });

  test('card widths behind the arithmetic are the real grid widths', () => {
    expect(homeContentWidth(360)).toBe(328);
    expect(homeCardWidth(360)).toBe(328);
    expect(homeContentWidth(390)).toBe(358);
    expect(homeCardWidth(390)).toBe(358);
    expect(homeContentWidth(768)).toBe(720);
    expect(homeCardWidth(768)).toBe(348);
    // The 3-col band: content 960px, three 304px cards at 1024.
    expect(homeContentWidth(1024)).toBe(960);
    expect(homeCardWidth(1024)).toBe(304);
    expect(homeContentWidth(1085)).toBe(1021);
    expect(Math.abs(homeCardWidth(1085) - 324.33)).toBeLessThan(0.01);
    expect(homeContentWidth(1280)).toBe(1216);
    expect(homeCardWidth(1280)).toBeGreaterThan(389);
  });
});

describe('QR code reachability (item 322 — detail page)', () => {
  test('the layout puts the QR row at md, not lg, with justify-between', () => {
    // Fix round 3 (reviewer B1 / QA F4): the round-2 function centred
    // the QR below `lg` because nothing pinned the row's breakpoint.
    // `md:flex-row` occurs exactly once in the detail page — the QR
    // row — and that same row carries justify-between.
    const rows = DETAIL_SOURCE.split('\n').filter((l) =>
      l.includes('md:flex-row')
    );
    expect(rows.length).toBe(1);
    expect(rows[0].includes('justify-between')).toBe(true);
    expect(rows[0].includes('flex-col')).toBe(true);
  });

  test('the QR box inputs are what the geometry assumes', () => {
    // QrCodeBox: p-3.5 (14px/side) + 1px border; white square 144px;
    // label max-w-[150px]. The label text measures 173.4px unwrapped
    // (HarfBuzz, Plex 400 @12px), so it IS capped at 150px and is the
    // widest child: box 150 + 28 + 2 = 180px, square offset 18px.
    expect(QR_BOX_SOURCE.includes('p-3.5')).toBe(true);
    expect(QR_BOX_SOURCE.includes('w-[144px]')).toBe(true);
    expect(QR_BOX_SOURCE.includes('max-w-[150px]')).toBe(true);
  });

  test('QR square x-ranges are where the layout puts them', () => {
    expect(detailQrRange(360)).toEqual([108, 252]);
    expect(detailQrRange(390)).toEqual([123, 267]);
    // Below md the square is centred in the section; at md and up the
    // row puts the box at the far (left) end in RTL: boxX = 24 + 32
    // = 56, square [74, 218]. The whole band 768–1023 shares it.
    expect(detailQrRange(768)).toEqual([74, 218]);
    expect(detailQrRange(800)).toEqual([74, 218]);
    expect(detailQrRange(900)).toEqual([74, 218]);
    expect(detailQrRange(1000)).toEqual([74, 218]);
    expect(detailQrRange(1023)).toEqual([74, 218]);
    // At lg and up the main padding grows to 32px: boxX = 32 + 32
    // = 64, square [82, 226].
    expect(detailQrRange(1024)).toEqual([82, 226]);
    expect(detailQrRange(1280)).toEqual([82, 226]);
  });

  test('OPEN window still covers the QR at every width — honestly stated', () => {
    // No usable open width can avoid it: at 360 the QR starts at x 108
    // while the window starts at x 12, so a window would have to be
    // < 96px wide; at 768 it would have to be < 58px wide (QR [74, 218]
    // vs window left 16); at 1280 < 66px wide. The fix for the QR is
    // the fold (next block), not the narrowing.
    expect(chatWindowQrOverlap(360)).toBe(144);
    expect(chatWindowQrOverlap(390)).toBe(144);
    expect(chatWindowQrOverlap(768)).toBe(144);
    expect(chatWindowQrOverlap(1024)).toBe(144);
    expect(chatWindowQrOverlap(1280)).toBe(144);
  });

  test('FOLDED button leaves the QR horizontally clear at 360/390 only', () => {
    expect(chatWindowFoldedWidth(360)).toBe(48);
    expect(chatWindowFoldedWidth(390)).toBe(48);
    expect(foldedButtonQrOverlap(360)).toBe(0);
    expect(foldedButtonQrOverlap(390)).toBe(0);
  });

  test('FOLDED pill at 768 and up overlaps the QR only horizontally', () => {
    // The 150px pill spans x 16–166; the QR is x 74–218 at 768 (overlap
    // 92px) and x 82–226 at 1024 and up (overlap 84px). Vertically the
    // pill sits at the viewport bottom and auto-hides on scroll down,
    // while the QR lives in the hero at the top — they meet only when
    // the QR is scrolled into the bottom strip and the user scrolls
    // up; scrolling down hides the pill and frees the QR entirely.
    // (The pill constant is 150px; the real rendered pill is ~147.3px,
    // so the real overlaps are ~89px at 768 and ~81px at 1024+.)
    expect(chatWindowFoldedWidth(768)).toBe(150);
    expect(foldedButtonQrOverlap(768)).toBe(92);
    expect(chatWindowFoldedWidth(1024)).toBe(150);
    expect(foldedButtonQrOverlap(1024)).toBe(84);
    expect(chatWindowFoldedWidth(1280)).toBe(150);
    expect(foldedButtonQrOverlap(1280)).toBe(84);
  });
});

describe('minimise toggle wiring (item 322a — fold, not new chat)', () => {
  test('a minimise button exists in the window header', () => {
    expect(SOURCE.includes('aria-label="تصغير نافذة المساعد"')).toBe(true);
    expect(SOURCE.includes('setIsMinimized(true)')).toBe(true);
  });

  test('the window body renders only when open AND not minimised', () => {
    expect(SOURCE.includes('{isOpen && !isMinimized && (')).toBe(true);
  });

  test('the floating button returns when minimised, with a reopen label', () => {
    expect(SOURCE.includes('{(!isOpen || isMinimized) && (')).toBe(true);
    expect(SOURCE.includes("aria-label={\n            isMinimized")).toBe(true);
    expect(SOURCE.includes("'إعادة فتح نافذة المساعد'")).toBe(true);
  });

  test('folding never clears the transcript or the session', () => {
    // «محادثة جديدة» is the ONLY place that rebuilds the transcript
    // or clears stored messages — the minimise path must not do it.
    const rebuilds = SOURCE.split('setMessages([buildWelcomeMessage()])');
    expect(rebuilds.length - 1).toBe(1);
    expect(SOURCE.includes('clearStoredMessages(safeLocalStorage())')).toBe(
      true
    );
    const clears = SOURCE.split('clearStoredMessages(');
    expect(clears.length - 1).toBe(1);
    // And the minimise click clears the scroll-hide flag so the reopen
    // button cannot come back invisible.
    expect(SOURCE.includes('setFabHidden(false)')).toBe(true);
  });

  test('navigation resets both open and minimised', () => {
    expect(SOURCE.includes('setIsOpen(false);\n    setIsMinimized(false);')).toBe(
      true
    );
  });
});
