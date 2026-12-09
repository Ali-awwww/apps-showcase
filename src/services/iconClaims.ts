// SPEC-CHATAPI-1.0.0 §9 F5 — per-room icon reservation: one preset
// icon per member per room. The claim doc is the atomic lock (same
// pattern as the username claims): rooms/{roomId}/iconClaims/{iconId}
// = { memberId, userId, createdAt }. Change is three sequential steps
// (create claim → update member avatarIcon → delete old claim), never
// one batch — rules cannot see same-batch writes (§3.3).
import { deleteDoc, doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { isPresetAvatarIconId, PRESET_AVATAR_ICONS, type PresetAvatarIconId } from '../lib/avatars';

export interface IconClaim {
  iconId: string;
  memberId: string;
  userId: string;
}

export interface RoomMemberIconLike {
  id: string;
  userId?: string;
  avatarType?: string;
  avatarIcon?: string;
  status: 'approved' | 'removed';
}

// Icons already taken in the room, from the loaded member list — no
// extra reads (SPEC §9 F5). Uploaded images are outside reservation.
export function usedIconsFromMembers(
  members: RoomMemberIconLike[]
): Map<string, string> {
  const used = new Map<string, string>();
  for (const m of members) {
    if (m.status !== 'approved') continue;
    if (m.avatarType !== undefined && m.avatarType !== 'icon') continue;
    if (m.avatarIcon && isPresetAvatarIconId(m.avatarIcon)) {
      if (!used.has(m.avatarIcon)) used.set(m.avatarIcon, m.id);
    }
  }
  return used;
}

export function isIconAvailable(
  iconId: string,
  members: RoomMemberIconLike[],
  selfMemberId?: string
): boolean {
  const used = usedIconsFromMembers(members);
  const holder = used.get(iconId);
  if (holder === undefined) return true;
  return selfMemberId !== undefined && holder === selfMemberId;
}

// Free icons in preset order (the member's own icon counts as free).
export function freeIconsForMember(
  members: RoomMemberIconLike[],
  selfMemberId?: string
): PresetAvatarIconId[] {
  return PRESET_AVATAR_ICONS.filter((item) =>
    isIconAvailable(item.id, members, selfMemberId)
  ).map((item) => item.id);
}

// Join-time pick: the profile icon when free, else the first free icon,
// else null (the member keeps their icon and is prompted in-room).
export function chooseIconForJoin(
  members: RoomMemberIconLike[],
  profileIcon: string | undefined
): PresetAvatarIconId | null {
  if (profileIcon && isPresetAvatarIconId(profileIcon) && isIconAvailable(profileIcon, members)) {
    return profileIcon;
  }
  const free = freeIconsForMember(members);
  return free.length > 0 ? (free[0] ?? null) : null;
}

// NOTE (REV-B1): there used to be a findOrphanClaims helper here.
// It is deleted, not left: the rules deny ALL client reads of
// iconClaims (allow get, list: if false), so no client can ever list
// claims to clean them — the helper could never work, and keeping it
// described a safety net that does not exist. The only cleanup paths
// that exist are: changeOwnRoomIcon deleting the old claim below,
// releaseIconClaim after removeMember, and the rules' stale-claim
// delete (member gone or no longer approved).

export interface ChangeIconDeps {
  getUid?: () => string;
  createClaim?: (roomId: string, claim: IconClaim) => Promise<void>;
  updateMemberIcon?: (
    roomId: string,
    memberId: string,
    iconId: string
  ) => Promise<void>;
  deleteClaim?: (roomId: string, iconId: string) => Promise<void>;
  readMemberIcon?: (
    roomId: string,
    memberId: string
  ) => Promise<{ avatarIcon?: string; avatarType?: string } | null>;
  // REV-B1: the caller's already-loaded current icon (RoomPage holds
  // the live member doc). This is the production path — it needs no
  // extra read and no injected reader. When set to a preset icon it
  // wins over readMemberIcon; when absent, readMemberIcon is used.
  currentIconId?: string;
}

async function defaultCreateClaim(roomId: string, claim: IconClaim): Promise<void> {
  const ref = doc(db, 'rooms', roomId, 'iconClaims', claim.iconId);
  const snap = await getDoc(ref);
  if (snap.exists()) {
    // Idempotent for the owner: re-claiming my own icon is a no-op.
    const data = snap.data();
    if (data.memberId === claim.memberId) return;
    throw new Error('هذه الأيقونة مستخدمة في هذه الغرفة.');
  }
  await setDoc(ref, {
    memberId: claim.memberId,
    userId: claim.userId,
    createdAt: serverTimestamp(),
  });
}

async function defaultUpdateMemberIcon(
  roomId: string,
  memberId: string,
  iconId: string
): Promise<void> {
  await updateDoc(doc(db, 'rooms', roomId, 'members', memberId), {
    avatarType: 'icon',
    avatarIcon: iconId,
    updatedAt: serverTimestamp(),
  });
}

async function defaultDeleteClaim(roomId: string, iconId: string): Promise<void> {
  await deleteDoc(doc(db, 'rooms', roomId, 'iconClaims', iconId));
}

// Three sequential steps (§3.3 — never one batch): claim the new icon,
// move the member onto it, release the old claim. If step 2 fails the
// new claim is rolled back immediately so it never strands.
export async function changeOwnRoomIcon(
  roomId: string,
  memberId: string,
  newIconId: string,
  deps?: ChangeIconDeps
): Promise<{ previousIconId: string | null }> {
  const trimmedRoom = roomId.trim();
  const trimmedMember = memberId.trim();
  if (!trimmedRoom || !trimmedMember) {
    throw new Error('معرّف الغرفة أو العضوية غير صالح.');
  }
  if (!isPresetAvatarIconId(newIconId)) {
    throw new Error('الأيقونة غير صالحة.');
  }
  const uid = deps?.getUid ? deps.getUid() : auth.currentUser?.uid;
  if (!uid) throw new Error('يلزم تسجيل الدخول أولاً.');
  const createClaim = deps?.createClaim ?? defaultCreateClaim;
  const updateMemberIcon = deps?.updateMemberIcon ?? defaultUpdateMemberIcon;
  const deleteClaim = deps?.deleteClaim ?? defaultDeleteClaim;

  let previousIconId: string | null = null;
  // REV-B1: the previous icon comes from the caller's loaded member
  // doc first (no extra read); otherwise from the injected reader.
  // Without either, the old claim cannot be found and is not released.
  if (deps?.currentIconId && isPresetAvatarIconId(deps.currentIconId)) {
    previousIconId = deps.currentIconId;
  } else if (deps?.readMemberIcon) {
    const current = await deps.readMemberIcon(trimmedRoom, trimmedMember);
    if (current?.avatarType === 'icon' && current.avatarIcon) {
      previousIconId = current.avatarIcon;
    }
  }
  if (previousIconId === newIconId) return { previousIconId };

  try {
    await createClaim(trimmedRoom, {
      iconId: newIconId,
      memberId: trimmedMember,
      userId: uid,
    });
  } catch {
    // The claim is the atomic lock: a failed create means someone else
    // holds this icon (rules reject the duplicate create). Say so in
    // plain words instead of leaking the raw error.
    throw new Error('هذه الأيقونة مستخدمة في هذه الغرفة.');
  }
  try {
    await updateMemberIcon(trimmedRoom, trimmedMember, newIconId);
  } catch (err) {
    // Roll back the new claim — a stranded claim would block the icon.
    try {
      await deleteClaim(trimmedRoom, newIconId);
    } catch {
      // Best effort; the claim owner may delete their own claim (rules
      // allow the owner to delete it).
    }
    throw err;
  }
  if (previousIconId && previousIconId !== newIconId) {
    try {
      await deleteClaim(trimmedRoom, previousIconId);
    } catch {
      // Best effort; the owner can delete their own stale claim later
      // (rules allow the claim owner to delete it).
    }
  }
  return { previousIconId };
}

// Best-effort claim at join/claim time: if the icon is already taken,
// do nothing (the member keeps the icon and is prompted in-room to
// pick a free one) — joining must never fail over an icon.
export async function ensureIconClaim(
  roomId: string,
  memberId: string,
  userId: string,
  iconId: string,
  deps?: ChangeIconDeps
): Promise<boolean> {
  if (!isPresetAvatarIconId(iconId)) return false;
  const createClaim = deps?.createClaim ?? defaultCreateClaim;
  try {
    await createClaim(roomId.trim(), { iconId, memberId: memberId.trim(), userId });
    return true;
  } catch {
    return false;
  }
}

// Release a member's claim (best effort, e.g. after removeMember).
export async function releaseIconClaim(
  roomId: string,
  iconId: string,
  deps?: ChangeIconDeps
): Promise<void> {
  if (!isPresetAvatarIconId(iconId)) return;
  const deleteClaim = deps?.deleteClaim ?? defaultDeleteClaim;
  try {
    await deleteClaim(roomId.trim(), iconId);
  } catch {
    // Best effort; the stale-claim rule covers it.
  }
}
