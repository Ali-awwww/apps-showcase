// Share helpers for the apps showcase (منصة أبو معاذ).
// One share flow everywhere: native Web Share sheet when the browser
// offers it, otherwise a small menu with WhatsApp / Telegram / copy link.

// Cycle 23, 546: share URLs are built from the ROOT, always — the
// pathname never changes inside the SPA, so it stayed the entry
// pathname and a shared link carried a stale deep path (a platform
// share from /app/phone-agent opened the detail page, not home; an
// app share from /app/AW carried `…/app/AW#/app/…`). The base is
// `origin + '/'` and the canonical hash follows.
function getRootBase(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return `${window.location.origin}/`;
  }
  return '/';
}

export function buildAppShareUrl(repo: string): string {
  const base = getRootBase();
  return `${base}#/app/${encodeURIComponent(repo)}`;
}

export function buildRoomShareUrl(roomId: string): string {
  const base = getRootBase();
  return `${base}#/room/${encodeURIComponent(roomId)}`;
}

export function buildPlatformShareUrl(): string {
  return getRootBase();
}

export function buildShareText(appName?: string): string {
  return appName
    ? `جرّب تطبيق ${appName} من منصة أبو معاذ`
    : 'منصة أبو معاذ — حمّل أحدث إصدارات تطبيقات المطور أبو معاذ';
}

export async function nativeShare(
  shareData: ShareData,
): Promise<'shared' | 'unavailable' | 'cancelled'> {
  if (typeof navigator !== 'undefined' && 'share' in navigator) {
    try {
      await navigator.share(shareData);
      return 'shared';
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return 'cancelled';
      }
      return 'unavailable';
    }
  }
  return 'unavailable';
}

export function whatsappShareUrl(text: string, url: string): string {
  return `https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`;
}

export function telegramShareUrl(text: string, url: string): string {
  return `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      return true;
    } catch {
      return false;
    }
  }
}
