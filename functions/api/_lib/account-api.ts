// SPEC-LAUNCH-ITEM3 §4 — self-service account delete.
//
// DELETE /api/account: the signed-in user deletes THEIR OWN account.
// The pipeline is the developer delete pipeline (SPEC-DELUSER-1.0.0)
// with the caller as the target: creator-block, service-account
// precondition, D1 cascade, per-room maintenance, Firebase Auth delete,
// audit log. The differences are the gate (a verified ID token, never
// a developer check — the dev endpoint explicitly forbids self-delete)
// and the audit action names (user-self-* instead of dev-user-*).
//
// What this does NOT do (same limits as the dev path, stated honestly
// in the privacy page): it does not delete media files from Supabase
// storage (no server-side storage delete exists), and a room creator
// is blocked until their rooms are gone (rooms are deleted by the
// developer only — deleting one would destroy other members' chats).
import { isStoreError } from './chat-store.ts';
import { writeUserDeleteAudit } from './dev-api.ts';
import {
  clearRoomLatestIfDeleted,
  bumpMessagesVersionBestEffort,
} from './room-messages.ts';
import {
  deleteFirebaseAuthUser,
  getServiceAccountAccessTokenDetailed,
  type JwtSigner,
} from './service-account.ts';
import {
  resolveChatStore,
  verifyFirebaseIdTokenClaims,
  type GuardDeps,
} from './notify-guard.ts';
import { resolveKv } from './kv-d1.ts';

export interface AccountApiResult {
  status: number;
  payload: Record<string, unknown>;
}

export interface AccountApiDeps extends GuardDeps {
  kv?: any;
  // Test seam for the service-account JWT signer (same as DevApiDeps).
  signJwt?: JwtSigner;
}

function err(
  status: number,
  error: string,
  code?: string
): AccountApiResult {
  return {
    status,
    payload: { ok: false, error, ...(code ? { code } : {}) },
  };
}

// How fresh the sign-in behind a self-delete must be (auth_time).
export const SELF_DELETE_MAX_AUTH_AGE_SECONDS = 10 * 60;

const ZERO_COUNTS = {
  users: 0,
  usernames: 0,
  userRooms: 0,
  roomMembers: 0,
  presence: 0,
  iconClaims: 0,
  joinRequests: 0,
  botTokens: 0,
  userBotTokens: 0,
  webhooks: 0,
  webhookSecrets: 0,
  roomMessages: 0,
  decisions: 0,
  memberHistory: 0,
  reports: 0,
};

