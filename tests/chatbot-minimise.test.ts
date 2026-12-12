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
const HOME_SOURCE = readFileSync(
  new URL('../src/pages/HomePage.tsx', import.meta.url),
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
  test('the open window covers NO whole card at any width 768–1920', () => {
    // Phone-layout cycle: home grid is 2 compact columns below lg, so
    // below 768 a usable 312px window necessarily covers a whole
    // ~158px card — the minimise fold is the remedy there, exactly as
    // for the detail QR. The no-whole-card invariant holds from 768.
    for (let vw = 768; vw <= 1920; vw += 1) {
      expect(chatWindowCoversWholeCard(vw)).toBe(false);
    }
  });

  test('the tightest strip over 768–1920 is 8px, at 1024', () => {
    const strip = (vw: number) => {
      const card = leftmostHomeCardRange(vw);
      const winRight = chatWindowOpenLeft(vw) + chatWindowOpenWidth(vw);
      return card[1] - winRight;
    };
    let minStrip = Infinity;
    let minVw = -1;
    for (let vw = 768; vw <= 1920; vw += 1) {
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
    // Below 768 the 2-col compact card is narrower than the window
    // (negative strip = covered whole; minimise is the remedy).
    expect(strip(360)).toBe(-134);
    expect(strip(390)).toBe(-135);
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
    expect(homeCardWidth(360)).toBe(158);
    expect(homeContentWidth(390)).toBe(358);
    expect(homeCardWidth(390)).toBe(173);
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
    // Cycle 8, (ح4) 325 (QA-7 O1, RESEARCH-8 §ج): the pill is 157.0px,
    // not 150px — the label «اسأل المساعد» is 87.0px @14px Cairo 700
    // (font-display font-bold), so 40 + 10 + 20 + 87.0 = 157.0px. The
    // pill spans x 16–173; the QR is x 74–218 at 768 (overlap 99px)
    // and x 82–226 at 1024 and up (overlap 91px). The old test comment
    // had this BACKWARDS («real pill ~147.3px, real overlaps ~89/81px»)
    // because it measured the label in Plex 600 (77.3px) — the wrong
    // font for this element. Vertically the pill sits at the viewport
    // bottom and auto-hides on scroll down, while the QR lives in the
    // hero at the top — they meet only when the QR is scrolled into the
    // bottom strip and the user scrolls up; scrolling down hides the
    // pill and frees the QR entirely.
    expect(chatWindowFoldedWidth(768)).toBe(157);
    expect(foldedButtonQrOverlap(768)).toBe(99);
    expect(chatWindowFoldedWidth(1024)).toBe(157);
    expect(foldedButtonQrOverlap(1024)).toBe(91);
    expect(chatWindowFoldedWidth(1280)).toBe(157);
    expect(foldedButtonQrOverlap(1280)).toBe(91);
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

describe('home grid source pin (item 327 — REVIEW-7 N1)', () => {
  test('the main element carries max-w-7xl with the pinned padding', () => {
    // homeContentWidth/homeCardWidth restate these classes as constants
    // (GeminiChatbot.tsx: home grid note). Cycle 7 pinned the QR row and
    // the QR box from source but NOT the grid — if the grid changed, the
    // 320–1920 sweep stayed green on stale functions (B1's failure mode,
    // one layer down). The main line must carry max-w-7xl and
    // px-4 sm:px-6 lg:px-8 together.
    const mains = HOME_SOURCE.split('\n').filter((l) =>
      l.includes('max-w-7xl')
    );
    expect(mains.length).toBe(1);
    expect(mains[0].includes('px-4 sm:px-6 lg:px-8')).toBe(true);
  });

  test('the grid line carries the pinned columns and gaps', () => {
    const grids = HOME_SOURCE.split('\n').filter((l) =>
      l.includes('grid-cols-2 lg:grid-cols-3')
    );
    expect(grids.length).toBe(1);
    expect(
      grids[0].includes('grid-cols-2 lg:grid-cols-3')
    ).toBe(true);
    expect(grids[0].includes('gap-3 sm:gap-6')).toBe(true);
  });

  test('the geometry functions agree with the pinned grid classes', () => {
    // Spot values derived from the classes above, not from the functions:
    // at 1024 the content is 1024 − 2×32 = 960 and the 3-col card is
    // (960 − 2×24) / 3 = 304; at 768 the content is 768 − 2×24 = 720
    // and the 2-col card is (720 − 24) / 2 = 348.
    expect(homeContentWidth(1024)).toBe(960);
    expect(homeCardWidth(1024)).toBe(304);
    expect(homeContentWidth(768)).toBe(720);
    expect(homeCardWidth(768)).toBe(348);
  });
});

describe('new-chat button + FAB reachability (cycle 8, items 323/324)', () => {
  test('«محادثة جديدة» is always rendered, disabled while empty (323)', () => {
    // The old code hid the button behind `{messages.length > 1 && (` —
    // a visitor with only the welcome message could not find the action
    // at all. It is now always rendered and disabled while there is
    // nothing to clear (messages.length <= 1).
    expect(SOURCE.includes('{messages.length > 1 && (')).toBe(false);
    expect(
      SOURCE.includes('disabled={isSending || messages.length <= 1}')
    ).toBe(true);
    expect(SOURCE.includes('aria-label="بدء محادثة جديدة"')).toBe(true);
  });

  test('the FAB comes back shortly after scrolling stops (324)', () => {
    // The button used to stay hidden after any downward scroll until the
    // user scrolled back UP — unreachable at the bottom of a long page.
    // A timer now shows it again 400ms after scrolling stops, so it is
    // clickable at any scroll position once the page is still.
    expect(
      SOURCE.includes('window.setTimeout(\n          () => setFabHidden(false),')
    ).toBe(true);
    expect(SOURCE.includes('clearTimeout(fabShowTimerRef.current)')).toBe(
      true
    );
  });
});
