import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

// Load public/sw.js in a mocked service-worker global and drive its
// push handler. Regression: notifications used tag `room:{roomId}`
// with no renotify/timestamp, so every new message silently replaced
// the one visible notification and Android never re-alerted — the
// shade stayed stuck on a single old notification.
function loadSw(existing: Array<{ tag: string; timestamp: number; close: () => void }> = []) {
  const handlers: Record<string, (event: any) => void> = {};
  const shown: Array<{ title: string; options: any }> = [];
  const self: any = {
    addEventListener: (name: string, fn: (event: any) => void) => {
      handlers[name] = fn;
    },
    skipWaiting: () => {},
    clients: {
      claim: () => Promise.resolve(),
      matchAll: () => Promise.resolve([]),
    },
    registration: {
      showNotification: (title: string, options: any) => {
        shown.push({ title, options });
        return Promise.resolve();
      },
      getNotifications: () => Promise.resolve(existing),
    },
    location: { origin: 'https://apps-showcase.pages.dev' },
  };
  const code = readFileSync(join(process.cwd(), 'public', 'sw.js'), 'utf8');
  vm.runInNewContext(code, { self, URL, atob, console });
  return { handlers, shown };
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

describe('service worker push notifications', () => {
  test('each message gets its own stacking tag, renotify, timestamp, not silent', async () => {
    const { handlers, shown } = loadSw();
    const before = Date.now();
    await push(handlers, { roomId: 'r1', messageId: 'm1', senderName: 'الصياد', text: 'أولى' });
    await push(handlers, { roomId: 'r1', messageId: 'm2', senderName: 'فريم', text: 'ثانية' });
    expect(shown).toHaveLength(2);
    expect(shown[0].options.tag).toBe('room:r1:m1');
    expect(shown[1].options.tag).toBe('room:r1:m2');
    for (const n of shown) {
      expect(n.options.renotify).toBe(true);
      expect(n.options.silent).toBe(false);
      expect(n.options.timestamp).toBeGreaterThanOrEqual(before);
      expect(n.options.timestamp).toBeLessThanOrEqual(Date.now());
    }
    expect(shown[1].title).toBe('فريم');
    expect(shown[1].options.body).toBe('ثانية');
  });

  test('missing messageId still alerts with a unique tag', async () => {
    const { handlers, shown } = loadSw();
    await push(handlers, { roomId: 'r1', senderName: 'معاذ', text: 'بلا معرف' });
    await push(handlers, { roomId: 'r1', senderName: 'معاذ', text: 'بلا معرف ٢' });
    expect(shown).toHaveLength(2);
    expect(shown[0].options.tag).not.toBe(shown[1].options.tag);
    expect(shown[0].options.tag.startsWith('room:r1:')).toBe(true);
  });

  test('stack is capped: oldest room notifications beyond 5 are closed', async () => {
    const closed: string[] = [];
    const existing = Array.from({ length: 7 }, (_, i) => ({
      tag: `room:r1:old${i}`,
      timestamp: 1000 + i,
      close: () => closed.push(`old${i}`),
    }));
    existing.push({ tag: 'room:other:x', timestamp: 1, close: () => closed.push('other') });
    const { handlers } = loadSw(existing);
    await push(handlers, { roomId: 'r1', messageId: 'new', senderName: 'معاذ', text: 'جديدة' });
    // 7 existing + 1 new = 8 in room; keep newest 5, close oldest 3.
    expect(closed.sort()).toEqual(['old0', 'old1', 'old2']);
  });
});
