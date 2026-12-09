// SPEC-CHATAPI-1.0.0 §9 F1 — static bot tokens: POST creates one (max 5
// active per account, Q2 — no scope edit after creation, revoke +
// create new), DELETE revokes it on both docs. The full token text is
// returned exactly once and never stored — only its SHA-256 hash lives
// in botTokens/{hash} (server-only; rules deny all client access).
import {
  firestoreRestCreate,
  firestoreRestGetDoc,
  firestoreRestList,
  firestoreRestPatch,
  firestoreRestRunQuery,
  type FirestoreRestDeps,
} from './_lib/firestore-rest.ts';
import {
  isChatApiFlagEnabled,
  resolveRestDeps,
  sha256Hex,
  verifyFirebaseIdToken,
  type GuardDeps,
} from './_lib/notify-guard.ts';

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

async function isApprovedMember(
  rest: FirestoreRestDeps,
  roomId: string,
  uid: string
): Promise<boolean> {
  const docs = await firestoreRestRunQuery(rest, `rooms/${roomId}`, {
    from: [{ collectionId: 'members' }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'userId' },
        op: 'EQUAL',
        value: { stringValue: uid },
      },
    },
    limit: 5,
  });
  return docs.some((doc) => doc.data.status === 'approved');
}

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
  const rest = await resolveRestDeps(env, deps);
  if (!rest) {
    return { status: 503, payload: { ok: false, error: 'الخدمة غير مهيأة حالياً.' } };
  }
  if (!(await isChatApiFlagEnabled(rest, 'readApiEnabled'))) {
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
  // Scope may only cover rooms the caller is an approved member of.
  for (const roomId of rooms) {
    const room = await firestoreRestGetDoc(rest, `rooms/${roomId}`);
    if (!room || !(await isApprovedMember(rest, roomId, uid))) {
      return {
        status: 400,
        payload: { ok: false, error: 'إحدى الغرف غير موجودة أو لست عضواً فيها.' },
      };
    }
  }
  const existing = await firestoreRestList(rest, `users/${uid}/botTokens`);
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
  const okHash = await firestoreRestCreate(rest, 'botTokens', hash, {
    uid,
    tokenId,
    rooms,
    revoked: false,
    createdAt,
    lastUsedAt: null,
  });
  const okUser = await firestoreRestCreate(rest, `users/${uid}/botTokens`, tokenId, {
    name,
    rooms,
    tokenHash: hash,
    createdAt,
    lastUsedAt: null,
    revoked: false,
  });
  if (!okHash || !okUser) {
    return { status: 503, payload: { ok: false, error: 'تعذر إنشاء الرمز حالياً.' } };
  }
  return {
    status: 200,
    payload: { ok: true, token, tokenId, name, rooms },
  };
}

// Revocation is deliberately NOT gated on the kill-switch: revoking must
// always work, especially while the API is stopped.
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
  const rest = await resolveRestDeps(env, deps);
  if (!rest) {
    return { status: 503, payload: { ok: false, error: 'الخدمة غير مهيأة حالياً.' } };
  }
  const tokenId = typeof body?.tokenId === 'string' ? body.tokenId.trim() : '';
  if (!tokenId) {
    return { status: 400, payload: { ok: false, error: 'معرّف الرمز غير صالح.' } };
  }
  const userDoc = await firestoreRestGetDoc(rest, `users/${uid}/botTokens/${tokenId}`);
  if (!userDoc) {
    return { status: 404, payload: { ok: false, error: 'الرمز غير موجود.' } };
  }
  await firestoreRestPatch(rest, `users/${uid}/botTokens/${tokenId}`, { revoked: true });
  const hash = typeof userDoc.data.tokenHash === 'string' ? userDoc.data.tokenHash : null;
  if (hash) {
    await firestoreRestPatch(rest, `botTokens/${hash}`, { revoked: true });
  }
  return { status: 200, payload: { ok: true, tokenId, revoked: true } };
}

export async function onRequestPost(context: any): Promise<Response> {
  let body: { name?: unknown; rooms?: unknown };
  try {
    body = (await context.request.json()) as { name?: unknown; rooms?: unknown };
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال بيانات الرمز بشكل صحيح.' }, 400);
  }
  const result = await createBotToken(
    context?.env,
    body,
    context?.request?.headers?.get('authorization')
  );
  return jsonResponse(result.payload, result.status);
}

export async function onRequestDelete(context: any): Promise<Response> {
  let body: { tokenId?: unknown };
  try {
    body = (await context.request.json()) as { tokenId?: unknown };
  } catch {
    return jsonResponse({ ok: false, error: 'يرجى إرسال معرّف الرمز بشكل صحيح.' }, 400);
  }
  const result = await revokeBotToken(
    context?.env,
    body,
    context?.request?.headers?.get('authorization')
  );
  return jsonResponse(result.payload, result.status);
}
