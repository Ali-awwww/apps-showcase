// SPEC-NOTIF-1.1.0 §9 F4 (B7) — per-user master switch route.
// POST /api/push-settings { enabled: boolean } writes the caller's
// own push_settings row; GET returns the resolved switch (a missing
// row means enabled) plus whether the user has any subscription saved.
// NOTE: the spec §6 file list names only push-subscriptions and
// push-mutes; this thin route exists because the AccountPage master
// switch (B7) must write push_settings somewhere — the same thin-route
// pattern, no new behaviour beyond the §8 accessors.
import {
  authenticatePushRoute,
  pushJsonResponse,
  type GuardDeps,
} from './_lib/push-route-auth.ts';

export interface PushSettingsResult {
  status: number;
  payload: Record<string, unknown>;
}

export interface PushSettingsDeps extends GuardDeps {
  nowMs?: number;
}

export async function handlePushSettingsPost(
  env: any,
  body: { enabled?: unknown },
  authHeader: string | null | undefined,
  deps: PushSettingsDeps = {}
): Promise<PushSettingsResult> {
  const authed = await authenticatePushRoute(env, authHeader, deps);
  if ('error' in authed) return authed.error;
  if (typeof body?.enabled !== 'boolean') {
    return { status: 400, payload: { ok: false, error: 'قيمة المفتاح غير صالحة.' } };
  }
  await authed.store.putPushSetting(authed.uid, body.enabled, deps.nowMs ?? Date.now());
  return { status: 200, payload: { ok: true, enabled: body.enabled } };
}

export async function handlePushSettingsGet(
  env: any,
  authHeader: string | null | undefined,
  deps: PushSettingsDeps = {}
): Promise<PushSettingsResult> {
  const authed = await authenticatePushRoute(env, authHeader, deps);
  if ('error' in authed) return authed.error;
  const setting = await authed.store.getPushSetting(authed.uid);
  const subs = await authed.store.listPushSubscriptions(authed.uid);
  return {
    status: 200,
    payload: { ok: true, enabled: setting !== false, subscribed: subs.length > 0 },
  };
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
    return pushJsonResponse({ ok: false, error: 'يرجى إرسال قيمة المفتاح بشكل صحيح.' }, 400);
  }
  let result: PushSettingsResult;
  try {
    result = await handlePushSettingsPost(
      context?.env,
      body,
      context?.request?.headers?.get('authorization'),
      {}
    );
  } catch {
    return pushJsonResponse({ ok: false, error: 'تعذر تغيير الإعداد حالياً.' }, 500);
  }
  return pushJsonResponse(result.payload, result.status);
}

export async function onRequestGet(context: any): Promise<Response> {
  let result: PushSettingsResult;
  try {
    result = await handlePushSettingsGet(
      context?.env,
      context?.request?.headers?.get('authorization'),
      {}
    );
  } catch {
    return pushJsonResponse({ ok: false, error: 'تعذر قراءة الإعداد حالياً.' }, 500);
  }
  return pushJsonResponse(result.payload, result.status);
}
