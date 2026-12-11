// SPEC-LAUNCH-ITEM3 §4 — self-service account delete (client).
// DELETE /api/account — the server cascades every D1 row + the
// Firebase Auth login and writes the audit log. No body: the target is
// the caller, proven by the Bearer <redacted> token.
import { ApiError, apiFetch, type ApiFetchDeps } from './apiClient';

export interface DeleteOwnAccountResult {
  uid: string;
  username: string;
  counts: Record<string, number>;
  authDeleted: boolean;
  alreadyDeleted?: boolean;
  logId: string;
}

export interface BlockingRoom {
  id: string;
  name: string;
}

export class DeleteOwnAccountBlockedError extends Error {
  readonly rooms: BlockingRoom[];

  constructor(message: string, rooms: BlockingRoom[]) {
    super(message);
    this.name = 'DeleteOwnAccountBlockedError';
    this.rooms = rooms;
  }
}

export async function deleteOwnAccount(
  deps?: ApiFetchDeps & { timeoutMs?: number }
): Promise<DeleteOwnAccountResult> {
  // SPEC-DELUSER-FIX2 §5 slice 2 — the DELETE gets a 30 s deadline
  // (Ali's 2G round-trips run 5–10 s; 30 s leaves headroom for a
  // healthy slow delete while a hung one still surfaces). Tests may
  // pass a shorter timeoutMs through deps.
  let payload: Record<string, unknown>;
  try {
    payload = await apiFetch('/api/account', {
      method: 'DELETE',
      ...deps,
      timeoutMs: deps?.timeoutMs ?? 30_000,
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      const roomsRaw = err.payload?.rooms;
      const rooms = Array.isArray(roomsRaw)
        ? (roomsRaw as Record<string, unknown>[])
            .filter(
              (r) => typeof r.id === 'string' && typeof r.name === 'string'
            )
            .map((r) => ({ id: r.id as string, name: r.name as string }))
        : [];
      throw new DeleteOwnAccountBlockedError(err.message, rooms);
    }
    throw err;
  }
  const counts =
    payload.counts && typeof payload.counts === 'object'
      ? (payload.counts as Record<string, unknown>)
      : {};
  const numericCounts: Record<string, number> = {};
  for (const [k, v] of Object.entries(counts)) {
    numericCounts[k] = typeof v === 'number' ? v : 0;
  }
  return {
    uid: typeof payload.uid === 'string' ? payload.uid : '',
    username: typeof payload.username === 'string' ? payload.username : '',
    counts: numericCounts,
    authDeleted: payload.authDeleted === true,
    ...(payload.alreadyDeleted === true ? { alreadyDeleted: true } : {}),
    logId: typeof payload.logId === 'string' ? payload.logId : '',
  };
}
