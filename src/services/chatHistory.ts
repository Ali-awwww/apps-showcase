// Chat history persistence (cycle 6, backlog 279/297): the assistant's
// conversation used to live only in useState, and the server session id
// was regenerated on every page load — so a reload lost the visible
// conversation AND orphaned the server-side KV session (24h TTL), leaving
// the server holding a session no visitor could ever return to. Both are
// now stored in localStorage: the session id (stable, so the server
// session is reused) and the last 20 displayed messages.
//
// Only the visitor's own chat about public apps is stored, on their own
// device; nothing new leaves the browser (each new message is still sent
// to /api/chat exactly as before, and the server still builds the model
// history from its own KV session — a stored transcript is display-only
// and is never sent back, so a forged 'assistant' turn can never be
// injected). All storage access is guarded: private mode, disabled
// storage or a corrupt entry just falls back to a fresh conversation.
//
// Honest limit: the server session still expires after 24h while the
// local transcript can live longer — after expiry the model no longer
// sees the old turns, though the visitor still sees them on screen.

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

export const CHAT_SESSION_STORAGE_KEY = 'muadh-chat-session-v1';
export const CHAT_HISTORY_STORAGE_KEY = 'muadh-chat-history-v1';

const SESSION_ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const MAX_STORED_MESSAGES = 20;
const MAX_STORED_TEXT_CHARS = 2000;
const MAX_STORED_ID_CHARS = 80;

type ChatStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;

function freshSessionId(): string {
  try {
    const id = globalThis.crypto?.randomUUID?.();
    if (typeof id === 'string' && SESSION_ID_RE.test(id)) {
      return id;
    }
  } catch {
    // No crypto.randomUUID (old browser, non-secure context) — fall back.
  }
  return `sess-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

// The stable session id for this browser. A stored id is reused only
// when it matches the server's own format (same check as chat.ts);
// anything else (first visit, corrupt/tampered value) gets a fresh id,
// which is then stored for the next visit.
export function loadOrCreateSessionId(storage: ChatStorage): string {
  try {
    const stored = storage?.getItem(CHAT_SESSION_STORAGE_KEY);
    if (typeof stored === 'string' && SESSION_ID_RE.test(stored.trim())) {
      return stored.trim();
    }
    const id = freshSessionId();
    try {
      storage?.setItem(CHAT_SESSION_STORAGE_KEY, id);
    } catch {
      // Storage unavailable (private mode): use the id for this visit
      // only. Nothing breaks — the next visit just starts a new session.
    }
    return id;
  } catch {
    return freshSessionId();
  }
}

function isStoredMessage(value: unknown): value is ChatMessage {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const m = value as Partial<ChatMessage>;
  return (
    typeof m.id === 'string' &&
    m.id.length > 0 &&
    (m.role === 'user' || m.role === 'assistant') &&
    typeof m.text === 'string' &&
    m.text.length > 0
  );
}

// The displayed transcript, or null when there is nothing valid stored
// (first visit, cleared storage, corrupt JSON). Only well-formed turns
// survive; anything else is dropped, never rendered.
export function loadStoredMessages(storage: ChatStorage): ChatMessage[] | null {
  try {
    const raw = storage?.getItem(CHAT_HISTORY_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return null;
    }
    const messages = parsed
      .filter(isStoredMessage)
      .map((m) => ({
        id: m.id.slice(0, MAX_STORED_ID_CHARS),
        role: m.role,
        text: m.text.slice(0, MAX_STORED_TEXT_CHARS),
      }))
      .slice(-MAX_STORED_MESSAGES);
    return messages.length > 0 ? messages : null;
  } catch {
    return null;
  }
}

export function saveStoredMessages(
  storage: ChatStorage,
  messages: ChatMessage[]
): void {
  if (!storage) {
    return;
  }
  try {
    const trimmed = messages.slice(-MAX_STORED_MESSAGES).map((m) => ({
      id: m.id.slice(0, MAX_STORED_ID_CHARS),
      role: m.role,
      text: m.text.slice(0, MAX_STORED_TEXT_CHARS),
    }));
    storage.setItem(CHAT_HISTORY_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Storage full/unavailable — the conversation just is not persisted.
  }
}

export function clearStoredMessages(storage: ChatStorage): void {
  try {
    storage?.removeItem(CHAT_HISTORY_STORAGE_KEY);
  } catch {
    // Ignore: the in-memory conversation is cleared by the caller anyway.
  }
}
