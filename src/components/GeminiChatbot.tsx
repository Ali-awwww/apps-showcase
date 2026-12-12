import {
  AlertTriangle,
  ChevronDown,
  MessageSquareText,
  RotateCcw,
  RotateCw,
  Send,
  X,
} from 'lucide-react';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { APPS_CATALOG } from '../data/apps';
import {
  DAILY_QUESTION_LIMIT,
  parseChatResponse,
} from '../services/chatContext';
import {
  clearServerSession,
  clearStoredMessages,
  loadOrCreateSessionId,
  loadStoredMessages,
  rotateSessionId,
  saveStoredMessages,
  type ChatMessage,
} from '../services/chatHistory';
import { ReadmesMap, ReleasesMap } from '../types/app';

// localStorage access can throw outright in some private modes — never
// let that break the chat. Null storage means "this visit only".
function safeLocalStorage(): Pick<
  Storage,
  'getItem' | 'setItem' | 'removeItem'
> | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

interface GeminiChatbotProps {
  releases: ReleasesMap;
  readmes: ReadmesMap;
  // Current hash route (from App). The chat window closes on every route
  // change: an open window used to stay open across navigation and cover
  // the new page's content (confirmed at 1920px).
  route: string;
}

function joinArabicList(items: string[]): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0];
  return `${items.slice(0, -1).join('، ')}، و${items[items.length - 1]}`;
}

// Built from APPS_CATALOG (not hardcoded) so the welcome can never go
// stale when apps are added or removed. Apps with a live web version are
// marked "(نسخة ويب)" — the wording fits a game and a shop alike.
function buildWelcomeMessage(): ChatMessage {
  const names = APPS_CATALOG.map((app) =>
    app.webUrl ? `«${app.name}» (نسخة ويب)` : `«${app.name}»`
  );
  return {
    id: 'welcome',
    role: 'assistant',
    // ts: stamped at creation (cycle 7, QA M4a follow-up a) so the
    // 24h transcript TTL can age this turn like any other.
    ts: Date.now(),
    text:
      'أهلاً بك! أنا معاذ، المساعد الرسمي لمنصة عرض تطبيقات المطور أبو معاذ.\n' +
      `تضم المنصة ${APPS_CATALOG.length} تطبيقات: ${joinArabicList(names)}.\n` +
      'أخبرني بما تبحث عنه لأرشّح لك التطبيق المناسب من بيانات GitHub وملفات README الحية، أو اسألني عن آخر الإصدارات وخطوات التحميل.',
  };
}

const WELCOME_MESSAGE: ChatMessage = buildWelcomeMessage();

const QUICK_SUGGESTIONS = [
  'ما الذي يفعله وكيل الهاتف؟',
  'كيف أفتح نسخة الويب لسوق قرية أبو جرين؟',
  'ما آخر إصدار؟',
  'ما الفرق بين AW ومشخّص الكراش؟',
  // Cycle 41, F2: the prayer question returns — صديق المسلم is a
  // prayer/Quran app, so it is answerable again (recommend صديق المسلم
  // from its live README: Quran reading, prayer times). Retired in
  // cycle 15 with the Rafeeq-source apps; restored 2026-12-09.
  'ما أفضل تطبيق للصلاة؟',
];

