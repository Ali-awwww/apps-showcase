import {
  normalizeAvatarIdentity,
  type AvatarType,
  type PresetAvatarIconId,
} from './avatars';
import type { RoomMemberRecord } from '../services/rooms';

export const PRESENCE_HEARTBEAT_MS = 60_000;
export const PRESENCE_TIMEOUT_MS = 120_000;
export const PRESENCE_CLOCK_TICK_MS = 15_000;

export interface RoomPresenceRecord {
  id: string;
  memberId: string;
  uid: string;
  name: string;
  isCreator: boolean;
  isOnline: boolean;
  avatarType?: AvatarType;
  avatarIcon?: string;
  avatarUrl?: string;
  roomCode: string;
  lastSeen: Date | null;
  // SPEC-TYPING-1.0.0 §3.2: carried by the 30 s presence poll too,
  // but the indicator reads from the 5 s version tick instead.
  typingUntil?: Date | null;
}

// SPEC-TYPING-1.0.0 §3.4/§4.3/§5 — typing indicator: pure helpers,
// no network. A beat lives 5 s; the client sends one at most every
// 3 s while typing; the line shows at most two names.
export const TYPING_TTL_MS = 5000;
export const TYPING_HEARTBEAT_MS = 3000;
export const TYPING_MAX_NAMES = 2;

export interface TypingEntry {
  memberId: string;
  name: string;
  typingUntil: string | Date | null;
}

export function isTypingActive(
  typingUntil: string | Date | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!typingUntil) return false;
  const ms =
    typingUntil instanceof Date
      ? typingUntil.getTime()
      : Date.parse(typingUntil);
  return Number.isFinite(ms) && ms > nowMs;
}

/** Throttle gate for typing beats: first beat at once, then one per heartbeat. */
export function typingBeatDue(
  lastSentMs: number | null,
  nowMs: number,
  intervalMs: number = TYPING_HEARTBEAT_MS
): boolean {
  return lastSentMs === null || nowMs - lastSentMs >= intervalMs;
}

/** Who the viewer should see typing: everyone except the viewer, still within TTL. */
export function visibleTypingNames(
  entries: TypingEntry[],
  selfMemberId: string | null | undefined,
  nowMs: number = Date.now()
): string[] {
  return entries
    .filter(
      (e) => e.memberId !== selfMemberId && isTypingActive(e.typingUntil, nowMs)
    )
    .map((e) => e.name);
}

/** One line, Arabic first, at most two names + «وآخرون». No text ever. */
export function formatTypingText(names: string[]): string {
  const shown = names.slice(0, TYPING_MAX_NAMES);
  if (shown.length === 0) return '';
  if (shown.length === 1) return `${shown[0]} يكتب...`;
  if (names.length <= TYPING_MAX_NAMES)
    return `${shown[0]} و${shown[1]} يكتبان...`;
  return `${shown[0]} و${shown[1]} وآخرون يكتبون...`;
}

export interface RoomMemberPanelEntry {
  memberId: string;
  name: string;
  isCreator: boolean;
  isOnline: boolean;
  avatarType: AvatarType;
  avatarIcon: PresetAvatarIconId;
  avatarUrl?: string;
  lastSeen: Date | null;
}

export function isPresenceCurrentlyOnline(
  presence: Pick<RoomPresenceRecord, 'isOnline' | 'lastSeen'> | null | undefined,
  nowMs: number = Date.now(),
  timeoutMs: number = PRESENCE_TIMEOUT_MS
): boolean {
  if (!presence || !presence.isOnline) {
    return false;
  }
  if (!presence.lastSeen) {
    return true;
  }
  const ageMs = nowMs - presence.lastSeen.getTime();
  return ageMs <= timeoutMs;
}

function normalizePersonName(name: string): string {
  return name.trim().toLowerCase();
}

/**
 * Dedupes member docs by person (SPEC-SCR §3.6.3.3): the key is the
 * userId when present, else the normalized name. The creator doc wins
 * over any other doc for the same person; otherwise the first doc wins.
 * Removed docs never survive. Two different people who share a name
 * (different userIds) stay separate.
 */
