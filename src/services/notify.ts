// SPEC-CHATAPI-1.0.0 §3.2 (M7) — the sender's client calls /api/notify
// right after a message write succeeds. The call is fire-and-forget:
// it never blocks the message, never throws, and retries silently
// (3 attempts, 1s + 3s backoff). If it fails entirely, the message is
// still there — the next poll reads it from Firestore and the next
// message's notify refreshes the pointer.
import { auth } from '../lib/firebase';

export interface NotifyDeps {
  fetchImpl?: typeof fetch;
  getIdToken?: () => Promise<string | null>;
  apiBase?: string;
  sleep?: (ms: number) => Promise<void>;
}

const RETRY_DELAYS_MS = [1000, 3000];

export async function notifyMessageCreated(
  roomId: string,
  messageId: string,
  deps: NotifyDeps = {}
): Promise<boolean> {
  if (!roomId || !messageId) return false;
  try {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const idToken = deps.getIdToken
      ? await deps.getIdToken()
      : await auth.currentUser?.getIdToken();
    if (!idToken) return false;
    const sleep =
      deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const base = deps.apiBase ?? '';
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const res = await fetchImpl(`${base}/api/notify`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ roomId, messageId }),
        });
        if (res.ok) return true;
        // A 4xx is a real rejection (wrong author / not a member) —
        // retrying it is pointless.
        if (res.status >= 400 && res.status < 500) return false;
      } catch {
        // Network failure — retry below.
      }
      if (attempt < 3) await sleep(RETRY_DELAYS_MS[attempt - 1] ?? 5000);
    }
    return false;
  } catch {
    return false;
  }
}