// ---------------------------------------------------------------------------
// Cycle 7, fix round 2 (backlog item 322): the open chat window covered a
// whole app card at every width and the QR code on the detail page.
// Geometry of the fix, kept as pure functions so tests can assert the exact
// arithmetic (no visual check is possible here). These numbers MUST match
// the Tailwind classes on the <section> below and on the floating button:
//   open window:  left 12px, width min(viewport − 64px, 312px) below `sm`;
//                 left 16px, width 312px at `sm` and up (was 420px,
//                 then 340px in fix round 2 — 340px still covered a whole
//                 card at 1024–1085, so fix round 3 caps it at 312px).
//   folded:       the floating button — 48px circle below `sm`, ~157px
//                 labelled pill at `sm` and up (the pre-existing FAB).
//                 (Cycle 8, (ح4) 325: the pill is 157.0px, not ~150px —
//                 the label «اسأل المساعد» measures 87.0px @14px Cairo
//                 700 (font-display font-bold), so 40px px-5 padding +
//                 10px gap + 20px icon + 87.0px label = 157.0px.
//                 HarfBuzz, repo fonts, RESEARCH-8 §ج + QA-7 O1. The
//                 old 150px constant UNDERSTATED the real QR overlap by
//                 ~7px: 99px at 768–1023 and 91px at 1024+, not 92/84.)
//   home grid:    main max-w-7xl, padding 16/24/32px; 1 col < md, 2 cols
//                 md–lg, 3 cols lg+; gap 20px < sm, 24px sm+.
//   detail QR:    QrCodeBox is 180px wide, its white square 144px, offset
//                 18px into the box; centred in the section below `md`,
//                 at the far (left) end of the row at `md` and up.
//                 (Box width: the label «امسح الرمز للتحميل مباشرة على
//                 الهاتف» measures 173.4px unwrapped — HarfBuzz, IBM Plex
//                 Sans Arabic 400 @12px, the body font — so it is capped
//                 by max-w-[150px] and is the widest child: 150 + 2×14
//                 padding + 2×1 border = 180. Offset = 1 + 14 + (150−144)/2
//                 = 18. Fix round 2 modelled 174/15 — it used the 144px
//                 square as the widest child and missed the label.)
// Why minimise is the real fix for the QR: at 360px the QR square spans
// x 108–252 while any usable chat window starts at x 12 — a window would
// have to be < 96px wide to miss it; at 768px the QR spans x 74–218 and
// the window starts at x 16, so it would have to be < 58px wide; at
// 1280px the QR spans x 82–226, so it would have to be < 66px wide. No
// usable open width avoids the QR, so the QR is made ONE TAP away instead
// (fold → 48px button, QR fully clear), while narrowing guarantees the
// open window never covers a WHOLE card at any width.
// ---------------------------------------------------------------------------

// Width of the open window at a viewport width (px). Capped at 312px:
// at 1024 the leftmost 3-col card is [32, 336], so 16 + 312 = 328 leaves
// an 8px strip — the binding width of the whole 320–1920 sweep.
export function chatWindowOpenWidth(viewportWidth: number): number {
  if (viewportWidth < 640) {
    return Math.min(viewportWidth - 64, 312);
  }
  return 312;
}

// Width of the folded reopen control at a viewport width (px).
// Cycle 8, (ح4) 325: 157 above `sm` (measured 157.0px — see the
// geometry note above), not the old 150 estimate.
export function chatWindowFoldedWidth(viewportWidth: number): number {
  return viewportWidth < 640 ? 48 : 157;
}

// Left edge of the open window (px): `left-3` below `sm`, `sm:left-4`.
export function chatWindowOpenLeft(viewportWidth: number): number {
  return viewportWidth < 640 ? 12 : 16;
}

// Content width of the home page (main max-w-7xl minus its padding).
export function homeContentWidth(viewportWidth: number): number {
  const pad = viewportWidth < 640 ? 16 : viewportWidth < 1024 ? 24 : 32;
  return Math.min(viewportWidth, 1280) - 2 * pad;
}

// Width of one home-grid card at a viewport width (px).
export function homeCardWidth(viewportWidth: number): number {
  // Phone-layout cycle: 2 compact columns below lg (was 1 below md),
  // gap 12px on phone, 24px at sm+.
  const cols = viewportWidth < 1024 ? 2 : 3;
  const gap = viewportWidth < 640 ? 12 : 24;
  return (homeContentWidth(viewportWidth) - gap * (cols - 1)) / cols;
}

// Horizontal range [x0, x1] of the LEFTMOST home card (px from viewport
// left). The leftmost column always starts at the main padding.
export function leftmostHomeCardRange(viewportWidth: number): [number, number] {
  const pad = viewportWidth < 640 ? 16 : viewportWidth < 1024 ? 24 : 32;
  const w = homeCardWidth(viewportWidth);
  return [pad, pad + w];
}

// Horizontal range [x0, x1] of the QR white square on the detail page.
// The QR row is `flex flex-col md:flex-row … justify-between`
// (AppDetailPage.tsx:346) in an RTL document, and the QR box is the
// row's second child — so below `md` (768px) the box stretches full
// width and the square is centred in the section, while at `md` and up
// the box sits at the far (left) end: boxX = mainPad + sectionPad.
// Box 180px, square offset 18px — see the geometry note above.
export function detailQrRange(viewportWidth: number): [number, number] {
  const mainPad = viewportWidth < 640 ? 16 : viewportWidth < 1024 ? 24 : 32;
  const sectionPad = viewportWidth < 640 ? 24 : 32;
  const innerWidth =
    Math.min(viewportWidth, 1024) - 2 * mainPad - 2 * sectionPad;
  const boxX =
    viewportWidth < 768
      ? mainPad + sectionPad + (innerWidth - 180) / 2
      : mainPad + sectionPad;
  return [boxX + 18, boxX + 18 + 144];
}

