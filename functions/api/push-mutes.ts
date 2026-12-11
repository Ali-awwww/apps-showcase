// SPEC-NOTIF-1.1.0 §6/§9 F4 (B5, B12) — per-room mute routes.
// POST /api/push-mutes { roomId, muted? } — mute (default) or unmute
// this room for the calling user only. DELETE removes the mute row.
// The caller must be an approved member (or the creator) of the room:
// muting is a member's own decision, and a non-member learns nothing
// beyond a 403. Muting one room never touches another room or member.
import { isApprovedMemberOrCreator } from './_lib/membership.ts';
import {
  authenticatePushRoute,
  pushJsonResponse,
  type GuardDeps,
} from './_lib/push-route-auth.ts';

export interface PushMuteResult {
  status: number;
  payload: Record<string, unknown>;
}

export interface PushMuteDeps extends GuardDeps {
  nowMs?: number;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function validRoomId(body: { roomId?: unknown }): string | null {
  const roomId = typeof body?.roomId === 'string' ? body.roomId.trim() : '';
  return ID_PATTERN.test(roomId) ? roomId : null;
}

export async function handlePushMutePost(
  env: any,
  body: { roomId?: unknown; muted?: unknown },
  authHeader: string | null | undefined,
  deps: PushMuteDeps = {}
): Promise<PushMuteResult> {
  const authed = await authenticatePushRoute(env, authHeader, deps);
  if ('error' in authed) return authed.error;
  const roomId = validRoomId(body);
  if (!roomId) {
    return { status: 400, payload: { ok: false, error: 'معرّف الغرفة غير صالح.' } };
  }
  if (!(await isApprovedMemberOrCreator(authed.store, roomId, authed.uid))) {
    return { status: 403, payload: { ok: false, error: 'لست عضواً معتمداً في هذه الغرفة.' } };
  }
  const muted = body?.muted === undefined ? true : body.muted === true;
  await authed.store.putPushMute(authed.uid, roomId, muted, deps.nowMs ?? Date.now());
  return { status: 200, payload: { ok: true, muted } };
}

export async function handlePushMuteDelete(
  env: any,
  body: { roomId?: unknown },
  authHeader: string | null | undefined,
  deps: PushMuteDeps = {}
): Promise<PushMuteResult> {
  const authed = await authenticatePushRoute(env, authHeader, deps);
  if ('error' in authed) return authed.error;
  const roomId = validRoomId(body);
  if (!roomId) {
    return { status: 400, payload: { ok: false, error: 'معرّف الغرفة غير صالح.' } };
  }
  if (!(await isApprovedMemberOrCreator(authed.store, roomId, authed.uid))) {
    return { status: 403, payload: { ok: false, error: 'لست عضواً معتمداً في هذه الغرفة.' } };
  }
  await authed.store.deletePushMute(authed.uid, roomId);
  return { status: 200, payload: { ok: true, muted: false } };
}

// GET /api/push-mutes?roomId=... — the bell's initial state in RoomPage.
export async function handlePushMuteGet(
  env: any,
  roomId: unknown,
  authHeader: string | null | undefined,
  deps: PushMuteDeps = {}
): Promise<PushMuteResult> {
  const authed = await authenticatePushRoute(env, authHeader, deps);
  if ('error' in authed) return authed.error;
  const valid = validRoomId({ roomId });
  if (!valid) {
    return { status: 400, payload: { ok: false, error: 'معرّف الغرفة غير صالح.' } };
  }
  if (!(await isApprovedMemberOrCreator(authed.store, valid, authed.uid))) {
    return { status: 403, payload: { ok: false, error: 'لست عضواً معتمداً في هذه الغرفة.' } };
  }
  const muted = await authed.store.getPushMute(authed.uid, valid);
  return { status: 200, payload: { ok: true, muted: muted === true } };
}

async function readBody(request: any): Promise<Record<string, unknown> | null> {
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function onRequestPost(context: any): Promise<Response> {
  const body = await readBody(context.request);
  if (!body) {
    return pushJsonResponse({ ok: false, error: 'يرجى إرسال معرّف الغرفة بشكل صحيح.' }, 400);
  }
  let result: PushMuteResult;
  try {
    result = await handlePushMutePost(
      context?.env,
      body,
      context?.request?.headers?.get('authorization'),
      {}
    );
  } catch {
    return pushJsonResponse({ ok: false, error: 'تعذر تغيير الكتم حالياً.' }, 500);
  }
  return pushJsonResponse(result.payload, result.status);
}

export async function onRequestDelete(context: any): Promise<Response> {
  const body = await readBody(context.request);
  if (!body) {
    return pushJsonResponse({ ok: false, error: 'يرجى إرسال معرّف الغرفة بشكل صحيح.' }, 400);
  }
  let result: PushMuteResult;
  try {
    result = await handlePushMuteDelete(
      context?.env,
      body,
      context?.request?.headers?.get('authorization'),
      {}
    );
  } catch {
    return pushJsonResponse({ ok: false, error: 'تعذر إلغاء الكتم حالياً.' }, 500);
  }
  return pushJsonResponse(result.payload, result.status);
}

export async function onRequestGet(context: any): Promise<Response> {
  let result: PushMuteResult;
  try {
    const roomId = new URL(context.request.url).searchParams.get('roomId');
    result = await handlePushMuteGet(
      context?.env,
      roomId,
      context?.request?.headers?.get('authorization'),
      {}
    );
  } catch {
    return pushJsonResponse({ ok: false, error: 'تعذر قراءة الكتم حالياً.' }, 500);
  }
  return pushJsonResponse(result.payload, result.status);
}
