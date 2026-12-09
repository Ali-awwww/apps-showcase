// SPEC-CHATAPI-1.0.0 §9 F4 / §3.2 — client: webhook registration
// validation + /api/notify fire-and-forget behaviour.
import { notifyMessageCreated } from '../src/services/notify';
import {
  registerWebhook,
  validateWebhookRegistration,
} from '../src/services/webhooks';

describe('validateWebhookRegistration', () => {
  test('rejects empty URL, non-https, private targets, and no rooms', () => {
    expect(validateWebhookRegistration('', ['room1'])).toBe('أدخل رابط الويبهوك.');
    expect(validateWebhookRegistration('http://example.com/h', ['room1'])).toContain('HTTPS');
    expect(validateWebhookRegistration('https://localhost/h', ['room1'])).toContain('HTTPS');
    expect(validateWebhookRegistration('https://192.168.1.1/h', ['room1'])).toContain('HTTPS');
    expect(validateWebhookRegistration('https://example.com/h', [])).toContain('غرفة');
    expect(validateWebhookRegistration('https://example.com/h', ['room1'])).toBeNull();
  });
});

describe('registerWebhook', () => {
  test('posts to /api/webhooks with the ID token and returns id + secret', async () => {
    const seen: Array<{ url: string; body: any }> = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init?.body)) });
      return {
        ok: true,
        status: 201,
        json: async () => ({ ok: true, webhookId: 'wh_1', secret: 'whsec_x' }),
      };
    }) as unknown as typeof fetch;
    const res = await registerWebhook('https://example.com/hook', ['room1'], 'خادمي', {
      fetchImpl,
      getIdToken: async () => 'id-token',
    });
    expect(res).toEqual({ webhookId: 'wh_1', secret: 'whsec_x' });
    expect(seen[0]?.url).toBe('/api/webhooks');
    expect(seen[0]?.body).toEqual({
      url: 'https://example.com/hook',
      rooms: ['room1'],
      name: 'خادمي',
    });
  });

  test('surfaces the server error message', async () => {
    const fetchImpl = (async () => ({
      ok: false,
      status: 400,
      json: async () => ({ ok: false, error: 'الرابط غير صالح.' }),
    })) as unknown as typeof fetch;
    await expect(
      registerWebhook('https://example.com/hook', ['room1'], '', {
        fetchImpl,
        getIdToken: async () => 'id-token',
      })
    ).rejects.toThrow('الرابط غير صالح.');
  });
});

describe('notifyMessageCreated', () => {
  test('returns true on success, false without a token, never throws', async () => {
    const fetchImpl = (async () => ({ ok: true, status: 200 })) as unknown as typeof fetch;
    expect(
      await notifyMessageCreated('room1', 'msg1', {
        fetchImpl,
        getIdToken: async () => 'id-token',
      })
    ).toBe(true);
    expect(
      await notifyMessageCreated('room1', 'msg1', {
        fetchImpl,
        getIdToken: async () => null,
      })
    ).toBe(false);
    expect(await notifyMessageCreated('', 'msg1')).toBe(false);
  });

  test('retries a 5xx once, then gives up silently', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return { ok: false, status: 500 };
    }) as unknown as typeof fetch;
    const sleeps: number[] = [];
    const res = await notifyMessageCreated('room1', 'msg1', {
      fetchImpl,
      getIdToken: async () => 'id-token',
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(res).toBe(false);
    expect(calls).toBe(3);
    expect(sleeps).toEqual([1000, 3000]);
  });

  test('a 4xx is not retried', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return { ok: false, status: 403 };
    }) as unknown as typeof fetch;
    const res = await notifyMessageCreated('room1', 'msg1', {
      fetchImpl,
      getIdToken: async () => 'id-token',
    });
    expect(res).toBe(false);
    expect(calls).toBe(1);
  });
});