function rangeOverlap(a: [number, number], b: [number, number]): number {
  return Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));
}

// Does the OPEN window cover a whole home card at this width?
export function chatWindowCoversWholeCard(viewportWidth: number): boolean {
  const left = chatWindowOpenLeft(viewportWidth);
  const win: [number, number] = [left, left + chatWindowOpenWidth(viewportWidth)];
  const card = leftmostHomeCardRange(viewportWidth);
  return rangeOverlap(win, card) >= card[1] - card[0] - 0.5;
}

// How many px of the QR white square the OPEN window covers (0–144).
export function chatWindowQrOverlap(viewportWidth: number): number {
  const left = chatWindowOpenLeft(viewportWidth);
  const win: [number, number] = [left, left + chatWindowOpenWidth(viewportWidth)];
  return rangeOverlap(win, detailQrRange(viewportWidth));
}

// How many px of the QR white square the FOLDED button covers
// horizontally (0–144). Vertical separation is NOT modelled here: the
// button sits at the viewport bottom and auto-hides on scroll down, so
// it only meets the QR when the QR is scrolled into the bottom strip.
export function foldedButtonQrOverlap(viewportWidth: number): number {
  const btn: [number, number] = [16, 16 + chatWindowFoldedWidth(viewportWidth)];
  return rangeOverlap(btn, detailQrRange(viewportWidth));
}

