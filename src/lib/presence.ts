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
  rank: string;
  isCreator: boolean;
  isOnline: boolean;
  avatarType?: AvatarType;
  avatarIcon?: string;
  avatarUrl?: string;
  roomCode: string;
  lastSeen: Date | null;
}

export interface RoomMemberPanelEntry {
  memberId: string;
  name: string;
  rank: string;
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

function rankIndex(rank: string, ranks?: string[]): number {
  if (!ranks || ranks.length === 0) return Number.MAX_SAFE_INTEGER;
  const idx = ranks.indexOf(rank);
  return idx === -1 ? Number.MAX_SAFE_INTEGER : idx;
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
 * first, then by the room's rank list (not alphabetical rank names), then
 * by name. Without a rank list the order falls back to creator, then name.
 */
export function compareMembersForDisplay(
  a: RoomMemberRecord,
  b: RoomMemberRecord,
  ranks?: string[]
): number {
  if (a.isCreator !== b.isCreator) {
    return a.isCreator ? -1 : 1;
  }
  const aRank = rankIndex(a.rank, ranks);
  const bRank = rankIndex(b.rank, ranks);
  if (aRank !== bRank) return aRank - bRank;
  return a.name.localeCompare(b.name, 'ar');
}

/**
 * One unified, deduped, ordered member list for every view (SPEC-SCR
 * §3.6.3.1-3): one entry per distinct person, creator first, then rank,
 * then name. Presence merges onto the surviving entry — by its own doc
 * id, or by any doc id of the same person (e.g. the duplicate doc before
 * the B self-heal runs). A presence record with no approved member doc
 * behind it conjures no entry.
 */
export function buildMemberPanelEntries(
  members: RoomMemberRecord[],
  presences: RoomPresenceRecord[],
  nowMs: number = Date.now(),
  timeoutMs: number = PRESENCE_TIMEOUT_MS,
  ranks?: string[]
): RoomMemberPanelEntry[] {
  const survivors = [...dedupeRoomMembers(members)].sort((a, b) =>
    compareMembersForDisplay(a, b, ranks)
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
      rank: member.rank,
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
  timeoutMs: number = PRESENCE_TIMEOUT_MS,
  ranks?: string[]
): {
  all: RoomMemberPanelEntry[];
  online: RoomMemberPanelEntry[];
  others: RoomMemberPanelEntry[];
} {
  const all = buildMemberPanelEntries(members, presences, nowMs, timeoutMs, ranks);
  return {
    all,
    online: all.filter((e) => e.isOnline),
    others: all.filter((e) => !e.isOnline),
  };
}
