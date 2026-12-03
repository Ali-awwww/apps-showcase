import {
  AlertTriangle,
  MessageSquareText,
  RotateCcw,
  RotateCw,
  Send,
  X,
} from 'lucide-react';
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { APPS_CATALOG } from '../data/apps';
import { buildAppsContextPayload } from '../services/chatContext';
import {
  clearStoredMessages,
  loadOrCreateSessionId,
  loadStoredMessages,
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
    text:
      'أهلاً بك! أنا معاذ، المساعد الرسمي لمنصة عرض تطبيقات المطور أبو معاذ.\n' +
      `تضم المنصة ${APPS_CATALOG.length} تطبيقات: ${joinArabicList(names)}.\n` +
      'أخبرني بما تبحث عنه لأرشّح لك التطبيق المناسب من بيانات GitHub وملفات README الحية، أو اسألني عن آخر الإصدارات وخطوات التحميل.',
  };
}

const WELCOME_MESSAGE: ChatMessage = buildWelcomeMessage();

const QUICK_SUGGESTIONS = [
  'ما أفضل تطبيق للصلاة؟',
  'كيف أحمّل مساعد المسلم؟',
  'ما آخر إصدار؟',
  'هل التطبيقات مجانية؟',
];

export function GeminiChatbot({ releases, readmes, route }: GeminiChatbotProps) {
  const [isOpen, setIsOpen] = useState(false);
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

  // Server-side chat session: the client sends only its new message plus
  // this id; the server alone builds the conversation history (stored in
  // KV), so a forged 'assistant' turn can never be injected from the
  // browser. The message list above is display-only.
  const [sessionId] = useState<string>(() =>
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
  }, [route]);

  // The floating button is position:fixed, so on narrow viewports (where a
  // card spans the full width) it sits on top of card content while the
  // user scrolls. Hide it while scrolling down and bring it back on scroll
  // up / when the page stops — the button is a launcher, not content, so
  // it must never cover what the visitor is reading.
  const [fabHidden, setFabHidden] = useState(false);
  const lastScrollYRef = useRef(0);

  useEffect(() => {
    const handleScroll = () => {
      const y = window.scrollY;
      const lastY = lastScrollYRef.current;
      lastScrollYRef.current = y;
      if (isOpen) {
        return;
      }
      // Hide only on a real downward scroll past the top of the page;
      // any upward scroll (or reaching the top) shows it again.
      setFabHidden(y > lastY && y > 80);
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, [isOpen]);

  const appsContext = useMemo(
    () => buildAppsContextPayload(releases, readmes),
    [releases, readmes]
  );

  useEffect(() => {
    if (isOpen) {
      threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isSending, errorMsg, isOpen]);

  useEffect(() => {
    if (isOpen) {
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 80);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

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
          appsContext,
        }),
      });

      const data = (await response.json().catch(() => null)) as {
        reply?: string;
        error?: string;
      } | null;

      if (!response.ok || !data?.reply) {
        throw new Error(
          data?.error || 'تعذّر الحصول على رد من المساعد الآن. يرجى المحاولة مرة أخرى.'
        );
      }

      const assistantReply: ChatMessage = {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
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
    if (!trimmed || isSending) {
      return;
    }

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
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
    if (!failedMessageText || isSending) {
      return;
    }
    void sendMessageToAssistant(failedMessageText);
  };

  const handleResetChat = () => {
    if (isSending) {
      return;
    }
    clearStoredMessages(safeLocalStorage());
    setMessages([WELCOME_MESSAGE]);
    setErrorMsg(null);
    setFailedMessageText(null);
    setInputValue('');
  };

  const showQuickSuggestions = messages.length <= 1 && !isSending;

  return (
    <>
      {!isOpen && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          aria-label="افتح نافذة مساعد المنصة"
          // Narrow screens: a 48px circular icon-only FAB — the labelled
          // pill (~150px wide) covered card text and the QR box edge while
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

      {isOpen && (
        <section
          role="dialog"
          aria-label="معاذ — مساعد منصة عرض تطبيقات المطور أبو معاذ"
          dir="rtl"
          className="fixed bottom-5 left-3 right-3 sm:right-auto sm:bottom-4 sm:left-4 z-50 sm:w-[420px] h-[min(82vh,620px)] flex flex-col rounded-2xl border border-sky-400/40 bg-[#050d20]/98 shadow-[0_12px_48px_-8px_rgba(0,180,255,0.4)] overflow-hidden backdrop-blur-md"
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
              {messages.length > 1 && (
                <button
                  type="button"
                  onClick={handleResetChat}
                  disabled={isSending}
                  aria-label="بدء محادثة جديدة"
                  title="محادثة جديدة"
                  className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-[#0d1f47] transition-colors disabled:opacity-50"
                >
                  <RotateCcw className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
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
                      className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[#081530] border border-sky-400/30 hover:border-[#00b4ff] text-sky-200 hover:text-white text-xs sm:text-[13px] font-medium text-right transition-colors"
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
              gains 4px (16px + 16px = 32px). */}
          <div className="border-t border-sky-400/20 bg-[#060f24] px-3 pt-3 pb-4 space-y-2 shrink-0">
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
                disabled={isSending}
                placeholder="اكتب سؤالك عن التطبيقات أو الإصدارات..."
                className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#091632] border border-sky-400/25 text-white placeholder:text-slate-400 text-sm focus:border-[#00b4ff] focus:outline-none disabled:opacity-60"
              />
              <button
                type="submit"
                disabled={isSending || !inputValue.trim()}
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
                at 360 with a comfortable margin. Same meaning. */}
            <p className="text-[11px] text-slate-400 text-center leading-snug">
              قد يخطئ المساعد أحياناً — تحقّق من GitHub
            </p>
          </div>
        </section>
      )}
    </>
  );
}
