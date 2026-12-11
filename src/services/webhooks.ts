// SPEC-CHATAPI-1.0.0 §9 F4 / Q5 — client service for webhook
// registration: /api/webhooks (create/delete) + the Firestore SDK list
// of the caller's own webhooks. The secret is returned by the server
// exactly once at creation and is never stored locally.
import { auth } from '../lib/firebase';
import { apiFetch, isoToDateOrNull } from './apiClient';
import { isPublicHttpsWebhookUrl } from '../../functions/api/_lib/webhook-deliver';

export interface WebhookRecord {
  id: string;
  url: string;
  rooms: string[];
  name: string;
  enabled: boolean;
  status: 'active' | 'paused';
  consecutiveFailures: number;
  lastDeliveredAt?: Date | null;
  createdAt?: Date | null;
}

export interface RegisterWebhookDeps {
  fetchImpl?: typeof fetch;
  getIdToken?: () => Promise<string>;
  apiBase?: string;
}

export function validateWebhookRegistration(
  url: string,
  rooms: string[]
): string | null {
  if (!url.trim()) return 'أدخل رابط الويبهوك.';
  if (!isPublicHttpsWebhookUrl(url)) {
    return 'الرابط غير صالح: يجب أن يكون رابط HTTPS عاماً (لا localhost ولا عناوين خاصة).';
  }
  if (rooms.length === 0) return 'حدّد غرفة واحدة على الأقل.';
  return null;
}

export async function registerWebhook(
  url: string,
  rooms: string[],
  name: string,
  deps: RegisterWebhookDeps = {}
): Promise<{ webhookId: string; secret: string }> {
  const problem = validateWebhookRegistration(url, rooms);
  if (problem) throw new Error(problem);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const idToken = deps.getIdToken
    ? await deps.getIdToken()
    : await auth.currentUser?.getIdToken();
  if (!idToken) throw new Error('يلزم تسجيل الدخول أولاً.');
  const base = deps.apiBase ?? '';
  const res = await fetchImpl(`${base}/api/webhooks`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ url: url.trim(), rooms, name: name.trim() || 'ويبهوك' }),
  });
  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok || !payload?.ok) {
    throw new Error(
      payload?.error ?? `تعذر تسجيل الويبهوك (${res.status}).`
    );
  }
  return { webhookId: String(payload.webhookId), secret: String(payload.secret) };
}

export async function deleteWebhook(
  webhookId: string,
  deps: RegisterWebhookDeps = {}
): Promise<void> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const idToken = deps.getIdToken
    ? await deps.getIdToken()
    : await auth.currentUser?.getIdToken();
  if (!idToken) throw new Error('يلزم تسجيل الدخول أولاً.');
  const base = deps.apiBase ?? '';
  const res = await fetchImpl(`${base}/api/webhooks`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ webhookId }),
  });
  let payload: any = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok || !payload?.ok) {
    throw new Error(payload?.error ?? `تعذر حذف الويبهوك (${res.status}).`);
  }
}

export interface ListWebhooksDeps {
  fetchImpl?: typeof fetch;
  getIdToken?: () => Promise<string>;
  listWebhooks?: (uid: string) => Promise<WebhookRecord[]>;
}

export async function listMyWebhooks(
  uid: string,
  deps: ListWebhooksDeps = {}
): Promise<WebhookRecord[]> {
  if (deps.listWebhooks) return deps.listWebhooks(uid);
  const payload = await apiFetch('/api/webhooks', {
    method: 'GET',
    fetchImpl: deps.fetchImpl,
    getIdToken: deps.getIdToken,
  });
  const list = Array.isArray(payload.webhooks)
    ? (payload.webhooks as Record<string, unknown>[])
    : [];
  return list.map((w) => ({
    id: typeof w.webhookId === 'string' ? w.webhookId : '',
    url: typeof w.url === 'string' ? w.url : '',
    rooms: Array.isArray(w.rooms)
      ? (w.rooms as unknown[]).filter((r): r is string => typeof r === 'string')
      : [],
    name: typeof w.name === 'string' ? w.name : 'ويبهوك',
    enabled: w.enabled !== false,
    status: w.status === 'paused' ? 'paused' : 'active',
    consecutiveFailures:
      typeof w.consecutiveFailures === 'number' ? w.consecutiveFailures : 0,
    lastDeliveredAt: isoToDateOrNull(w.lastDeliveredAt),
    createdAt: isoToDateOrNull(w.createdAt),
  }));
}
