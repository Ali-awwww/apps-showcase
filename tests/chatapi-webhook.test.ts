// SPEC-CHATAPI-1.0.0 §9 F4 / §10 — webhook delivery: HMAC sign/verify,
// SSRF-safe URLs, timeout, retries with backoff, auto-pause threshold.
import {
  buildWebhookPayload,
  deliverWebhookOnce,
  deliverWebhookWithRetries,
  isPublicHttpsWebhookUrl,
  MAX_CONSECUTIVE_WEBHOOK_FAILURES,
  signWebhookPayload,
  verifyWebhookSignature,
} from '../functions/api/_lib/webhook-deliver';
import { afterMessageWritten } from '../functions/api/_lib/after-message-written';
import { makeFakeKv } from './helpers/chatapi-fake';

describe('signWebhookPayload / verifyWebhookSignature', () => {
  test('signs deterministically and verifies; a tampered body fails', async () => {
    const body = JSON.stringify({ event: 'message.created', text: 'hi' });
    const sig = await signWebhookPayload('s3cr3t', body);
    expect(sig.startsWith('sha256=')).toBe(true);
    expect(sig.length).toBe(7 + 64);
    expect(await verifyWebhookSignature('s3cr3t', body, sig)).toBe(true);
    expect(await verifyWebhookSignature('s3cr3t', body + 'x', sig)).toBe(false);
    expect(await verifyWebhookSignature('other', body, sig)).toBe(false);
    expect(await verifyWebhookSignature('s3cr3t', body, 'sha256=00')).toBe(false);
  });
});

describe('isPublicHttpsWebhookUrl (SSRF guard)', () => {
  test('accepts public https URLs', () => {
    expect(isPublicHttpsWebhookUrl('https://example.com/hook')).toBe(true);
    expect(isPublicHttpsWebhookUrl('https://hooks.example.invalid:8443/a?b=c')).toBe(true);
  });

  test('rejects http, localhost, private and loopback targets', () => {
    expect(isPublicHttpsWebhookUrl('http://example.com/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://localhost/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://localhost:3000/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://localhost./hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://sub.localhost./hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://127.0.0.1./hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://127.0.0.1/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://10.0.0.5/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://192.168.1.1/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://172.16.0.9/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://169.254.169.254/latest/meta-data/')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://[::1]/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://user:pass@example.com/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('not a url')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://example')).toBe(false);
  });

  test('rejects IPv6 ranges beyond the literal prefixes', () => {
    // Unique-local fc00::/7, link-local fe80::/10, IPv4-mapped, unspecified.
    expect(isPublicHttpsWebhookUrl('https://[fd12:3456::1]/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://[fc00::1]/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://[fe90::1]/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://[febf::1]/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://[::ffff:127.0.0.1]/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://[::ffff:7f00:1]/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://[::]/hook')).toBe(false);
    // A public IPv6 literal still passes.
    expect(isPublicHttpsWebhookUrl('https://[2606:4700:4700::1111]/hook')).toBe(true);
  });

  test('rejects non-public IPv4/IPv6 ranges (CGNAT, multicast, benchmarking, NAT64)', () => {
    expect(isPublicHttpsWebhookUrl('https://100.64.0.1/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://100.127.255.1/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://224.0.0.1/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://239.1.1.1/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://198.18.0.1/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://198.19.0.1/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://240.0.0.1/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://255.255.255.255/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://192.0.2.1/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://[64:ff9b::7f00:1]/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://[64:ff9b:1::1]/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://[ff02::1]/hook')).toBe(false);
    expect(isPublicHttpsWebhookUrl('https://[2001:db8::1]/hook')).toBe(false);
    // Neighbours of the blocked ranges still pass.
    expect(isPublicHttpsWebhookUrl('https://100.63.0.1/hook')).toBe(true);
    expect(isPublicHttpsWebhookUrl('https://198.20.0.1/hook')).toBe(true);
  });
});

describe('afterMessageWritten dedupe on fan-out failure', () => {
  test('fan-out throw removes notify:{id} so a retry is not deduped away', async () => {
    const { kv, store } = makeFakeKv();
    const failingStore: any = {
      kind: 'd1',
      getPlatformConfig: async () => { throw new Error('fan-out boom'); },
    };
    await expect(
      afterMessageWritten(failingStore, kv, 'room1', 'Room', {
        id: 'msg-dedupe-1', senderName: 'Sara', senderUid: 'uid2', text: 'hi', mentions: [],
      }, { nowMs: 1780000000000, sleep: async () => {} })
    ).rejects.toThrow('fan-out boom');
    expect(store.get('notify:msg-dedupe-1')).toBeUndefined();
  });
});

describe('deliverWebhookOnce', () => {
  const payload = buildWebhookPayload('room1', 'غرفة', {
    id: 'm1',
    senderName: 'علي',
    text: 'مرحباً',
    ts: new Date(1000),
    mentions: [],
  }, 2000);

  test('sends the HMAC signature + event headers, 2xx is ok', async () => {
    const seen: Array<{ url: string; headers: any; body: string }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seen.push({ url, headers: init?.headers, body: String(init?.body) });
      return { status: 200 };
    }) as unknown as typeof fetch;
    const res = await deliverWebhookOnce('https://example.com/hook', payload, 'secret', { fetchImpl });
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(seen[0]?.headers['X-Showcase-Event']).toBe('message.created');
    const sig = seen[0]?.headers['X-Showcase-Signature'] as string;
    expect(await verifyWebhookSignature('secret', seen[0]?.body ?? '', sig)).toBe(true);
  });

  test('non-2xx and a throwing fetch are failures, never throws', async () => {
    const fail500 = (async () => ({ status: 500 })) as unknown as typeof fetch;
    expect(
      (await deliverWebhookOnce('https://example.com/hook', payload, 's', { fetchImpl: fail500 })).ok
    ).toBe(false);
    const throwing = (async () => {
      throw new Error('down');
    }) as unknown as typeof fetch;
    expect(
      (await deliverWebhookOnce('https://example.com/hook', payload, 's', { fetchImpl: throwing })).ok
    ).toBe(false);
  });
});

describe('deliverWebhookWithRetries', () => {
  const payload = buildWebhookPayload('room1', 'غرفة', {
    id: 'm1',
    senderName: 'علي',
    text: 'hi',
    ts: new Date(1000),
  }, 2000);

  test('succeeds on the second attempt after one failure', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return { status: calls === 1 ? 500 : 200 };
    }) as unknown as typeof fetch;
    const sleeps: number[] = [];
    const res = await deliverWebhookWithRetries('https://example.com/hook', payload, 's', {
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(res).toEqual({ delivered: true, attempts: 2, lastStatus: 200 });
    expect(sleeps).toEqual([1000]);
  });

  test('gives up after 3 attempts', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return { status: 503 };
    }) as unknown as typeof fetch;
    const sleeps: number[] = [];
    const res = await deliverWebhookWithRetries('https://example.com/hook', payload, 's', {
      fetchImpl,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(res.delivered).toBe(false);
    expect(res.attempts).toBe(3);
    expect(calls).toBe(3);
    expect(sleeps).toEqual([1000, 3000]);
  });
});

describe('auto-pause threshold', () => {
  test('5 consecutive failures is the pause threshold', () => {
    expect(MAX_CONSECUTIVE_WEBHOOK_FAILURES).toBe(5);
  });
});
