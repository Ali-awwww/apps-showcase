// SPEC-CHATAPI-1.0.0 §9 F1 — static bot tokens: POST creates one (max 5
// active per account, Q2 — no scope edit after creation, revoke +
// create new), DELETE revokes it on both docs. The full token text is
// returned exactly once and never stored — only its SHA-256 hash lives
// in botTokens/{hash} (server-only; rules deny all client access).
import { asStore, isStoreError, type ChatStore } from './_lib/chat-store.ts';
import type { FirestoreRestDeps } from './_lib/firestore-rest.ts';
import { isApprovedMemberOrCreator } from './_lib/membership.ts';
import {
  isChatApiFlagEnabled,
  resolveChatStore,
  sha256Hex,
  verifyFirebaseIdToken,
  type GuardDeps,
} from './_lib/notify-guard.ts';
import { resolveKv } from './_lib/kv-d1.ts';

export const MAX_ACTIVE_BOT_TOKENS = 5;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': 'https://apps-showcase.pages.dev',
    },
  });
}

export function generateBotTokenText(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  const b64 = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `chat_${b64}`;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export interface BotTokenResult {
  status: number;
  payload: Record<string, unknown>;
}

async function requireIdTokenUid(
  authHeader: string | null | undefined,
  deps: GuardDeps
): Promise<string | null> {
  const header = (authHeader ?? '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token || token.startsWith('chat_')) return null;
  return verifyFirebaseIdToken(token, deps);
}

export async function createBotToken(
  env: any,
  body: { name?: unknown; rooms?: unknown },
  authHeader: string | null | undefined,
  deps: GuardDeps = {}
): Promise<BotTokenResult> {
  const nowMs = deps.nowMs ?? Date.now();
  const uid = await requireIdTokenUid(authHeader, deps);
  if (!uid) {
    return { status: 401, payload: { ok: false, error: 'يلزم تسجيل الدخول أولاً.' } };
  }
  const store = await resolveChatStore(env, deps);
  if (!store) {
    return { status: 503, payload: { ok: false, error: 'الخدمة غير مهيأة حالياً.' } };
  }
  try {
    if (!(await isChatApiFlagEnabled(store, 'readApiEnabled'))) {
      return { status: 503, payload: { ok: false, error: 'واجهة القراءة متوقفة حالياً.' } };
    }
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 60) {
      return { status: 400, payload: { ok: false, error: 'اسم الرمز يجب أن يكون بين 1 و60 حرفاً.' } };
    }
    const rooms = Array.isArray(body?.rooms)
      ? (body.rooms as unknown[]).filter((r): r is string => typeof r === 'string')
      : [];
    if (rooms.length > 100 || rooms.some((r) => !ID_PATTERN.test(r))) {
      return { status: 400, payload: { ok: false, error: 'قائمة الغرف غير صالحة.' } };
    }
    // Scope may only cover rooms the caller is an approved member of
    // (SPEC-FIX2: the room creator counts — the helper checks creatorUid
    // on the room doc before falling back to the member-doc query).
    for (const roomId of rooms) {
      if (!(await isApprovedMemberOrCreator(store, roomId, uid))) {
        return {
          status: 400,
          payload: { ok: false, error: 'إحدى الغرف غير موجودة أو لست عضواً فيها.' },
        };
      }
    }
    const existing = await store.listUserBotTokens(uid);
    const active = existing.filter((d) => d.data.revoked !== true);
    if (active.length >= MAX_ACTIVE_BOT_TOKENS) {
      return {
        status: 403,
        payload: { ok: false, error: 'وصلت إلى الحد الأقصى (5 رموز نشطة). أبطل رمزاً قديماً أولاً.' },
      };
    }

    const token = generateBotTokenText();
    const hash = await sha256Hex(token);
    const tokenId =
      typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `tok_${Date.now().toString(36)}${Math.floor(Math.random() * 1e9).toString(36)}`;
    const createdAt = new Date(nowMs);
    // SPEC-D1 D10 — both rows in one batch() on D1 (the Firestore
    // reference store keeps the two sequential creates).
    const ok = await store.createBotTokenPair(
      hash,
      { uid, tokenId, rooms, revoked: false, createdAt, lastUsedAt: null },
      tokenId,
      { name, rooms, tokenHash: hash, createdAt, lastUsedAt: null, revoked: false }
    );
    if (!ok) {
      return { status: 503, payload: { ok: false, error: 'تعذر إنشاء الرمز حالياً.' } };
    }
    return {
      status: 200,
      payload: { ok: true, token, tokenId, name, rooms },
    };
  } catch (e) {
    // SPEC-FIX4 defect 6 — a failed backend read is a 500,
    // never a wrong 404/403 or a silently skipped step. Only
    // the backend failure is caught; anything else propagates.
    if (isStoreError(e)) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر إنشاء الرمز حالياً.' },
      };
    }
    throw e;
  }
}

