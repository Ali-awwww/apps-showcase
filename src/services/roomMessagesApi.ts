// SPEC-CHATAPI-1.0.0 §9 F2 — read-API client (for agents and for the
// manual check flow). Polling recommendation: every 5 seconds or
// slower; the server rejects polls faster than 2 seconds (429).
import { auth } from '../lib/firebase';
import { ApiError } from './apiClient';

export interface ApiRoomMessage {
  id: string;
  senderName: string;
  memberId?: string;
  senderUid?: string;
  senderAvatarType?: string;
  senderAvatarIcon?: string;
  senderAvatarUrl?: string;
  text: string;
  ts: string | null;
  edited?: boolean;
  replyToMessageId?: string;
  mentions: string[];
  media?: {
    mediaType: string;
    mediaUrl: string;
    mediaThumbUrl?: string;
    mediaDurationSec?: number;
  };
}

export interface ApiRoomMessagesPage {
  roomId: string;
  roomName: string;
  messages: ApiRoomMessage[];
  hasMore: boolean;
  nextCursor: string | null;
}

export interface RoomMessagesApiDeps {
  fetchImpl?: typeof fetch;
  // Bearer value: a static bot token (`chat_...`) or a Firebase ID
  // token. When omitted, the signed-in user's ID token is used.
  authToken?: () => Promise<string>;
}

export const RECOMMENDED_POLL_INTERVAL_MS = 5000;

export async function fetchRoomMessagesPage(
  roomId: string,
  options: { after?: string; limit?: number } = {},
  deps?: RoomMessagesApiDeps
): Promise<ApiRoomMessagesPage> {
  const trimmed = roomId.trim();
  if (!trimmed) throw new Error('معرّف الغرفة غير صالح.');
  const fetchImpl = deps?.fetchImpl ?? fetch;
  const token = deps?.authToken
    ? await deps.authToken()
    : await (async () => {
        const user = auth.currentUser;
        if (!user) throw new Error('يلزم تسجيل الدخول أولاً.');
        return user.getIdToken();
      })();
  const params = new URLSearchParams({ roomId: trimmed });
  if (options.after) params.set('after', options.after);
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  const res = await fetchImpl(`/api/room-messages?${params.toString()}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const payload = (await res.json()) as Record<string, unknown>;
  if (!res.ok) {
    // B1 (fix round D1-1.0.1): the status travels with the error, so
    // the poller can tell a dead cursor (400 — recover by full reload)
    // from a 429 or a 500. A plain Error discarded that distinction.
    throw new ApiError(
      res.status,
      typeof payload.error === 'string' ? payload.error : 'تعذر قراءة الرسائل.'
    );
  }
  if (!Array.isArray(payload.messages)) {
    throw new Error('تعذر قراءة الرسائل.');
  }
  return {
    roomId: typeof payload.roomId === 'string' ? payload.roomId : trimmed,
    roomName: typeof payload.roomName === 'string' ? payload.roomName : trimmed,
    messages: payload.messages as ApiRoomMessage[],
    hasMore: payload.hasMore === true,
    nextCursor:
      typeof payload.nextCursor === 'string' ? payload.nextCursor : null,
  };
}

// Poll for messages newer than `after` (null = first page). Returns the
// new messages only; throws on 429 so the caller can back off.
export async function pollNewRoomMessages(
  roomId: string,
  after: string | null,
  deps?: RoomMessagesApiDeps
): Promise<{ messages: ApiRoomMessage[]; cursor: string | null }> {
  const page = await fetchRoomMessagesPage(
    roomId,
    after ? { after, limit: 100 } : { limit: 50 },
    deps
  );
  const messages = page.messages;
  const cursor =
    messages.length > 0
      ? (messages[messages.length - 1]?.id ?? after)
      : (page.nextCursor ?? after);
  return { messages, cursor };
}
