// SPEC-CHATAPI-1.0.0 §9 F3 — @mentions: extract `@username` tokens,
// resolve them to member uids (username first, display name fallback,
// Q3), count unread mentions against lastReadAt, and drive the
// composer @-picker. Pure except the room resolver, which reads the
// public username claims (usernames/{sha256}) — the only place a
// member's username is readable (user profiles are owner-only).
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { usernameToHashId } from './auth';export interface MentionCandidate {
  uid: string;
  username?: string;
  displayName?: string;
  // Only approved members can be mentioned (Q3 / SPEC §9 F3).
  status?: string;
}

export const MAX_MENTIONS_PER_MESSAGE = 10;

const MENTION_TOKEN_PATTERN =
  /(?:^|[\s.,;:!?()\[\]«»"'“”‘’،؛؟])@([\p{L}\p{M}\p{N}_.\\-]{2,32})/gu;

// All @-tokens in the text, in order of appearance, deduped.
export function extractMentionTokens(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of text.matchAll(MENTION_TOKEN_PATTERN)) {
    const token = match[1] ?? '';
    const key = token.toLowerCase();
    if (token && !seen.has(key)) {
      seen.add(key);
      out.push(token);
    }
  }
  return out;
}

// Resolve @-tokens to uids: username first, display name as fallback.
// Never the sender, never a non-approved member, max 10, order of
// appearance preserved.
export function resolveMentions(
  text: string,
  members: MentionCandidate[],
  selfUid: string
): string[] {
  const tokens = extractMentionTokens(text);
  const approved = members.filter(
    (m) => m.status === undefined || m.status === 'approved'
  );
  const byUsername = new Map<string, string>();
  const byDisplayName = new Map<string, string>();
  const byFirstName = new Map<string, string>();
  for (const m of approved) {
    if (m.uid === selfUid) continue;
    const uname = (m.username ?? '').trim().toLowerCase();
    if (uname && !byUsername.has(uname)) byUsername.set(uname, m.uid);
    const dname = (m.displayName ?? '').trim().toLowerCase();
    if (dname && !byDisplayName.has(dname)) byDisplayName.set(dname, m.uid);
    // Display names are often multi-word («علي أبو معاذ») and a @-token
    // is a single word — the first word is a valid mention handle too.
    const first = dname.split(/\s+/)[0] ?? '';
    if (first && first !== dname && !byFirstName.has(first)) {
      byFirstName.set(first, m.uid);
    }
  }
  const out: string[] = [];
  for (const token of tokens) {
    const key = token.toLowerCase();
    const uid =
      byUsername.get(key) ?? byDisplayName.get(key) ?? byFirstName.get(key);
    if (uid && !out.includes(uid)) {
      out.push(uid);
      if (out.length >= MAX_MENTIONS_PER_MESSAGE) break;
    }
  }
  return out;
}

export interface MentionMessageLike {
  id: string;
  mentions?: string[];
  ts: Date | null;
}

export function countUnreadMentions(
  messages: MentionMessageLike[],
  uid: string,
  lastReadAt: Date | null
): number {
  const after = lastReadAt ? lastReadAt.getTime() : 0;
  let count = 0;
  for (const m of messages) {
    if (!m.mentions?.includes(uid)) continue;
    const ts = m.ts ? m.ts.getTime() : 0;
    if (ts > after) count++;
  }
  return count;
}

export function findFirstUnreadMentionId(
  messages: MentionMessageLike[],
  uid: string,
  lastReadAt: Date | null
): string | null {
  const after = lastReadAt ? lastReadAt.getTime() : 0;
  const sorted = [...messages].sort((a, b) => {
    const ta = a.ts ? a.ts.getTime() : 0;
    const tb = b.ts ? b.ts.getTime() : 0;
    return ta - tb;
  });
  for (const m of sorted) {
    if (!m.mentions?.includes(uid)) continue;
    const ts = m.ts ? m.ts.getTime() : 0;
    if (ts > after) return m.id;
  }
  return null;
}

// Composer @-picker: the partial word after a trailing `@` at the end
// of the text (null when the user is not typing a mention).
export function getMentionPickerQuery(text: string): string | null {
  const match = text.match(/@([\p{L}\p{M}\p{N}_.\\-]{0,32})$/u);
  if (!match) return null;
  // The `@` must start a token (start of text or after whitespace/punctuation).
  const atIndex = text.lastIndexOf('@');
  if (atIndex > 0 && !/[\s.,;:!?()\[\]«»"'“”‘’،؛؟]/.test(text[atIndex - 1])) {
    return null;
  }
  return match[1] ?? '';
}

export function filterMentionPickerMembers(
  members: MentionCandidate[],
  query: string,
  selfUid: string
): MentionCandidate[] {
  const q = query.trim().toLowerCase();
  return members.filter((m) => {
    if (m.uid === selfUid) return false;
    if (m.status !== undefined && m.status !== 'approved') return false;
    if (!q) return true;
    const uname = (m.username ?? '').toLowerCase();
    const dname = (m.displayName ?? '').toLowerCase();
    return uname.startsWith(q) || dname.startsWith(q);
  });
}

// Replace the trailing `@partial` with `@username ` (picker choice).
export function applyMentionChoice(text: string, username: string): string {
  const atIndex = text.lastIndexOf('@');
  if (atIndex < 0) return text;
  return `${text.slice(0, atIndex)}@${username} `;
}

// lastReadAt is written at most once per 30 seconds (SPEC §8).
export const LAST_READ_THROTTLE_MS = 30 * 1000;

export function shouldMarkRoomAsRead(
  lastWriteMs: number | null,
  nowMs: number
): boolean {
  return lastWriteMs === null || nowMs - lastWriteMs >= LAST_READ_THROTTLE_MS;
}

export interface RoomMemberForMentions {
  userId?: string;
  name: string;
  status: 'approved' | 'removed';
}

export interface ResolveRoomMentionsDeps {
  // Map a lowercased username to its uid via the public claim doc.
  readUsernameUid?: (usernameLower: string) => Promise<string | null>;
}

async function defaultReadUsernameUid(usernameLower: string): Promise<string | null> {
  try {
    const hashId = await usernameToHashId(usernameLower);
    const snap = await getDoc(doc(db, 'usernames', hashId));
    if (!snap.exists()) return null;
    const data = snap.data();
    return typeof data.uid === 'string' ? data.uid : null;
  } catch {
    return null;
  }
}

// Full room resolution (async): @username via the public username claim
// (a member's username is not on the member doc, and user profiles are
// owner-only), display name as fallback from the loaded member list.
// Only approved members, never the sender, max 10, order preserved.
export async function resolveRoomMentions(
  text: string,
  members: RoomMemberForMentions[],
  selfUid: string,
  deps?: ResolveRoomMentionsDeps
): Promise<string[]> {
  const tokens = extractMentionTokens(text);
  const readUsernameUid = deps?.readUsernameUid ?? defaultReadUsernameUid;
  const approved = members.filter((m) => m.status === 'approved');
  const out: string[] = [];
  for (const token of tokens) {
    const key = token.toLowerCase();
    let uid: string | null = null;
    try {
      const claimed = await readUsernameUid(key);
      if (
        claimed &&
        claimed !== selfUid &&
        approved.some((m) => m.userId === claimed)
      ) {
        uid = claimed;
      }
    } catch {
      uid = null;
    }
    if (!uid) {
      // Display-name fallback: full name first, then its first word
      // (multi-word Arabic names — «علي أبو معاذ» is mentioned as @علي).
      const byName =
        approved.find(
          (m) =>
            m.userId &&
            m.userId !== selfUid &&
            m.name.trim().toLowerCase() === key
        ) ??
        approved.find(
          (m) =>
            m.userId &&
            m.userId !== selfUid &&
            (m.name.trim().toLowerCase().split(/\s+/)[0] ?? '') === key &&
            m.name.trim().toLowerCase() !== key
        );
      if (byName?.userId) uid = byName.userId;
    }
    if (uid && !out.includes(uid)) {
      out.push(uid);
      if (out.length >= MAX_MENTIONS_PER_MESSAGE) break;
    }
  }
  return out;
}

export interface UnreadMentionCountDeps {
  // Return the room's messages that mention uid (ts filtering happens here).
  queryMentions?: (
    roomId: string,
    roomCode: string,
    uid: string
  ) => Promise<MentionMessageLike[]>;
}

async function defaultQueryMentions(
  roomId: string,
  roomCode: string,
  uid: string
): Promise<MentionMessageLike[]> {
  // Single-field array-contains query only (no composite index needed);
  // roomCode + ts are filtered client-side below.
  const q = query(
    collection(db, 'rooms', roomId, 'messages'),
    where('mentions', 'array-contains', uid)
  );
  const snap = await getDocs(q);
  const out: MentionMessageLike[] = [];
  for (const d of snap.docs) {
    const data = d.data();
    if (data.roomCode !== roomCode) continue;
    const ts =
      data.ts && typeof (data.ts as { toDate?: unknown }).toDate === 'function'
        ? (data.ts as { toDate: () => Date }).toDate()
        : null;
    const mentions = Array.isArray(data.mentions)
      ? (data.mentions as unknown[]).filter((m): m is string => typeof m === 'string')
      : [];
    out.push({ id: d.id, mentions, ts });
  }
  return out;
}

// Unread mention counts per room, for the RoomsPage «@» badge.
export async function fetchUnreadMentionCounts(
  uid: string,
  rooms: Array<{ roomId: string; roomCode: string; lastReadAt?: Date | null }>,
  deps?: UnreadMentionCountDeps
): Promise<Map<string, number>> {
  const queryMentions = deps?.queryMentions ?? defaultQueryMentions;
  const counts = new Map<string, number>();
  for (const room of rooms) {
    if (!room.roomCode) {
      counts.set(room.roomId, 0);
      continue;
    }
    try {
      const messages = await queryMentions(room.roomId, room.roomCode, uid);
      counts.set(
        room.roomId,
        countUnreadMentions(messages, uid, room.lastReadAt ?? null)
      );
    } catch {
      counts.set(room.roomId, 0);
    }
  }
  return counts;
}
