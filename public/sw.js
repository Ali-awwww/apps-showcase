/* Service worker for apps-showcase.pages.dev.
   Only caches same-origin static assets (hashed Vite bundles, CSS, images).
   Navigations and /api/* calls always go to the network so release data
   and the app shell stay fresh. */
// SPEC-DELUSER-FIX2 §5 slice 4 — the cache name is versioned per
// build: __BUILD_VERSION__ is replaced with the git SHA + build time
// by the Vite plugin in vite.config.ts (a build-time constant, not a
// hand-edited string). Old caches are deleted on activate, so a new
// deploy can never serve the previous bundle's assets.
const CACHE = 'apps-showcase-__BUILD_VERSION__';

// SPEC-NOTIF-1.1.0 §4/§9 F3 (B11) — the VAPID public key, public by
// design (the same value as VAPID_PUBLIC_KEY in
// src/services/pushNotifications.ts). Keep the two in sync: it is used
// here to re-subscribe on pushsubscriptionchange.
const VAPID_PUBLIC_KEY =
  'BGzwYd2emyGR_kqQPx2eqtL4dupDNP7QIQ-at4rV-2QBv6pBU_B1MfzyTfrOsb_juFHjNLl3IKKGnu2IDmIFrDs';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never cache navigations or API calls: releases must stay live.
  if (req.mode === 'navigate' || url.pathname.startsWith('/api/')) return;
  // Cache-first for static assets only.
  event.respondWith(
    caches.open(CACHE).then((cache) =>
      cache.match(req).then((hit) => {
        const fetchPromise = fetch(req).then((res) => {
          if (res && res.ok) cache.put(req, res.clone());
          return res;
        });
        return hit || fetchPromise;
      })
    )
  );
});

// --- Web Push notifications (SPEC-NOTIF11-1.0.0 §2 slice 3) -------------
// The encrypted payload is { roomId, messageId, senderName, roomName,
// text? } — the message text, trimmed and truncated to ~200 code
// points, carried by Ali's order 2026-12-11 (SC15 revoked). The
// notification is ONE grouped alert per room (tag: room:{roomId},
// renotify, timestamp, silent:false): title is the room name, body is
// «sender: text» plus an unread count when more than one message is
// waiting. Per-message tags scattered like many apps, and a plain
// same-tag replace without renotify stuck silently — grouping with
// renotify fixes both (Ali, 2026-12-12).
//
// Suppression (§10-3): when any client of this site is VISIBLE, no
// system notification is shown at all — the open site is the normal
// mode, and the message arrives inside it via polling. A hidden tab
// does not suppress.

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const roomId = typeof data.roomId === 'string' ? data.roomId : '';
  if (!roomId) return;
  // Developer report alert: its own grouped notification (never
  // folded into the room's message count), opening the developer
  // dashboard reports tab on click.
  if (data.kind === 'room-report') {
    const reportRoomName = typeof data.roomName === 'string' ? data.roomName : '';
    const reporterName = typeof data.reporterName === 'string' ? data.reporterName : '';
    const reasonLabels = {
      spam: 'رسائل مزعجة',
      abuse: 'إساءة',
      inappropriate: 'محتوى غير لائق',
      other: 'سبب آخر',
    };
    const reasonLabel = reasonLabels[data.reason] || 'بلاغ';
    event.waitUntil(
      self.registration.showNotification('بلاغ جديد', {
        body:
          `${reasonLabel} في غرفة «${reportRoomName || 'غرفة'}»` +
          (reporterName ? ` — أبلغ بواسطة ${reporterName}` : ''),
        icon: '/icon-192.png',
        badge: '/icon-192.png',
        tag: 'dev-reports',
        renotify: true,
        silent: false,
        timestamp: Date.now(),
        data: { url: '/#/developer' },
      })
    );
    return;
  }
  const messageId = typeof data.messageId === 'string' ? data.messageId : '';
  const senderName = typeof data.senderName === 'string' ? data.senderName : '';
  const roomName = typeof data.roomName === 'string' ? data.roomName : '';
  const rawText = typeof data.text === 'string' ? data.text.trim() : '';
  const text = rawText ? Array.from(rawText).slice(0, 120).join('') : 'رسالة جديدة';
  const tag = `room:${roomId}`;
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clients) => {
        if (clients.some((c) => c.visibilityState === 'visible')) return;
        const existingP = self.registration.getNotifications
          ? self.registration.getNotifications().catch(() => [])
          : Promise.resolve([]);
        return existingP.then((all) => {
          // One grouped notification per room. Unread count rides in
          // the existing notification's data; dismissing or clicking
          // it removes the notification, so the count resets itself.
          // Legacy per-message tags (room:{id}:{msg}) are folded into
          // the count and closed, migrating the scattered stack.
          let count = 1;
          for (const n of all) {
            if (n.tag === tag) {
              const prev = n.data && Number(n.data.count);
              count += Number.isFinite(prev) && prev > 0 ? prev : 1;
            } else if (n.tag && n.tag.startsWith(`room:${roomId}:`)) {
              count += 1;
              n.close();
            }
          }
          const others = count - 1;
          const suffix = others > 0
            ? ` (+${others} ${others === 1 ? 'رسالة أخرى' : 'رسائل أخرى'})`
            : '';
          const title = roomName || senderName || 'رسالة جديدة';
          const body = (senderName ? `${senderName}: ${text}` : text) + suffix;
          return self.registration.showNotification(title, {
            body,
            icon: '/icon-192.png',
            badge: '/icon-192.png',
            tag,
            renotify: true,
            silent: false,
            timestamp: Date.now(),
            data: { roomId, messageId, count, url: `/#/room/${roomId}` },
          });
        });
      })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // Clear the whole stack for that room once the user opens it.
  const clickedRoom = event.notification.data && event.notification.data.roomId;
  if (clickedRoom && self.registration.getNotifications) {
    self.registration.getNotifications().then((all) =>
      all.filter((n) => n.tag === `room:${clickedRoom}` || (n.tag && n.tag.startsWith(`room:${clickedRoom}:`))).forEach((n) => n.close())
    ).catch(() => {});
  }
  const url = (event.notification.data && event.notification.data.url) || '/';
  const target = new URL(url, self.location.origin).href;
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clients) => {
        // Focus a tab already on this room; else navigate an open site
        // tab to it; else open a new tab on the room.
        const sameRoom = clients.find((c) => c.url === target);
        if (sameRoom) return sameRoom.focus();
        const siteTab = clients.find((c) => new URL(c.url).origin === self.location.origin);
        if (siteTab) return siteTab.navigate(target).then((c) => c.focus());
        return self.clients.openWindow(target);
      })
  );
});

// The push service rotated the subscription: re-subscribe with the same
// VAPID key. The new subscription cannot be saved from here (the route
// needs a Firebase ID token the worker does not hold), so the page is
// asked to save it when one is open; otherwise the next app open
// re-saves it via refreshPushSubscription, which also deletes the
// stale endpoint row (and a 410/404 on the next send cleans it up).
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    self.registration.pushManager
      .subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
      })
      .then((sub) =>
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
          for (const client of clients) {
            client.postMessage({ type: 'push-subscription-changed', endpoint: sub.endpoint });
          }
        })
      )
      .catch(() => {})
  );
});
