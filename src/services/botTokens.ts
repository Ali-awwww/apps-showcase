// SPEC-CHATAPI-1.0.0 §9 F1 — client service for static bot tokens.
// The full token text is returned by the server exactly once (at
// creation) and is never stored anywhere — not in Firestore, not in
// localStorage, not in chat. The owner sees it once, copies it, and a
// lost token means revoke + create a new one.
import { auth } from '../lib/firebase';
import { apiFetch, isoToDateOrNull } from './apiClient';

export interface BotTokenSummary {
  tokenId: string;
  name: string;
  rooms: string[];
  createdAt: Date | null;
  lastUsedAt: Date | null;
  revoked: boolean;
}

export interface BotTokenDeps {
  fetchImpl?: typeof fetch;
  getIdToken?: () => Promise<string>;
  listTokens?: (uid: string) => Promise<BotTokenSummary[]>;
}

export const MAX_ACTIVE_BOT_TOKENS = 5;

async function defaultGetIdToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('يلزم تسجيل الدخول أولاً.');
  return user.getIdToken();
}

async function callBotTokensApi(
  method: string,
  body: Record<string, unknown>,
  deps?: BotTokenDeps
): Promise<Record<string, unknown>> {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const idToken = deps?.getIdToken ? await deps.getIdToken() : await defaultGetIdToken();
  const res = await fetchImpl('/api/bot-tokens', {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(body),
  });
  const payload = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(
      typeof payload.error === 'string' ? payload.error : 'تعذر إتمام العملية.'
    );
  }
  return payload;
}

export async function createBotToken(
  name: string,
  rooms: string[],
  deps?: BotTokenDeps
): Promise<{ token: string; tokenId: string; name: string; rooms: string[] }> {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 60) {
    throw new Error('اسم الرمز يجب أن يكون بين 1 و60 حرفاً.');
  }
  const payload = await callBotTokensApi('POST', { name: trimmed, rooms }, deps);
  if (typeof payload.token !== 'string' || typeof payload.tokenId !== 'string') {
    throw new Error('تعذر إنشاء الرمز حالياً.');
  }
  return {
    token: payload.token,
    tokenId: payload.tokenId,
    name: typeof payload.name === 'string' ? payload.name : trimmed,
    rooms: Array.isArray(payload.rooms)
      ? (payload.rooms as unknown[]).filter((r): r is string => typeof r === 'string')
      : rooms,
  };
}

export async function revokeBotToken(
  tokenId: string,
  deps?: BotTokenDeps
): Promise<void> {
  if (!tokenId.trim()) throw new Error('معرّف الرمز غير صالح.');
  await callBotTokensApi('DELETE', { tokenId: tokenId.trim() }, deps);
}

export async function listBotTokens(
  uid: string,
  deps?: BotTokenDeps
): Promise<BotTokenSummary[]> {
  if (!uid.trim()) throw new Error('معرّف الحساب غير صالح.');
  if (deps?.listTokens) return deps.listTokens(uid);
  const payload = await apiFetch('/api/bot-tokens', {
    method: 'GET',
    fetchImpl: deps?.fetchImpl,
    getIdToken: deps?.getIdToken,
  });
  const list = Array.isArray(payload.tokens)
    ? (payload.tokens as Record<string, unknown>[])
    : [];
  return list.map((t) => ({
    tokenId: typeof t.tokenId === 'string' ? t.tokenId : '',
    name: typeof t.name === 'string' ? t.name : 'رمز',
    rooms: Array.isArray(t.rooms)
      ? (t.rooms as unknown[]).filter((r): r is string => typeof r === 'string')
      : [],
    createdAt: isoToDateOrNull(t.createdAt),
    lastUsedAt: isoToDateOrNull(t.lastUsedAt),
    revoked: t.revoked === true,
  }));
}

export function countActiveBotTokens(tokens: BotTokenSummary[]): number {
  return tokens.filter((t) => !t.revoked).length;
}
