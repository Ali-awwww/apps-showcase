// Requirement C — resume where you left off (SPEC-SCR §3).
// Per account, localStorage only (keyed by uid; no new Firestore
// collections): the last room the user had open, the reading position
// (window scroll) inside that room, and any unsent message draft for it.
import type { UserRoomRecord } from './auth';

export interface ResumeState {
  roomId: string;
  roomName: string;
  scrollY: number;
  draft: string;
  updatedAt: number;
}

export interface ResumeStore {
  get(uid: string): string | null;
  set(uid: string, raw: string): void;
  remove(uid: string): void;
}

export function resumeStorageKey(uid: string): string {
  return `apps_showcase_resume_v1:${uid}`;
}

function defaultResumeStore(): ResumeStore {
  const key = (uid: string) => resumeStorageKey(uid);
  return {
    get: (uid) => {
      try {
        if (typeof window === 'undefined') return null;
        return window.localStorage.getItem(key(uid));
      } catch {
        return null;
      }
    },
    set: (uid, raw) => {
      try {
        if (typeof window === 'undefined') return;
        window.localStorage.setItem(key(uid), raw);
      } catch {
        // Ignore storage unavailability.
      }
    },
    remove: (uid) => {
      try {
        if (typeof window === 'undefined') return;
        window.localStorage.removeItem(key(uid));
      } catch {
        // Ignore storage unavailability.
      }
    },
  };
}

export function readResumeState(
  uid: string,
  store: ResumeStore = defaultResumeStore()
): ResumeState | null {
  let raw: string | null;
  try {
    raw = store.get(uid);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const data = parsed as Record<string, unknown>;
  if (typeof data.roomId !== 'string' || !data.roomId.trim()) return null;
  const scrollY =
    typeof data.scrollY === 'number' && Number.isFinite(data.scrollY)
      ? Math.max(0, data.scrollY)
      : 0;
  return {
    roomId: data.roomId,
    roomName: typeof data.roomName === 'string' ? data.roomName : '',
    scrollY,
    draft: typeof data.draft === 'string' ? data.draft : '',
    updatedAt:
      typeof data.updatedAt === 'number' && Number.isFinite(data.updatedAt)
        ? data.updatedAt
        : 0,
  };
}

export function saveResumeState(
  uid: string,
  state: ResumeState,
  store: ResumeStore = defaultResumeStore()
): void {
  const normalized: ResumeState = {
    roomId: state.roomId,
    roomName: state.roomName,
    scrollY:
      typeof state.scrollY === 'number' && Number.isFinite(state.scrollY)
        ? Math.max(0, state.scrollY)
        : 0,
    draft: typeof state.draft === 'string' ? state.draft : '',
    updatedAt:
      typeof state.updatedAt === 'number' && Number.isFinite(state.updatedAt)
        ? state.updatedAt
        : Date.now(),
  };
  try {
    store.set(uid, JSON.stringify(normalized));
  } catch {
    // Ignore storage unavailability.
  }
}

export function clearResumeState(
  uid: string,
  store: ResumeStore = defaultResumeStore()
): void {
  try {
    store.remove(uid);
  } catch {
    // Ignore storage unavailability.
  }
}

export function clearResumeDraft(
  uid: string,
  store: ResumeStore = defaultResumeStore()
): void {
  const current = readResumeState(uid, store);
  if (!current) return;
  saveResumeState(uid, { ...current, draft: '' }, store);
}

/**
 * The «متابعة من حيث توقفت» entry is shown only while the user is still
 * a member or creator of that room (from synced userRooms). Any other
 * state (pending / rejected / removed / room gone) drops the entry
 * silently — never an error, never a dead link.
 */
export function resolveResumeEntry(
  resume: ResumeState | null,
  userRooms: Pick<UserRoomRecord, 'roomId' | 'role'>[]
): ResumeState | null {
  if (!resume) return null;
  const entry = userRooms.find((item) => item.roomId === resume.roomId);
  if (!entry) return null;
  if (entry.role !== 'member' && entry.role !== 'creator') return null;
  return resume;
}
