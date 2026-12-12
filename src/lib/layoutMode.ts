// Responsive layout modes (Ali, 2026-12-12): the site tailors itself
// per screen — phone (<640), tablet (640-1023), desktop (>=1024) —
// and a preview switcher can force any mode regardless of the real
// screen so every layout can be tried from one device.
//
// How forcing works: the chosen mode is a class on <html>
// (layout-phone / layout-tablet / layout-desktop; auto = no class).
// index.css redefines Tailwind's sm/md/lg variants so they answer to
// that class when present and to the real viewport when absent, and
// the app root gets a frame class constraining/widening its width.

export type LayoutMode = 'auto' | 'phone' | 'tablet' | 'desktop';
export type ScreenMode = Exclude<LayoutMode, 'auto'>;

export const LAYOUT_MODE_STORAGE_KEY = 'apps-showcase:layout-mode';

export const LAYOUT_MODE_OPTIONS: { value: LayoutMode; label: string }[] = [
  { value: 'auto', label: 'تلقائي' },
  { value: 'phone', label: 'هاتف' },
  { value: 'tablet', label: 'لوحي' },
  { value: 'desktop', label: 'لابتوب' },
];

export function modeForWidth(width: number): ScreenMode {
  if (width < 640) return 'phone';
  if (width < 1024) return 'tablet';
  return 'desktop';
}

export function parseLayoutMode(raw: unknown): LayoutMode {
  return raw === 'phone' || raw === 'tablet' || raw === 'desktop'
    ? raw
    : 'auto';
}

interface ModeStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

export function readStoredLayoutMode(storage: ModeStorage): LayoutMode {
  try {
    return parseLayoutMode(storage.getItem(LAYOUT_MODE_STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

export function storeLayoutMode(storage: ModeStorage, mode: LayoutMode): void {
  try {
    storage.setItem(LAYOUT_MODE_STORAGE_KEY, mode);
  } catch {
    // Private mode / blocked storage: the choice just won't persist.
  }
}

// Frame around the whole app when a mode is forced. Phone is
// min(430px, 100vw) via .phone-preview-frame in index.css, so on a
// real phone it fills the screen edge to edge with no side gaps and
// no borders; borders/shadow appear only when the viewport is wider
// than 430px and a real gap exists. Tablet is a centered column with
// side borders; desktop is at least 1024 wide (on a real phone that
// means horizontal scrolling of the frame — the honest way to preview
// a laptop layout on a small screen).
export function frameClassForMode(mode: LayoutMode): string {
  switch (mode) {
    case 'phone':
      return 'phone-preview-frame';
    case 'tablet':
      return 'mx-auto w-full max-w-[834px] border-x border-sky-400/25 shadow-[0_0_40px_rgba(0,0,0,0.6)]';
    case 'desktop':
      return 'mx-auto w-full min-w-[1024px]';
    default:
      return '';
  }
}

export function applyLayoutModeClass(mode: LayoutMode): void {
  const root = document.documentElement;
  root.classList.remove('layout-phone', 'layout-tablet', 'layout-desktop');
  if (mode !== 'auto') root.classList.add(`layout-${mode}`);
}
