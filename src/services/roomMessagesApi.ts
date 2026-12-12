// SPEC-CHATAPI-1.0.0 §9 F2 — read-API client (for agents and for the
// manual check flow). Polling recommendation: every 5 seconds or
// slower; the server rejects polls faster than 2 seconds (429).
import { apiFetch } from './apiClient';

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
  options: { after?: string; limit?: number; latest?: boolean; senderUid?: string } = {},
  deps?: RoomMessagesApiDeps
): Promise<ApiRoomMessagesPage> {
  const trimmed = roomId.trim();
  if (!trimmed) throw new Error('معرّف الغرفة غير صالح.');
  const params = new URLSearchParams({ roomId: trimmed });
  if (options.after) params.set('after', options.after);
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  if (options.latest) params.set('latest', '1');
  if (options.senderUid) params.set('senderUid', options.senderUid);
  // Msgload fix: route through apiFetch for its shared deadline
  // (token refresh + fetch). The old bare fetch had NO timeout, so a
  // hung 2G+VPN request blocked the poller indefinitely. 45 s fits a
  // slow link; ApiError status still travels (400 vs 429 vs 500).
  const payload = await apiFetch(`/api/room-messages?${params.toString()}`, {
    fetchImpl: deps?.fetchImpl,
    getIdToken: deps?.authToken,
    timeoutMs: 45_000,
    defaultError: 'تعذر قراءة الرسائل.',
  });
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
