import {
  AlertTriangle,
  ExternalLink,
  Lock,
  LogIn,
  Terminal,
  User,
} from 'lucide-react';
import { GITHUB_PROFILE_URL } from '../data/apps';
import { LayoutModeSwitcher } from './LayoutModeSwitcher';
import type { LayoutMode } from '../lib/layoutMode';
import {
  isAuthenticatedSession,
  isDeveloperSession,
  isOrphanSession,
  type AuthSessionState,
} from '../services/auth';

interface NavbarProps {
  currentPath: string;
  authSession?: AuthSessionState;
  onNavigate: (hashPath: string) => void;
  layoutMode?: LayoutMode;
  onLayoutModeChange?: (mode: LayoutMode) => void;
}

export function Navbar({ currentPath, authSession, onNavigate, layoutMode = 'auto', onLayoutModeChange = () => {} }: NavbarProps) {
  const isHome = currentPath === '/' || currentPath === '';
  // Cycle 23: the '/whats-new' disjunct was dead — currentPath is a
  // parseHashRoute() return value, and it maps '/whats-new' to '/new'
  // in both branches (pinned by the 489/497 tests) — so it can never
  // be '/whats-new'. Removed; zero rendered-output change.
  const isNew = currentPath === '/new';
  const isTutorials = currentPath === '/tutorials';
  const isRooms =
    currentPath === '/rooms' ||
    currentPath === '/create-room' ||
    currentPath === '/join-requests' ||
    currentPath.startsWith('/join-requests/') ||
    currentPath.startsWith('/room/');
  const isAccount = currentPath === '/account';
  const isDeveloperRoute = currentPath === '/developer';
  const isDeveloper = isDeveloperSession(authSession);
  const isAuthed = isAuthenticatedSession(authSession);
  const isOrphan = isOrphanSession(authSession);

  return (
    <header className="sticky top-0 z-40 min-h-14 bg-[#030712]/90 backdrop-blur-md border-b border-sky-400/20">
      {/* Narrow screens (360px): the three groups used to sit in one
          nowrap row and clipped ~47px at 360px. Below sm the title,
          nav and GitHub button shrink (smaller text/padding/gaps) and
          the row may wrap as a last resort, so nothing is ever cut.
          At sm+ every class is identical to before — desktop unchanged. */}
      <div className="max-w-7xl mx-auto min-h-14 py-1.5 px-4 sm:px-6 lg:px-8 flex flex-wrap items-center justify-between gap-2 sm:gap-8">
        <div className="flex flex-col items-start leading-none gap-1 shrink-0">
          <a
            href="#/"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/');
            }}
            className="font-display text-sm sm:text-lg font-bold tracking-tight text-white hover:text-sky-300 transition-colors whitespace-nowrap"
          >
            منصة أبو معاذ
          </a>
          {/* No visitor counter: the old one (Cloudflare KV + one-time
              tokens, once per browser session, max 5 tokens per IP/day)
              could not count live visits reliably — 145 → 146 across a
              whole QA session of many reloads — and a number that does
              not move is worse than no number. Removed, not faked. */}
        </div>

        <nav
          aria-label="التنقل الرئيسي"
          className="order-3 sm:order-none w-full sm:w-auto mt-1 sm:mt-0 grid grid-cols-4 sm:flex sm:items-center gap-1 sm:gap-7 text-xs sm:text-sm font-medium"
        >
          <a
            href="#/"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/');
            }}
            className={`flex items-center justify-center text-center min-h-[44px] sm:min-h-0 px-1 sm:px-0 py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              isHome
                ? 'border-[#00b4ff] text-sky-300'
                : 'border-transparent text-slate-300 hover:text-white hover:border-sky-400/40'
            }`}
          >
            التطبيقات
          </a>
          <a
            href="#/new"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/new');
            }}
            className={`flex items-center justify-center text-center min-h-[44px] sm:min-h-0 px-1 sm:px-0 py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              isNew
                ? 'border-[#00b4ff] text-sky-300'
                : 'border-transparent text-slate-300 hover:text-white hover:border-sky-400/40'
            }`}
          >
            ما الجديد
          </a>
          {/* Launch item 8: the tutorials page — one short tutorial per
              app, from its real README. */}
          <a
            href="#/tutorials"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/tutorials');
            }}
            className={`flex items-center justify-center text-center min-h-[44px] sm:min-h-0 px-1 sm:px-0 py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              isTutorials
                ? 'border-[#00b4ff] text-sky-300'
                : 'border-transparent text-slate-300 hover:text-white hover:border-sky-400/40'
            }`}
          >
            الشروحات
          </a>
          <a
            href="#/rooms"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/rooms');
            }}
            className={`flex items-center justify-center text-center min-h-[44px] sm:min-h-0 px-1 sm:px-0 gap-1.5 py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              isRooms
                ? 'border-[#00b4ff] text-sky-300'
                : 'border-transparent text-slate-300 hover:text-white hover:border-sky-400/40'
            }`}
          >
            <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>غرف الدردشة</span>
          </a>
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          {isDeveloper && (
            <button
              type="button"
              onClick={() => onNavigate('/developer')}
              className={`inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[40px] px-2.5 sm:px-3.5 py-1.5 sm:py-2 text-xs sm:text-sm font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                isDeveloperRoute
                  ? 'border-amber-300 text-white bg-amber-950/70'
                  : 'text-amber-200 bg-amber-950/35 border-amber-400/40 hover:border-amber-300 hover:text-white'
              }`}
            >
              <Terminal className="w-3.5 h-3.5 text-amber-300" aria-hidden="true" />
              <span className="hidden sm:inline">غرفة تحكم المطور</span>
              <span className="sm:hidden">المطور</span>
            </button>
          )}

          {authSession?.authReady && (
            <button
              type="button"
              onClick={() => onNavigate('/account')}
              className={`inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[40px] px-2.5 sm:px-3.5 py-1.5 sm:py-2 text-xs sm:text-sm font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                isOrphan
                  ? 'border-amber-400/70 text-amber-100 bg-amber-950/50 hover:border-amber-300 hover:text-white'
                  : isAccount
                    ? 'border-[#00b4ff] text-white bg-[#0a1c3f]'
                    : 'text-sky-200 bg-[#081530] border-sky-400/35 hover:border-[#00b4ff] hover:text-white'
              }`}
            >
              {isAuthed ? (
                <>
                  <User className="w-3.5 h-3.5 text-[#00b4ff]" aria-hidden="true" />
                  <span className="max-w-[110px] truncate">
                    {authSession?.profile?.displayName || 'حسابي'}
                  </span>
                </>
              ) : isOrphan ? (
                <>
                  <AlertTriangle
                    className="w-3.5 h-3.5 text-amber-300"
                    aria-hidden="true"
                  />
                  <span>حساب غير مكتمل</span>
                </>
              ) : (
                <>
                  <LogIn className="w-3.5 h-3.5 text-[#00b4ff]" aria-hidden="true" />
                  <span>دخول</span>
                </>
              )}
            </button>
          )}

          <LayoutModeSwitcher mode={layoutMode} onChange={onLayoutModeChange} />

          <a
            href={GITHUB_PROFILE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[40px] px-2.5 sm:px-3.5 py-1.5 sm:py-2 text-xs sm:text-sm font-semibold text-sky-200 bg-[#081530] border border-sky-400/35 rounded-lg hover:border-[#00b4ff] hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            <span>GitHub</span>
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>
    </header>
  );
}