// Revocation is deliberately NOT gated on the kill-switch: revoking must
// always work, especially while the API is stopped.
// SPEC-DEVTOKENS §4.5 — the core revoke logic is owner-parametrised so
// the developer endpoint can revoke a target user's token through the
// same two-doc patch; revokeBotToken below keeps the owner behaviour
// exactly (same statuses, same messages).
export async function revokeBotTokenFor(
  storeOrRest: ChatStore | FirestoreRestDeps,
  ownerUid: string,
  tokenId: string
): Promise<BotTokenResult> {
  try {
    const store = asStore(storeOrRest);
    // REVIEW-FIX4 N2 — a failed revoke must not answer 200
    // `revoked: true` for a token that was never revoked.
    const result = await store.revokeBotToken(ownerUid, tokenId);
    if (result === 'not-found') {
      return { status: 404, payload: { ok: false, error: 'الرمز غير موجود.' } };
    }
    if (result === 'failed') {
      return { status: 503, payload: { ok: false, error: 'تعذر إبطال الرمز حالياً.' } };
    }
    return { status: 200, payload: { ok: true, tokenId, revoked: true } };
  } catch (e) {
    // SPEC-FIX4 defect 6 — a failed backend read is a 500,
    // never a wrong 404/403 or a silently skipped step. Only
    // the backend failure is caught; anything else propagates.
    if (isStoreError(e)) {
      return {
        status: 500,
        payload: { ok: false, error: 'تعذر إبطال الرمز حالياً.' },
      };
    }
    throw e;
  }
}

export async function revokeBotToken(
  env: any,
  body: { tokenId?: unknown },
  authHeader: string | null | undefined,
  deps: GuardDeps = {}
): Promise<BotTokenResult> {
  const uid = await requireIdTokenUid(authHeader, deps);
  if (!uid) {
    return { status: 401, payload: { ok: false, error: 'يلزم تسجيل الدخول أولاً.' } };
  }
  const store = await resolveChatStore(env, deps);
  if (!store) {
    return { status: 503, payload: { ok: false, error: 'الخدمة غير مهيأة حالياً.' } };
  }
  const tokenId = typeof body?.tokenId === 'string' ? body.tokenId.trim() : '';
  if (!tokenId) {
    return { status: 400, payload: { ok: false, error: 'معرّف الرمز غير صالح.' } };
  }
  return revokeBotTokenFor(store, uid, tokenId);
}

export async function onRequestGet(context: any): Promise<Response> {
  let result;
  try {
    const { listMyBotTokens } = await import('./_lib/rooms-api.ts');
    result = await listMyBotTokens(
      context?.env,
      context?.request?.headers?.get('authorization'),
      { kv: resolveKv(context?.env) }
    );
  } catch {
    return jsonResponse({ ok: false, error: 'تعذر تحميل الرموز حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}

export async function onRequestPost(context: any): Promise<Response> {
  let body: { name?: unknown; rooms?: unknown };
  try {
    body = (await context.request.json()) as { name?: unknown; rooms?: unknown };
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال بيانات الرمز بشكل صحيح.' }, 400);
  }
  let result;
  try {
    result = await createBotToken(
      context?.env,
      body,
      context?.request?.headers?.get('authorization')
    );
  } catch {
    // REVIEW-FIX4 N1 — defensive catch-all (see room-messages.ts).
    return jsonResponse({ ok: false, error: 'تعذر إنشاء الرمز حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}

export async function onRequestDelete(context: any): Promise<Response> {
  let body: { tokenId?: unknown };
  try {
    body = (await context.request.json()) as { tokenId?: unknown };
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال معرّف الرمز بشكل صحيح.' }, 400);
  }
  let result;
  try {
    result = await revokeBotToken(
      context?.env,
      body,
      context?.request?.headers?.get('authorization')
    );
  } catch {
    // REVIEW-FIX4 N1 — defensive catch-all (see room-messages.ts).
    return jsonResponse({ ok: false, error: 'تعذر إبطال الرمز حالياً.' }, 500);
  }
  return jsonResponse(result.payload, result.status);
}