export function dedupeRoomMembers(
  members: RoomMemberRecord[]
): RoomMemberRecord[] {
  const byPerson = new Map<string, RoomMemberRecord>();
  for (const m of members) {
    if (m.status !== 'approved') continue;
    const key = m.userId
      ? `uid:${m.userId}`
      : `name:${normalizePersonName(m.name)}`;
    const existing = byPerson.get(key);
    if (!existing) {
      byPerson.set(key, m);
      continue;
    }
    if (m.isCreator && !existing.isCreator) {
      byPerson.set(key, m);
    }
  }
  return [...byPerson.values()];
}

/**
 * The one member order used everywhere (SPEC-SCR §3.6.3.2/6): creator
 * first, then by name.
 */
export function compareMembersForDisplay(
  a: RoomMemberRecord,
  b: RoomMemberRecord
): number {
  if (a.isCreator !== b.isCreator) {
    return a.isCreator ? -1 : 1;
  }
  return a.name.localeCompare(b.name, 'ar');
}

/**
 * One unified, deduped, ordered member list for every view (SPEC-SCR
 * §3.6.3.1-3): one entry per distinct person, creator first, then name.
 * Presence merges onto the surviving entry — by its own doc
 * id, or by any doc id of the same person (e.g. the duplicate doc before
 * the B self-heal runs). A presence record with no approved member doc
 * behind it conjures no entry.
 */
export function buildMemberPanelEntries(
  members: RoomMemberRecord[],
  presences: RoomPresenceRecord[],
  nowMs: number = Date.now(),
  timeoutMs: number = PRESENCE_TIMEOUT_MS
): RoomMemberPanelEntry[] {
  const survivors = [...dedupeRoomMembers(members)].sort((a, b) =>
    compareMembersForDisplay(a, b)
  );

  const personKey = (m: RoomMemberRecord): string =>
    m.userId ? `uid:${m.userId}` : `name:${normalizePersonName(m.name)}`;
  const survivorByPerson = new Map<string, RoomMemberRecord>();
  for (const s of survivors) {
    survivorByPerson.set(personKey(s), s);
  }
  const survivorByDocId = new Map<string, RoomMemberRecord>();
  for (const m of members) {
    if (m.status !== 'approved') continue;
    const survivor = survivorByPerson.get(personKey(m));
    if (survivor) survivorByDocId.set(m.id, survivor);
  }

  const presenceBySurvivorId = new Map<string, RoomPresenceRecord>();
  for (const p of presences) {
    if (!p.memberId) continue;
    const survivor = survivorByDocId.get(p.memberId);
    if (!survivor) continue;
    const prev = presenceBySurvivorId.get(survivor.id);
    if (!prev || isPresenceCurrentlyOnline(p, nowMs, timeoutMs)) {
      presenceBySurvivorId.set(survivor.id, p);
    }
  }

  return survivors.map((member) => {
    const presence = presenceBySurvivorId.get(member.id);
    const avatar = normalizeAvatarIdentity({
      avatarType: presence?.avatarType ?? member?.avatarType,
      avatarIcon: presence?.avatarIcon ?? member?.avatarIcon,
      avatarUrl: presence?.avatarUrl ?? member?.avatarUrl,
    });
    return {
      memberId: member.id,
      name: member.name,
      isCreator: member.isCreator,
      isOnline: isPresenceCurrentlyOnline(presence, nowMs, timeoutMs),
      avatarType: avatar.avatarType,
      avatarIcon: avatar.avatarIcon,
      avatarUrl: avatar.avatarUrl,
      lastSeen: presence?.lastSeen ?? null,
    };
  });
}

/**
 * The full member set plus its online/offline views, all in the same
 * order. `online` is a filtered view of `all` — never a different set —
 * and `others` is the offline remainder. Presence is only a dot on the
 * row, never a separate list.
 */
export function partitionRoomMembersForPanel(
  members: RoomMemberRecord[],
  presences: RoomPresenceRecord[],
  nowMs: number = Date.now(),
  timeoutMs: number = PRESENCE_TIMEOUT_MS
): {
  all: RoomMemberPanelEntry[];
  online: RoomMemberPanelEntry[];
  others: RoomMemberPanelEntry[];
} {
  const all = buildMemberPanelEntries(members, presences, nowMs, timeoutMs);
  return {
    all,
    online: all.filter((e) => e.isOnline),
    others: all.filter((e) => !e.isOnline),
  };
}
