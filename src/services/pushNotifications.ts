// SPEC-NOTIF-1.1.0 §9 F1/F4 (B6) — client push service: permission,
// Web Push subscription, saving it to D1, renewal on app open, the
// master switch, per-room mute, and unsubscribing on logout.
// All logic lives here — no notification logic in the view components.
//
// The VAPID public key is public by design (it goes into every
// pushManager.subscribe call); the private key never leaves Cloudflare.
import { apiFetch } from './apiClient';

export const VAPID_PUBLIC_KEY =
  'BGzwYd2emyGR_kqQPx2eqtL4dupDNP7QIQ-at4rV-2QBv6pBU_B1MfzyTfrOsb_juFHjNLl3IKKGnu2IDmIFrDs';

const STORED_ENDPOINT_KEY = 'push-endpoint';
const PERMISSION_ASKED_KEY = 'push-permission-asked';

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function getPushPermission(): NotificationPermission | 'unsupported' {
  if (!isPushSupported()) return 'unsupported';
  return Notification.permission;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

function subscriptionToBody(sub: PushSubscription): Record<string, unknown> {
  const key = sub.getKey('p256dh');
  const auth = sub.getKey('auth');
  if (!key || !auth) throw new Error('الاشتراك بلا مفاتيح تشفير.');
  const encode = (buf: ArrayBuffer | null): string => {
    if (!buf) return '';
    const bytes = new Uint8Array(buf);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return window
      .btoa(binary)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  };
  return { endpoint: sub.endpoint, p256dh: encode(key), auth: encode(auth) };
}

async function saveSubscription(sub: PushSubscription): Promise<void> {
  await apiFetch('/api/push-subscriptions', {
    method: 'POST',
    body: subscriptionToBody(sub),
  });
  try {
    window.localStorage.setItem(STORED_ENDPOINT_KEY, sub.endpoint);
  } catch {
    // Private mode: the server row is the source of truth.
  }
}

async function deleteStoredEndpoint(endpoint: string): Promise<void> {
  try {
    await apiFetch('/api/push-subscriptions', {
      method: 'DELETE',
      body: { endpoint },
    });
  } catch {
    // Best effort — a 410/404 cleanup on the next send removes it.
  }
}

function storedEndpoint(): string | null {
  try {
    return window.localStorage.getItem(STORED_ENDPOINT_KEY);
  } catch {
    return null;
  }
}

export type EnsurePushResult = 'subscribed' | 'denied' | 'unsupported' | 'error';

// The service worker cannot save a rotated subscription itself (the
// route needs a Firebase ID token the worker does not hold), so it
// posts 'push-subscription-changed' to any open page; the page then
// re-saves via refreshPushSubscription. Install once at app mount.
let subscriptionChangeListenerInstalled = false;
export function installPushSubscriptionChangeListener(): void {
  if (subscriptionChangeListenerInstalled || !isPushSupported()) return;
  subscriptionChangeListenerInstalled = true;
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data && event.data.type === 'push-subscription-changed') {
      void refreshPushSubscription();
    }
  });
}

// Ask for permission (only when it has never been decided) and, when
// granted, subscribe this device and save the subscription.
export async function ensurePushSubscription(): Promise<EnsurePushResult> {
  if (!isPushSupported()) return 'unsupported';
  try {
    if (Notification.permission === 'denied') return 'denied';
    if (Notification.permission === 'default') {
      const answer = await Notification.requestPermission();
      if (answer !== 'granted') return 'denied';
    }
    const registration = await navigator.serviceWorker.ready;
    let sub = await registration.pushManager.getSubscription();
    if (!sub) {
      sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      });
    }
    const previous = storedEndpoint();
    if (previous && previous !== sub.endpoint) {
      await deleteStoredEndpoint(previous);
    }
    await saveSubscription(sub);
    return 'subscribed';
  } catch {
    return 'error';
  }
}

// Refresh on app open after login (F1): re-save the current
// subscription so last_seen_at moves; when the endpoint changed
// (e.g. after a pushsubscriptionchange the service worker handled
// while no page was open), save the new one and delete the old row.
export async function refreshPushSubscription(): Promise<void> {
  if (!isPushSupported()) return;
  try {
    if (Notification.permission !== 'granted') return;
    const registration = await navigator.serviceWorker.ready;
    const sub = await registration.pushManager.getSubscription();
    if (!sub) {
      // Permission granted but no subscription (e.g. the user cleared
      // site data): subscribe again silently — no new permission ask.
      await ensurePushSubscription();
      return;
    }
    const previous = storedEndpoint();
    if (previous && previous !== sub.endpoint) {
      await deleteStoredEndpoint(previous);
    }
    await saveSubscription(sub);
  } catch {
    // Best effort — a failed refresh never blocks the app.
  }
}

// Ask once, after the first room join (F1): never re-ask automatically
// after a refusal — the AccountPage line explains how to re-enable it
// from the browser settings.
export async function maybeAskPushPermission(): Promise<void> {
  if (!isPushSupported()) return;
  try {
    if (window.localStorage.getItem(PERMISSION_ASKED_KEY)) return;
    if (Notification.permission !== 'default') return;
    window.localStorage.setItem(PERMISSION_ASKED_KEY, '1');
    await ensurePushSubscription();
  } catch {
    // Best effort.
  }
}

export interface PushSettingsState {
  enabled: boolean;
  subscribed: boolean;
}

export async function getPushSettings(): Promise<PushSettingsState> {
  const res = await apiFetch('/api/push-settings', { method: 'GET' });
  return {
    enabled: res.enabled !== false,
    subscribed: res.subscribed === true,
  };
}

// Master switch (F4): off stops delivery at once (the server skips
// the user); the subscription row stays so re-enabling is instant.
// On re-enables the subscription if one is missing.
export async function setPushEnabled(enabled: boolean): Promise<PushSettingsState> {
  await apiFetch('/api/push-settings', { method: 'POST', body: { enabled } });
  if (enabled) {
    await ensurePushSubscription();
  }
  return getPushSettings();
}

export async function getRoomMute(roomId: string): Promise<boolean> {
  const res = await apiFetch(`/api/push-mutes?roomId=${encodeURIComponent(roomId)}`, {
    method: 'GET',
  });
  return res.muted === true;
}

export async function setRoomMute(roomId: string, muted: boolean): Promise<boolean> {
  if (muted) {
    const res = await apiFetch('/api/push-mutes', {
      method: 'POST',
      body: { roomId, muted: true },
    });
    return res.muted === true;
  }
  await apiFetch('/api/push-mutes', { method: 'DELETE', body: { roomId } });
  return false;
}

// Logout (F4): unsubscribe this device and delete its row, so a
// signed-out device never receives this account's notifications.
// Best effort — logout itself never waits on it failing.
export async function unsubscribePush(): Promise<void> {
  if (!isPushSupported()) return;
  try {
    const registration = await navigator.serviceWorker.ready;
    const sub = await registration.pushManager.getSubscription();
    if (!sub) return;
    const endpoint = sub.endpoint;
    try {
      await sub.unsubscribe();
    } catch {
      // Continue to the server delete either way.
    }
    await deleteStoredEndpoint(endpoint);
    try {
      window.localStorage.removeItem(STORED_ENDPOINT_KEY);
    } catch {
      // Ignore.
    }
  } catch {
    // Best effort.
  }
}