export function GeminiChatbot({ releases, readmes, route }: GeminiChatbotProps) {
  const [isOpen, setIsOpen] = useState(false);
  // Cycle 7, fix round 2 (item 322): minimise/fold. A boolean only —
  // folding hides the window body and shows the compact floating button
  // again (one tap reopens). Folding touches NO other state: the
  // transcript, session id, input and error are all kept, so folding is
  // never «محادثة جديدة» and never clears a message. Not persisted:
  // the window starts closed on every load anyway.
  const [isMinimized, setIsMinimized] = useState(false);
  // Conversation history survives reload (cycle 6, backlog 279/297):
  // the displayed transcript is restored from localStorage, and the
  // session id is stable per browser instead of regenerated on every
  // load — so the server-side KV session is reused rather than orphaned.
  // The restored transcript is display-only: the server still builds
  // the model history from its own KV session, so a stored 'assistant'
  // turn can never be injected into the model.
  const [messages, setMessages] = useState<ChatMessage[]>(
    () => loadStoredMessages(safeLocalStorage()) ?? [WELCOME_MESSAGE]
  );
  const [inputValue, setInputValue] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [failedMessageText, setFailedMessageText] = useState<string | null>(
    null
  );
  // Cycle 9, (ح5) 401: daily quota reached (20 questions/day). The
  // server answers 200 with rateLimited:true + remaining:0 — until
  // this cycle nothing in src/ read it, so the visitor kept typing
  // into a dead chat. Once set it stays for the visit (a new chat
  // does NOT reset the server-side per-IP daily quota); the input is
  // disabled with «بلغت حد 20 سؤالاً اليوم — عُد غداً».
  const [rateLimited, setRateLimited] = useState(false);

  // Cycle 10, item 451: the remaining allowance shown in the window
  // («متبقٍّ X من 20 سؤالاً اليوم»). null = unknown yet — the counter
  // is hidden rather than guessed. It is filled from GET /api/chat
  // when the window opens and refreshed from `remaining` on every
  // successful reply; at 0 the lock message above takes over.
  const [remaining, setRemaining] = useState<number | null>(null);

  // Cycle 10, item 451: read the quota status when the window opens
  // (GET /api/chat consumes nothing). A failed/unavailable status
  // leaves `remaining` null and the counter hidden — never a wrong
  // number. Skipped once locked: the count is already 0.
  useEffect(() => {
    if (!isOpen || isMinimized || rateLimited) {
      return;
    }
    let cancelled = false;
    void fetch('/api/chat', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null)
      .then((data) => {
        if (cancelled) {
          return;
        }
        const parsed = parseChatResponse(data);
        if (parsed.remaining !== null) {
          setRemaining(parsed.remaining);
          if (parsed.remaining <= 0) {
            setRateLimited(true);
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, isMinimized, rateLimited]);

  // Server-side chat session: the client sends only its new message plus
  // this id; the server alone builds the conversation history (stored in
  // KV), so a forged 'assistant' turn can never be injected from the
  // browser. The message list above is display-only. The id is state,
  // not a constant, because «محادثة جديدة» rotates it (cycle 7): the
  // next message can then never see the old turns, even if the server
  // delete below has not landed yet.
  const [sessionId, setSessionId] = useState<string>(() =>
    loadOrCreateSessionId(safeLocalStorage())
  );

  // Persist the transcript after every change (new message, reply,
  // reset). The welcome-only state is saved too — restoring it is the
  // same as starting fresh.
  useEffect(() => {
    saveStoredMessages(safeLocalStorage(), messages);
  }, [messages]);

  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Close the chat window on navigation (route change). The window is a
  // floating overlay; leaving it open across pages covered the new page's
  // cards. The conversation history is kept, so reopening resumes it.
  useEffect(() => {
    setIsOpen(false);
    setIsMinimized(false);
  }, [route]);

  // The floating button is position:fixed, so on narrow viewports (where a
  // card spans the full width) it sits on top of card content while the
  // user scrolls. Hide it while scrolling down and bring it back on scroll
  // up / when the page stops — the button is a launcher, not content, so
  // it must never cover what the visitor is reading.
  const [fabHidden, setFabHidden] = useState(false);
  const lastScrollYRef = useRef(0);
  // Cycle 8, (ح4) 324: the button used to stay hidden after any downward
  // scroll until the user scrolled back UP — at the bottom of a long page
  // (e.g. the detail page) it was unreachable, not just hidden. The timer
  // below shows it again shortly after scrolling STOPS, so it is clickable
  // at any scroll position once the page is still. Trade-off, stated
  // honestly: 400ms after a downward scroll stops, the button reappears
  // over content the visitor may be reading — clickability was judged
  // worth that; it still hides while scrolling is actually in motion.
  const fabShowTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const handleScroll = () => {
      const y = window.scrollY;
      const lastY = lastScrollYRef.current;
      lastScrollYRef.current = y;
      if (isOpen && !isMinimized) {
        return;
      }
      // Hide only on a real downward scroll past the top of the page;
      // any upward scroll (or reaching the top) shows it again.
      const hiding = y > lastY && y > 80;
      setFabHidden(hiding);
      if (fabShowTimerRef.current !== null) {
        window.clearTimeout(fabShowTimerRef.current);
        fabShowTimerRef.current = null;
      }
      if (hiding) {
        fabShowTimerRef.current = window.setTimeout(
          () => setFabHidden(false),
          400
        );
      }
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
      if (fabShowTimerRef.current !== null) {
        window.clearTimeout(fabShowTimerRef.current);
        fabShowTimerRef.current = null;
      }
    };
  }, [isOpen, isMinimized]);

  // Hardening: app context is built server-side; the client sends
  // only the message + session id (releases/readmes props are kept
  // for call-site compatibility and no longer sent).
  void releases;
  void readmes;

  useEffect(() => {
    if (isOpen && !isMinimized) {
      threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isSending, errorMsg, isOpen, isMinimized]);

  useEffect(() => {
    if (isOpen && !isMinimized) {
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 80);
      return () => clearTimeout(timer);
    }
  }, [isOpen, isMinimized]);

  const sendMessageToAssistant = async (textToSend: string) => {
    setIsSending(true);
    setErrorMsg(null);
    setFailedMessageText(null);

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId,
          message: textToSend,
        }),
      });

      const data = parseChatResponse(
        await response.json().catch(() => null)
      );

      if (!response.ok || !data.reply) {
        throw new Error(
          data.error || 'تعذّر الحصول على رد من المساعد الآن. يرجى المحاولة مرة أخرى.'
        );
      }

      // Cycle 9, (ح5) 401: the server's polite «limit reached» reply
      // still arrives as a normal assistant message — and the input
      // locks from here on (see rateLimited above).
      if (data.rateLimited) {
        setRateLimited(true);
      }

      // Cycle 10, item 451: every successful reply carries the
      // remaining allowance after this question — keep the counter
      // current without another round-trip.
      if (data.remaining !== null) {
        setRemaining(data.remaining);
      }

      const assistantReply: ChatMessage = {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        ts: Date.now(),
        text: data.reply,
      };

      setMessages((prev) => [...prev, assistantReply]);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'تعذّر الاتصال بالمساعد حالياً. تحقق من الشبكة وأعد المحاولة.';
      setErrorMsg(msg);
      setFailedMessageText(textToSend);
    } finally {
      setIsSending(false);
    }
  };

  const handleSend = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || isSending || rateLimited) {
      return;
    }

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      ts: Date.now(),
      text: trimmed,
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInputValue('');

    await sendMessageToAssistant(trimmed);
  };

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void handleSend(inputValue);
  };

  const handleRetryLast = () => {
    if (!failedMessageText || isSending || rateLimited) {
      return;
    }
    void sendMessageToAssistant(failedMessageText);
  };

  // «محادثة جديدة» (cycle 7): clears the LOCAL transcript AND the
  // server-side KV session. Rotation first (the new id guarantees the
  // next message starts a fresh server thread), then a best-effort
  // delete of the old KV entry (see rotateSessionId /
  // clearServerSession in chatHistory.ts). Fire-and-forget: the UI
  // must not wait on the network to show a fresh conversation.
  const handleResetChat = () => {
    if (isSending) {
      return;
    }
    const oldSessionId = sessionId;
    setSessionId(rotateSessionId(safeLocalStorage()));
    void clearServerSession(oldSessionId);
    clearStoredMessages(safeLocalStorage());
    // Fresh welcome (not the module-level one): its ts is stamped now,
    // so the 24h transcript TTL does not drop it on the next load.
    setMessages([buildWelcomeMessage()]);
    setErrorMsg(null);
    setFailedMessageText(null);
    setInputValue('');
  };

  const showQuickSuggestions = messages.length <= 1 && !isSending;

  return (
    <>
      {(!isOpen || isMinimized) && (
        <button
          type="button"
          onClick={() => {
            // Reopening from the folded state only unfolds — it never
            // resets the conversation (see isMinimized above).
            setIsOpen(true);
            setIsMinimized(false);
          }}
          aria-label={
            isMinimized
              ? 'إعادة فتح نافذة المساعد'
              : 'افتح نافذة مساعد المنصة'
          }
          // Narrow screens: a 48px circular icon-only FAB — the labelled
          // pill (~157px wide) covered card text and the QR box edge while
          // scrolling. Wide screens keep the labelled pill (cards start
          // well right of it there, so it covers nothing). Slides away
          // while scrolling down, returns on scroll up.
          className={`cyber-btn-primary fixed bottom-4 left-4 z-50 rounded-full sm:rounded-xl font-display font-bold text-sm inline-flex items-center justify-center gap-2.5 whitespace-nowrap transition-transform duration-300 w-12 h-12 p-0 sm:w-auto sm:min-h-[48px] sm:px-5 sm:py-2.5 ${
            fabHidden
              ? 'translate-y-24 opacity-0 pointer-events-none'
              : 'translate-y-0 opacity-100'
          }`}
        >
          <MessageSquareText className="w-5 h-5 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">اسأل المساعد</span>
        </button>
      )}

      {isOpen && !isMinimized && (
        <section
          role="dialog"
          aria-label="معاذ — مساعد منصة عرض تطبيقات المطور أبو معاذ"
          dir="rtl"
          // Cycle 7, fix round 2 (item 322): below `sm` the window is
          // `min(viewport − 64px, 312px)` wide, so a 36px strip of the
          // card stays visible at 360 instead of the whole card being
          // covered (was `left-3 right-3` = viewport − 24px); at `sm`
          // and up it is 312px, not 420px. Fix round 3: the round-2 cap
          // of 340px still covered a whole card at 1024–1085 (the 3-col
          // card there is only 304px wide), so the cap is 312px — an 8px
          // strip at 1024, the tightest width of the sweep. The QR stays
          // covered while OPEN at every width (see the geometry note
          // above — no usable width avoids it); folding is what frees
          // it, one tap on the header chevron below.
          className="fixed bottom-5 left-3 sm:bottom-4 sm:left-4 z-50 w-[calc(100vw-64px)] max-w-[312px] h-[min(82dvh,620px)] flex flex-col rounded-2xl border border-sky-400/40 bg-[#050d20]/98 shadow-[0_12px_48px_-8px_rgba(0,180,255,0.4)] overflow-hidden backdrop-blur-md"
        >
          <div
            className="absolute top-0 inset-x-0 h-[1px] cyber-glow-line"
            aria-hidden="true"
          />

          <header className="px-4 py-3 border-b border-sky-400/20 bg-[#07122b] flex items-center justify-between gap-3 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-[#0a1d42] border border-sky-400/35 flex items-center justify-center shrink-0">
                <MessageSquareText
                  className="w-4 h-4 text-[#00b4ff]"
                  aria-hidden="true"
                />
              </div>
              <div className="min-w-0">
                <h2 className="font-display text-sm sm:text-base font-bold text-white truncate">
                  معاذ
                </h2>
                <p className="text-[11px] text-sky-300/85 truncate">
                  مساعد منصة أبو معاذ — إرشاد التطبيقات والإصدارات الحية
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {/* Cycle 8, (ح4) 323: «محادثة جديدة» is ALWAYS rendered now,
                  disabled while the transcript is still just the welcome
                  (messages.length <= 1). It used to be hidden until the
                  second message, so a visitor who wanted a fresh start
                  could not find it — a hidden control is not a control.
                  Disabled, not hidden: the visitor can see the action
                  exists and why it is unavailable (title). */}
              <button
                type="button"
                onClick={handleResetChat}
                disabled={isSending || messages.length <= 1}
                aria-label="بدء محادثة جديدة"
                title={
                  messages.length <= 1
                    ? 'لا توجد محادثة بعد لمسحها'
                    : 'محادثة جديدة'
                }
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-[#0d1f47] transition-colors disabled:opacity-50"
              >
                <RotateCcw className="w-4 h-4" aria-hidden="true" />
              </button>
              {/* Minimise (item 322): folds the window to the floating
                  button; the transcript and session are untouched —
                  this is NOT «محادثة جديدة». The scroll-hide flag is
                  cleared too, or the reopen button could come back
                  hidden (it hides while scrolling down when closed). */}
              <button
                type="button"
                onClick={() => {
                  setIsMinimized(true);
                  setFabHidden(false);
                }}
                aria-label="تصغير نافذة المساعد"
                title="تصغير"
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-[#0d1f47] transition-colors"
              >
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label="إغلاق نافذة المساعد"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-[#0d1f47] transition-colors"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
          </header>

          <div className="flex-1 overflow-y-auto p-4 space-y-3.5 cyber-grid-fine">
            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div
                  key={msg.id}
                  className={`flex ${isUser ? 'justify-start' : 'justify-end'}`}
                >
                  <div
                    className={`max-w-[88%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words ${
                      isUser
                        ? 'bg-[#00b4ff] text-[#030712] font-medium'
                        : 'bg-[#091632] border border-sky-400/25 text-slate-100'
                    }`}
                  >
                    {msg.text}
                  </div>
                </div>
              );
            })}

            {showQuickSuggestions && (
              <div className="pt-1 space-y-2">
                <p className="text-xs text-slate-400 font-medium">
                  أسئلة سريعة مقترحة:
                </p>
                <div className="flex flex-wrap gap-2">
                  {QUICK_SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => void handleSend(suggestion)}
                      disabled={rateLimited}
                      className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[#081530] border border-sky-400/30 hover:border-[#00b4ff] text-sky-200 hover:text-white text-xs sm:text-[13px] font-medium text-right transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {isSending && (
              <div className="flex justify-end">
                <div
                  role="status"
                  aria-live="polite"
                  className="rounded-xl px-3.5 py-2.5 bg-[#091632] border border-sky-400/25 text-sky-200 text-xs sm:text-sm inline-flex items-center gap-2"
                >
                  <RotateCw
                    className="w-3.5 h-3.5 text-[#00b4ff] animate-spin shrink-0"
                    aria-hidden="true"
                  />
                  <span>جاري كتابة الرد...</span>
                </div>
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl p-3.5 bg-amber-950/50 border border-amber-400/40 text-amber-100 space-y-2.5"
              >
                <div className="flex items-start gap-2 text-xs sm:text-sm">
                  <AlertTriangle
                    className="w-4 h-4 text-amber-300 shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <span>{errorMsg}</span>
                </div>
                {failedMessageText && (
                  <button
                    type="button"
                    onClick={handleRetryLast}
                    disabled={isSending}
                    className="min-h-[40px] px-3.5 py-1.5 rounded-lg bg-amber-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5 hover:bg-amber-300 transition-colors"
                  >
                    <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>إعادة المحاولة</span>
                  </button>
                )}
              </div>
            )}

            <div ref={threadEndRef} />
          </div>

          {/* Footer: pb-4 (was p-3 all round) + window bottom-5 below sm
              (was bottom-3): the disclaimer sat 12px + 12px = 24px from
              the viewport edge and wrapped to two lines at 360, looking
              glued to the edge. Now 16px + 20px = 36px below sm; on
              desktop the window stays at sm:bottom-4 and only the footer
              gains 4px (16px + 16px = 32px).
              Cycle 7 (backlog 295): the window height is dvh now (the
              mobile browser chrome no longer eats the thread), and on a
              short landscape screen (below sm AND height ≤ 500px) the
              footer paddings shrink (pt-3/pb-4/px-3 → pt-2/pb-2/px-2,
              −8px): at 360px height the thread grows from ~120px to
              ~128px after the ~65px header and ~102px footer. */}
          <div className="border-t border-sky-400/20 bg-[#060f24] px-3 pt-3 pb-4 [@media(max-width:639px)_and_(max-height:500px)]:px-2 [@media(max-width:639px)_and_(max-height:500px)]:pt-2 [@media(max-width:639px)_and_(max-height:500px)]:pb-2 space-y-2 shrink-0">
            {/* Cycle 10, item 451: the remaining daily allowance, read
                from GET /api/chat on open and refreshed after every
                reply. Hidden while unknown (null) — never a guessed
                number. At 0 the input placeholder below already says
                «بلغت حد 20 سؤالاً اليوم — عُد غداً»; the counter
                shows «متبقٍّ 0 من 20 سؤالاً اليوم» next to it. */}
            {remaining !== null && (
              <p
                className="text-[11px] text-sky-300/85 text-center"
                aria-live="polite"
              >
                متبقٍّ {remaining} من {DAILY_QUESTION_LIMIT} سؤالاً اليوم
              </p>
            )}
            <form onSubmit={handleFormSubmit} className="flex items-center gap-2">
              <label htmlFor="gemini-chat-input" className="sr-only">
                اكتب سؤالك هنا
              </label>
              <input
                ref={inputRef}
                id="gemini-chat-input"
                type="text"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                disabled={isSending || rateLimited}
                placeholder={
                  rateLimited
                    ? 'بلغت حد 20 سؤالاً اليوم — عُد غداً'
                    : 'اكتب سؤالك عن التطبيقات أو الإصدارات...'
                }
                className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#091632] border border-sky-400/25 text-white placeholder:text-slate-400 text-sm focus:border-[#00b4ff] focus:outline-none disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={isSending || rateLimited || !inputValue.trim()}
                aria-label="إرسال الرسالة"
                className="cyber-btn-primary min-w-[44px] min-h-[44px] px-3.5 rounded-xl flex items-center justify-center disabled:opacity-45 disabled:cursor-not-allowed shrink-0"
              >
                <Send className="w-4 h-4" aria-hidden="true" />
              </button>
            </form>

            {/* Shortened in cycle 5 (RESEARCH-4 C5): the old text measured
                ~276px with the real font (IBM Plex Sans Arabic @11px,
                HarfBuzz-shaped) against 312px of footer content at 360
                — it fit by measurement, but with only ~36px of margin,
                so any wider fallback font pushed it to two lines. The
                new text measures ~189px, so the footer stays one line
                at 360 with a comfortable margin. Same meaning.
                Cycle 7 (backlog 299): «صفحة التطبيق» is back as a
                verification source — the rephrased text measures
                262.4px with the real font (@11px), still one line at
                360. Cycle 8, (ح4) 326 (REVIEW-7 N3): the margin is
                NOT ~50px — the «312px of footer content» in the line
                above was the old max-w cap, not the width at 360.
                The window at viewport 360 is min(360−64, 312) = 296px
                wide, so footer content is 296 − 2 (border) − 24
                (px-3) = 270px and the real margin is 270 − 262.4 =
                ~7.6px. The text still fits on one line with the real
                font, but the fit is now tight: a wider fallback font
                would wrap it to two lines (cosmetic — the footer grows
                and the thread shrinks). */}
            <p className="text-[11px] text-slate-400 text-center leading-snug">
              قد يخطئ المساعد أحياناً — تحقّق من GitHub أو صفحة التطبيق
            </p>
          </div>
        </section>
      )}
    </>
  );
}
