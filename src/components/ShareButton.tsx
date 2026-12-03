import { Check, Link2, MessageCircle, Send, Share2 } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  copyText,
  nativeShare,
  telegramShareUrl,
  whatsappShareUrl,
} from '../lib/share';

interface ShareButtonProps {
  title: string;
  text: string;
  url: string;
  label?: string;
  size?: 'md' | 'lg';
  // 'solid' (default): the bordered button. 'ghost': a borderless
  // full-width text row — used on cards (cycle 6, backlog 292), where
  // the solid button used to sit in the wrapping button row and orphan
  // alone on its own line. Same share sheet/menu either way.
  variant?: 'solid' | 'ghost';
  // Extra classes on the root wrapper (e.g. flex sizing when the button
  // sits in a wrapping button row). Defaults to shrink-0.
  className?: string;
}

const sizeClasses: Record<NonNullable<ShareButtonProps['size']>, string> = {
  md: 'min-h-[48px] py-2.5 rounded-lg text-sm',
  lg: 'min-h-[54px] py-3.5 rounded-xl text-base',
};

// «مشاركة» button in the Cyber Dark style. Tries the native share sheet
// first (Android Chrome, iOS Safari); when the browser has no share sheet,
// opens a small menu with WhatsApp, Telegram and copy-link.
export function ShareButton({
  title,
  text,
  url,
  label = 'مشاركة',
  size = 'md',
  variant = 'solid',
  className,
}: ShareButtonProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  // Viewport position of the open menu (fixed positioning). Measured from
  // the trigger button so the menu never covers the controls above it.
  const [menuStyle, setMenuStyle] = useState<{
    top: number;
    left: number;
  } | null>(null);

  // Place the menu BELOW the button when there is room, otherwise ABOVE
  // it — and always clamped inside the viewport horizontally. The old
  // menu always opened upward (absolute bottom-full), so on the detail
  // page it covered the app title and the "عرض README كاملاً على GitHub"
  // button above it; on a short viewport it could also run off the top.
  const updateMenuPosition = useCallback(() => {
    const btn = buttonRef.current;
    const menu = menuRef.current;
    if (!btn || !menu) {
      return;
    }
    const rect = btn.getBoundingClientRect();
    const menuHeight = menu.offsetHeight;
    const menuWidth = menu.offsetWidth;
    const gap = 8;
    const spaceBelow = window.innerHeight - rect.bottom;
    const top =
      spaceBelow >= menuHeight + gap
        ? rect.bottom + gap
        : Math.max(8, rect.top - gap - menuHeight);
    const left = Math.min(
      Math.max(rect.left, 8),
      Math.max(8, window.innerWidth - menuWidth - 8)
    );
    setMenuStyle({ top, left });
  }, []);

  // Measure after the menu mounts (useLayoutEffect: before paint, so the
  // menu never flashes in the wrong place) and re-measure while it is
  // open if the viewport moves.
  useLayoutEffect(() => {
    if (!menuOpen) {
      return;
    }
    updateMenuPosition();
    window.addEventListener('resize', updateMenuPosition);
    window.addEventListener('scroll', updateMenuPosition, true);
    return () => {
      window.removeEventListener('resize', updateMenuPosition);
      window.removeEventListener('scroll', updateMenuPosition, true);
    };
  }, [menuOpen, updateMenuPosition]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const handleShareClick = async () => {
    const result = await nativeShare({ title, text, url });
    if (result === 'unavailable') {
      setMenuOpen((open) => !open);
    }
  };

  const handleCopyLink = async () => {
    const ok = await copyText(url);
    if (ok) {
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopied(false);
      }, 2000);
    }
  };

  return (
    <div ref={rootRef} className={className ?? 'shrink-0'}>
      <button
        ref={buttonRef}
        type="button"
        onClick={handleShareClick}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        className={
          variant === 'ghost'
            ? 'min-h-[44px] px-3 py-2 rounded-lg text-[13px] font-semibold text-sky-300/80 hover:text-white hover:bg-sky-400/5 transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap w-full'
            : `${sizeClasses[size]} ${size === 'lg' ? 'px-7' : 'px-4'} font-semibold text-sky-200 bg-[#081530] border border-sky-400/30 hover:border-[#00b4ff] hover:text-white transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap w-full`
        }
      >
        <Share2 className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>{label}</span>
      </button>

      {menuOpen && (
        <>
          <button
            type="button"
            aria-label="إغلاق قائمة المشاركة"
            onClick={() => setMenuOpen(false)}
            className="fixed inset-0 z-30 cursor-default bg-transparent"
          />
          <div
            ref={menuRef}
            role="menu"
            // Fixed + measured: below the button when it fits, above it
            // when it does not. Hidden until measured so it never flashes
            // at the top-left corner on the first frame.
            style={
              menuStyle
                ? { top: menuStyle.top, left: menuStyle.left }
                : { visibility: 'hidden' }
            }
            className="fixed z-40 w-[220px] rounded-xl border border-sky-400/30 bg-[#071127] p-1.5 shadow-2xl shadow-black/60"
          >
            <a
              href={whatsappShareUrl(text, url)}
              target="_blank"
              rel="noopener noreferrer"
              role="menuitem"
              className="flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-semibold text-slate-100 hover:bg-sky-400/10 transition-colors"
            >
              <MessageCircle
                className="w-4 h-4 text-emerald-300 shrink-0"
                aria-hidden="true"
              />
              <span>مشاركة عبر واتساب</span>
            </a>
            <a
              href={telegramShareUrl(text, url)}
              target="_blank"
              rel="noopener noreferrer"
              role="menuitem"
              className="flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-semibold text-slate-100 hover:bg-sky-400/10 transition-colors"
            >
              <Send
                className="w-4 h-4 text-sky-300 shrink-0"
                aria-hidden="true"
              />
              <span>مشاركة عبر تيليجرام</span>
            </a>
            <button
              type="button"
              role="menuitem"
              onClick={handleCopyLink}
              className="w-full flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-semibold text-slate-100 hover:bg-sky-400/10 transition-colors"
            >
              {copied ? (
                <Check
                  className="w-4 h-4 text-emerald-300 shrink-0"
                  aria-hidden="true"
                />
              ) : (
                <Link2
                  className="w-4 h-4 text-sky-300 shrink-0"
                  aria-hidden="true"
                />
              )}
              <span>{copied ? 'تم نسخ الرابط' : 'نسخ الرابط'}</span>
            </button>
          </div>
        </>
      )}
    </div>
  );
}