export async function deleteOwnAccount(
  env: any,
  authHeader: string | null | undefined,
  deps: AccountApiDeps = {}
): Promise<AccountApiResult> {
  const nowMs = deps.nowMs ?? Date.now();
  try {
    const store = await resolveChatStore(env, deps);
    if (!store) {
      return err(503, 'الخدمة غير مهيأة حالياً.', 'internal');
    }
    // 1. The caller IS the target: the uid comes from the verified ID
    // token, never from the path or body — a caller can only ever
    // delete their own account.
    const header = (authHeader ?? '').trim();
    const idToken = header.toLowerCase().startsWith('bearer ')
      ? header.slice(7).trim()
      : '';
    const claims =
      idToken && !idToken.startsWith('chat_')
        ? await verifyFirebaseIdTokenClaims(idToken, deps)
        : null;
    if (!claims) {
      return err(401, 'يلزم تسجيل الدخول أولاً.', 'unauthenticated');
    }
    const uid = claims.uid;
    // Fresh-sign-in gate: deleting an account is irreversible, so a
    // long-lived session (or a stolen refreshed token) must not be
    // enough. The verified token's auth_time is the last actual
    // sign-in — refreshing the token does not move it — and it must
    // be at most 10 minutes old. Missing/implausible auth_time fails
    // closed the same way.
    const nowSec = Math.floor(nowMs / 1000);
    if (
      claims.authTimeSec === null ||
      nowSec - claims.authTimeSec > SELF_DELETE_MAX_AUTH_AGE_SECONDS ||
      claims.authTimeSec - nowSec > 60
    ) {
      return err(
        401,
        'لأمان حسابك، سجّل الخروج ثم سجّل الدخول من جديد، ثم أعد محاولة حذف الحساب.',
        'reauth-required'
      );
    }
    const target = await store.getUser(uid);
    const username =
      target && typeof target.data.username === 'string'
        ? target.data.username
        : uid;
    if (!target) {
      // No D1 row. Either a retry after a partial delete (the D1 leg
      // already ran) or an incomplete/orphan account. The token itself
      // proves the Firebase Auth user still exists, so finish the Auth
      // leg — unlike the dev flow there is no audit marker to consult,
      // and none is needed: the caller can only delete themselves.
      const sa = await getServiceAccountAccessTokenDetailed(env, deps);
      if (!sa.token) {
        const code = sa.reason ?? 'sa_exchange';
        await writeUserDeleteAudit(store, {
          action: 'user-self-delete-blocked',
          developerUid: uid,
          developerUsername: username,
          targetId: uid,
          targetLabel: username,
          details: JSON.stringify({ code }),
          nowMs,
        });
        return {
          status: 503,
          payload: {
            ok: false,
            error: 'خدمة حذف حسابات الدخول غير مهيأة حالياً.',
            code,
          },
        };
      }
      const auth = await deleteFirebaseAuthUser(env, uid, {
        ...deps,
        accessToken: sa.token,
      });
      if (auth === 'unavailable') {
        const logId = await writeUserDeleteAudit(store, {
          action: 'user-self-delete-partial',
          developerUid: uid,
          developerUsername: username,
          targetId: uid,
          targetLabel: username,
          details: JSON.stringify({ authDeleted: false, counts: null }),
          nowMs,
        });
        return {
          status: 502,
          payload: {
            ok: false,
            error:
              'تم حذف بيانات الحساب من قاعدة البيانات، لكن تعذّر حذف حساب الدخول (Firebase Auth). أعد المحاولة لحذف حساب الدخول.',
            partial: {
              d1Deleted: true,
              authDeleted: false,
              counts: null,
              uid,
              username,
            },
            logId,
          },
        };
      }
      // 'deleted' or 'not-found' (Auth user already gone).
      const logId = await writeUserDeleteAudit(store, {
        action: 'user-self-deleted',
        developerUid: uid,
        developerUsername: username,
        targetId: uid,
        targetLabel: username,
        details: JSON.stringify({ authDeleted: true, counts: null }),
        nowMs,
      });
      return {
        status: 200,
        payload: {
          ok: true,
          deleted: true,
          uid,
          username,
          counts: { ...ZERO_COUNTS },
          authDeleted: true,
          d1Deleted: false,
          alreadyDeleted: true,
          logId,
        },
      };
    }
    // The developer account is never deletable through this endpoint
    // (same belt-and-braces pair as deleteDevUser).
    const devConfig = await store.getDeveloperConfig();
    if (devConfig && devConfig.data.uid === uid) {
      return err(403, 'لا يمكن حذف حساب المطوّر.', 'forbidden');
    }
    if (target.data.isDeveloper === true) {
      return err(403, 'لا يمكن حذف حساب المطوّر.', 'forbidden');
    }
    // Creator-block: refuse loudly, never orphan rooms.
    const createdRooms = await store.listRoomsByCreatorUid(uid);
    if (createdRooms.length > 0) {
      const shown = createdRooms.slice(0, 5);
      const names = shown
        .map((r: any) =>
          typeof r.data.name === 'string' && r.data.name ? r.data.name : r.id
        )
        .map((n: string) => `«${n}»`)
        .join('، ');
      const overflow =
        createdRooms.length > 5
          ? ` و${createdRooms.length - 5} غرف أخرى`
          : '';
      return {
        status: 409,
        payload: {
          ok: false,
          code: 'creator-block',
          error: `لا يمكن حذف هذا الحساب لأنه منشئ الغرف التالية: ${names}${overflow}. احذف هذه الغرف أولاً ثم أعد المحاولة.`,
          rooms: shown.map((r: any) => ({
            id: r.id,
            name:
              typeof r.data.name === 'string' && r.data.name
                ? r.data.name
                : r.id,
          })),
        },
      };
    }
    // Service-account precondition BEFORE any D1 write: deleting the
    // rows while knowing Auth cannot be deleted would manufacture the
    // partial state on purpose. Fail closed, delete nothing.
    const sa = await getServiceAccountAccessTokenDetailed(env, deps);
    if (!sa.token) {
      const code = sa.reason ?? 'sa_exchange';
      await writeUserDeleteAudit(store, {
        action: 'user-self-delete-blocked',
        developerUid: uid,
        developerUsername: username,
        targetId: uid,
        targetLabel: username,
        details: JSON.stringify({ code }),
        nowMs,
      });
      return {
        status: 503,
        payload: {
          ok: false,
          error: 'خدمة حذف حسابات الدخول غير مهيأة حالياً.',
          code,
        },
      };
    }
    const accessToken = sa.token;
    // 2. D1 cascade (one batch — atomicity is the rollback).
    // Collect the target's (room, message) pairs FIRST: the cascade
    // deletes the rows, and the per-room maintenance below needs them
    // (SPEC-DELUSER-ROOMS §B2).
    const userMessages: Array<{ roomId: string; messageId: string }> =
      await store.listUserMessageRefs(uid);
    const counts = await store.deleteUserCascade(uid);
    // 2b. Per-room maintenance for every room the target posted in —
    // the same maintenance the message-delete path uses. Best effort
    // on purpose: the cascade already succeeded.
    for (const m of userMessages) {
      await clearRoomLatestIfDeleted(
        deps.kv ?? resolveKv(env),
        m.roomId,
        m.messageId
      );
    }
    for (const roomId of [...new Set(userMessages.map((m) => m.roomId))]) {
      await bumpMessagesVersionBestEffort(store, roomId);
    }
    // 3. Firebase Auth delete (USER_NOT_FOUND is idempotent success).
    const auth = await deleteFirebaseAuthUser(env, uid, {
      ...deps,
      accessToken,
    });
    if (auth === 'unavailable') {
      // 4b. Partial: D1 is gone, Auth failed. Do NOT roll back (there
      // is nothing to roll back to); the retry rule recovers it — the
      // token still verifies, so the next call takes the no-D1-row
      // branch above and finishes the Auth leg.
      const logId = await writeUserDeleteAudit(store, {
        action: 'user-self-delete-partial',
        developerUid: uid,
        developerUsername: username,
        targetId: uid,
        targetLabel: username,
        details: JSON.stringify({ authDeleted: false, counts }),
        nowMs,
      });
      return {
        status: 502,
        payload: {
          ok: false,
          error:
            'تم حذف بيانات الحساب من قاعدة البيانات، لكن تعذّر حذف حساب الدخول (Firebase Auth). أعد المحاولة لحذف حساب الدخول.',
          partial: {
            d1Deleted: true,
            authDeleted: false,
            counts,
            uid,
            username,
          },
          logId,
        },
      };
    }
    // 4. Audit (best-effort, never breaks the operation).
    const logId = await writeUserDeleteAudit(store, {
      action: 'user-self-deleted',
      developerUid: uid,
      developerUsername: username,
      targetId: uid,
      targetLabel: username,
      details: JSON.stringify({ authDeleted: true, counts }),
      nowMs,
    });
    return {
      status: 200,
      payload: {
        ok: true,
        deleted: true,
        uid,
        username,
        counts,
        authDeleted: true,
        logId,
      },
    };
  } catch (e) {
    if (isStoreError(e)) return err(500, 'تعذر حذف الحساب حالياً.', 'internal');
    throw e;
  }
}
