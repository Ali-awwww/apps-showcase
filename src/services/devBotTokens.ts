// SPEC-DEVTOKENS-1.0.0 §5.1 — client service for developer-issued bot
// tokens. Calls POST/GET/DELETE /api/dev/bot-tokens with the developer's
// Firebase ID token (never a chat_ token). The full token text is
// returned by the server exactly once (at creation) and is never stored
// anywhere — not in Firestore, not in localStorage, not in chat. The
// developer sees it once, copies it, and a lost token means revoke +
// create a new one. List responses carry metadata only (no raw token,
// no token hash).
import { auth } from '../lib/firebase';

export interface DevBotTokenSummary {
  tokenId: string;
  name: string;
  rooms: string[];
  createdAt: Date | null;
  lastUsedAt: Date | null;
  revoked: boolean;
  createdBy?: string;
  createdVia?: string;
}

export interface DevBotTokenList {
  username: string;
  uid: string;
  tokens: DevBotTokenSummary[];
}

export interface DevBotTokenDeps {
  fetchImpl?: typeof fetch;
  getIdToken?: () => Promise<string>;
}

async function defaultGetIdToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('يلزم تسجيل الدخول أولاً.');
  return user.getIdToken();
}

function toDateOrNull(value: unknown): Date | null {
  if (typeof value === 'string' && value) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function parseTokenSummary(raw: Record<string, unknown>): DevBotTokenSummary {
  return {
    tokenId: typeof raw.tokenId === 'string' ? raw.tokenId : '',
    name: typeof raw.name === 'string' ? raw.name : 'مفتاح',
    rooms: Array.isArray(raw.rooms)
      ? (raw.rooms as unknown[]).filter((r): r is string => typeof r === 'string')
      : [],
    createdAt: toDateOrNull(raw.createdAt),
    lastUsedAt: toDateOrNull(raw.lastUsedAt),
    revoked: raw.revoked === true,
    ...(typeof raw.createdBy === 'string' ? { createdBy: raw.createdBy } : {}),
    ...(typeof raw.createdVia === 'string' ? { createdVia: raw.createdVia } : {}),
  };
}

async function callDevBotTokensApi(
  method: string,
  query: string,
  body: Record<string, unknown> | null,
  deps?: DevBotTokenDeps
): Promise<Record<string, unknown>> {
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const idToken = deps?.getIdToken ? await deps.getIdToken() : await defaultGetIdToken();
  const res = await fetchImpl(`/api/dev/bot-tokens${query}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(
      typeof payload.error === 'string' ? payload.error : 'تعذر إتمام العملية.'
    );
  }
  return payload;
}

export async function createDevBotToken(
  username: string,
  name: string,
  rooms: string[],
  deps?: DevBotTokenDeps
): Promise<{
  token: string;
  tokenId: string;
  name: string;
  rooms: string[];
  ownerUid: string;
  ownerUsername: string;
  createdBy: string;
}> {
  const trimmedName = name.trim();
  if (!trimmedName || trimmedName.length > 60) {
    throw new Error('اسم المفتاح يجب أن يكون بين 1 و60 حرفاً.');
  }
  const payload = await callDevBotTokensApi(
    'POST',
    '',
    { username: username.trim(), name: trimmedName, rooms },
    deps
  );
  if (typeof payload.token !== 'string' || typeof payload.tokenId !== 'string') {
    throw new Error('تعذر إنشاء المفتاح حالياً.');
  }
  return {
    token: payload.token,
    tokenId: payload.tokenId,
    name: typeof payload.name === 'string' ? payload.name : trimmedName,
    rooms: Array.isArray(payload.rooms)
      ? (payload.rooms as unknown[]).filter((r): r is string => typeof r === 'string')
      : rooms,
    ownerUid: typeof payload.ownerUid === 'string' ? payload.ownerUid : '',
    ownerUsername:
      typeof payload.ownerUsername === 'string'
        ? payload.ownerUsername
        : username.trim(),
    createdBy: typeof payload.createdBy === 'string' ? payload.createdBy : '',
  };
}

export async function listDevBotTokens(
  username: string,
  deps?: DevBotTokenDeps
): Promise<DevBotTokenList> {
  if (!username.trim()) throw new Error('اسم المستخدم غير صالح.');
  const payload = await callDevBotTokensApi(
    'GET',
    `?username=${encodeURIComponent(username.trim())}`,
    null,
    deps
  );
  return {
    username:
      typeof payload.username === 'string' ? payload.username : username.trim(),
    uid: typeof payload.uid === 'string' ? payload.uid : '',
    tokens: Array.isArray(payload.tokens)
      ? (payload.tokens as Record<string, unknown>[]).map(parseTokenSummary)
      : [],
  };
}

export async function revokeDevBotToken(
  username: string,
  tokenId: string,
  deps?: DevBotTokenDeps
): Promise<void> {
  if (!username.trim()) throw new Error('اسم المستخدم غير صالح.');
  if (!tokenId.trim()) throw new Error('معرّف المفتاح غير صالح.');
  await callDevBotTokensApi(
    'DELETE',
    '',
    { username: username.trim(), tokenId: tokenId.trim() },
    deps
  );
}
