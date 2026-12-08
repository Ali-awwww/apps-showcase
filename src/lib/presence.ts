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

function comparePanelEntries(
  a: RoomMemberPanelEntry,
  b: RoomMemberPanelEntry
): number {
  if (a.isCreator !== b.isCreator) {
    return a.isCreator ? -1 : 1;
  }
  return a.name.localeCompare(b.name, 'ar');
}

/**
 * Combines approved member records and live room presence snapshots into two
 * non-overlapping lists for the Room Members drawer:
 * 1) `online`: currently inside the room page (green dot)
 * 2) `others`: remaining room members with their ranks
 */
export function partitionRoomMembersForPanel(
  members: RoomMemberRecord[],
  presences: RoomPresenceRecord[],
  nowMs: number = Date.now(),
  timeoutMs: number = PRESENCE_TIMEOUT_MS
): {
  online: RoomMemberPanelEntry[];
  others: RoomMemberPanelEntry[];
} {
  const removedIds = new Set(
    members.filter((m) => m.status === 'removed').map((m) => m.id)
  );
  const memberMap = new Map<string, RoomMemberRecord>();
  for (const m of members) {
    if (m.status === 'approved') {
      memberMap.set(m.id, m);
    }
  }

  const presenceMap = new Map<string, RoomPresenceRecord>();
  for (const p of presences) {
    if (!p.memberId || removedIds.has(p.memberId)) continue;
    presenceMap.set(p.memberId, p);
  }

  const allIds = new Set<string>([...memberMap.keys(), ...presenceMap.keys()]);
  const online: RoomMemberPanelEntry[] = [];
  const others: RoomMemberPanelEntry[] = [];

  for (const memberId of allIds) {
    if (removedIds.has(memberId)) continue;
    const member = memberMap.get(memberId);
    const presence = presenceMap.get(memberId);

    const name = (member?.name || presence?.name || '').trim();
    if (!name) continue;
    const rank = (member?.rank || presence?.rank || 'عضو').trim();
    const isCreator = member?.isCreator ?? presence?.isCreator ?? false;
    const isOnline = isPresenceCurrentlyOnline(presence, nowMs, timeoutMs);

    const avatar = normalizeAvatarIdentity({
      avatarType: presence?.avatarType ?? member?.avatarType,
      avatarIcon: presence?.avatarIcon ?? member?.avatarIcon,
      avatarUrl: presence?.avatarUrl ?? member?.avatarUrl,
    });

    const entry: RoomMemberPanelEntry = {
      memberId,
      name,
      rank,
      isCreator,
      isOnline,
      avatarType: avatar.avatarType,
      avatarIcon: avatar.avatarIcon,
      avatarUrl: avatar.avatarUrl,
      lastSeen: presence?.lastSeen ?? null,
    };

    if (isOnline) {
      online.push(entry);
    } else {
      others.push(entry);
    }
  }

  online.sort(comparePanelEntries);
  others.sort(comparePanelEntries);

  return { online, others };
}
