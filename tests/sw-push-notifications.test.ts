import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

// Load public/sw.js in a mocked service-worker global and drive its
// push handler. History: same-tag without renotify stuck silently;
// per-message tags scattered like many apps. Now ONE grouped
// notification per room: tag room:{roomId}, renotify, unread count
// in data, title = room name, body = "sender: text (+N رسائل أخرى)".
function loadSw(existing: Array<any> = [], clients: Array<any> = []) {
  const handlers: Record<string, (event: any) => void> = {};
  const shown: Array<{ title: string; options: any }> = [];
  const self: any = {
    addEventListener: (name: string, fn: (event: any) => void) => {
      handlers[name] = fn;
    },
    skipWaiting: () => {},
    clients: {
      claim: () => Promise.resolve(),
      matchAll: () => Promise.resolve(clients),
      openWindow: () => Promise.resolve(),
    },
    registration: {
      showNotification: (title: string, options: any) => {
        shown.push({ title, options });
        // Simulate the platform replacing the same-tag notification.
        const i = existing.findIndex((n) => n.tag === options.tag);
        const entry = { tag: options.tag, timestamp: options.timestamp, data: options.data, close: () => {} };
        if (i >= 0) existing[i] = entry;
        else existing.push(entry);
        return Promise.resolve();
      },
      getNotifications: () => Promise.resolve([...existing]),
    },
    location: { origin: 'https://apps-showcase.pages.dev' },
  };
  const code = readFileSync(join(process.cwd(), 'public', 'sw.js'), 'utf8');
  vm.runInNewContext(code, { self, URL, atob, console });
  return { handlers, shown, existing };
}

async function push(handlers: Record<string, (event: any) => void>, data: object) {
  let waited: Promise<unknown> = Promise.resolve();
  handlers.push({
    data: { json: () => data },
    waitUntil: (p: Promise<unknown>) => {
      waited = p;
    },
  });
  await waited;
}

describe('service worker push notifications (grouped per room)', () => {
  test('one grouped tag per room, renotify, timestamp, count grows', async () => {
    const { handlers, shown } = loadSw();
    const before = Date.now();
    await push(handlers, { roomId: 'r1', messageId: 'm1', senderName: 'الصياد', roomName: 'فريق علي', text: 'أولى' });
    await push(handlers, { roomId: 'r1', messageId: 'm2', senderName: 'فريم', roomName: 'فريق علي', text: 'ثانية' });
    await push(handlers, { roomId: 'r1', messageId: 'm3', senderName: 'فريم', roomName: 'فريق علي', text: 'ثالثة' });
    expect(shown).toHaveLength(3);
    for (const n of shown) {
      expect(n.options.tag).toBe('room:r1');
      expect(n.options.renotify).toBe(true);
      expect(n.options.silent).toBe(false);
      expect(n.options.timestamp).toBeGreaterThanOrEqual(before);
      expect(n.title).toBe('فريق علي');
    }
    expect(shown[0].options.body).toBe('الصياد: أولى');
    expect(shown[0].options.data.count).toBe(1);
    expect(shown[1].options.body).toBe('فريم: ثانية (+1 رسالة أخرى)');
    expect(shown[2].options.body).toBe('فريم: ثالثة (+2 رسائل أخرى)');
    expect(shown[2].options.data.count).toBe(3);
  });

  test('different rooms group separately; missing roomName falls back to sender', async () => {
    const { handlers, shown } = loadSw();
    await push(handlers, { roomId: 'r1', senderName: 'معاذ', text: 'أ' });
    await push(handlers, { roomId: 'r2', senderName: 'معاذ', text: 'ب' });
    expect(shown[0].options.tag).toBe('room:r1');
    expect(shown[1].options.tag).toBe('room:r2');
    expect(shown[0].title).toBe('معاذ');
    expect(shown[1].options.data.count).toBe(1);
  });

  test('legacy per-message notifications fold into count and close', async () => {
    const closed: string[] = [];
    const existing = [0, 1].map((i) => ({
      tag: `room:r1:old${i}`,
      timestamp: 1000 + i,
      data: {},
      close: () => closed.push(`old${i}`),
    }));
    existing.push({ tag: 'room:other:x', timestamp: 1, data: {}, close: () => closed.push('other') });
    const { handlers, shown } = loadSw(existing);
    await push(handlers, { roomId: 'r1', messageId: 'new', senderName: 'معاذ', roomName: 'فريق علي', text: 'جديدة' });
    expect(closed.sort()).toEqual(['old0', 'old1']);
    expect(shown[0].options.data.count).toBe(3);
    expect(shown[0].options.body).toContain('(+2 رسائل أخرى)');
  });

  test('visible client suppresses; hidden does not', async () => {
    const vis = loadSw([], [{ visibilityState: 'visible', url: 'https://apps-showcase.pages.dev/' }]);
    await push(vis.handlers, { roomId: 'r1', senderName: 'معاذ', text: 'أ' });
    expect(vis.shown).toHaveLength(0);
    const hid = loadSw([], [{ visibilityState: 'hidden', url: 'https://apps-showcase.pages.dev/' }]);
    await push(hid.handlers, { roomId: 'r1', senderName: 'معاذ', text: 'أ' });
    expect(hid.shown).toHaveLength(1);
  });

  test('click closes the grouped notification (count resets next push)', async () => {
    const { handlers, shown, existing } = loadSw();
    await push(handlers, { roomId: 'r1', senderName: 'معاذ', roomName: 'فريق علي', text: 'أ' });
    await push(handlers, { roomId: 'r1', senderName: 'معاذ', roomName: 'فريق علي', text: 'ب' });
    expect(shown[1].options.data.count).toBe(2);
    let closed = false;
    handlers.notificationclick({
      notification: {
        close: () => {
          closed = true;
          const i = existing.findIndex((n) => n.tag === 'room:r1');
          if (i >= 0) existing.splice(i, 1);
        },
        data: { roomId: 'r1', url: '/#/room/r1' },
      },
      waitUntil: (p: Promise<unknown>) => p,
    });
    expect(closed).toBe(true);
    await push(handlers, { roomId: 'r1', senderName: 'معاذ', roomName: 'فريق علي', text: 'ج' });
    expect(shown[2].options.data.count).toBe(1);
  });
});
