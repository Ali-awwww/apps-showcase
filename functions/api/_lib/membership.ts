// SPEC-FIX2-1.0.0 + SPEC-FIX3-1.0.0 — shared room-membership check
// for the ChatAPI server paths (bot tokens, room-messages read,
// webhook create, notify).
//
// Defect 3 (fix 2): the three paths only queried rooms/{roomId}/members
// for userId == uid with status 'approved', so a room CREATOR whose
// member doc is missing, carries a stale uid, or is marked 'removed'
// was rejected as a non-member. The room doc itself carries creatorUid,
// and the creator is definitionally an approved member — check it first
// and skip the member-doc lookup entirely for creators.
//
// Defect 4 (fix 3): the userId query ALSO misses real plain members:
// member docs created by legacy flows (pre-allowed allowlist docs,
// now deleted — see SPEC-RANKS-REMOVAL-1.0.0) may carry NO userId
// field — only the join/claim flows set it. The rules themselves
// resolve membership through a
// rooms/{roomId}/members/{memberId} (firestore.rules ~616-632).
//
// NOTE (FIX1, 2026-12-10): the message-write tolerance this comment
// used to cite (~866-869) is STALE — the current rules' create
// invariant (firestore.rules:813-815, RANKS-REMOVAL comment at
// 809-812) REQUIRES the member doc to carry 'userId' ==
// request.auth.uid, so a userId-less doc can no longer post. The
// pointer leg below keeps the tolerance ONLY for READ-path membership
// (this helper's job); the WRITE path enforces the invariant in
// resolveSenderMember (room-messages.ts, FIX1 B2), which rejects
// userId-less and other-uid docs on the pointer leg. Behaviour of
// this helper is UNCHANGED.
//
// Leg order (accept iff ANY leg holds):
//   1. Creator: room doc missing -> false; creatorUid == uid -> true.
//   2. MemberId pointer: read users/{uid}/rooms/{roomId}; if it carries
//      a string memberId, direct-read that member doc; accept iff the
//      doc exists AND status == 'approved' AND (userId is absent OR
//      userId == uid). A doc whose userId belongs to someone else is
//      NEVER accepted through this leg.
//   3. userId query (fallback, unchanged semantics): the existing
//      runQuery on rooms/{roomId}/members where userId == uid, true iff
//      some doc has status == 'approved' — for members whose synced
//      users/{uid}/rooms entry is missing entirely (legacy).
//
// Forgery analysis (see BUILD-FIX3.md for the full write-up): the
// users/{uid}/rooms entries are owner-writable under the rules
// (shape-only: isValidUserRoomEntry, no check that the memberId
// resolves to a doc owned by the writer), so a user CAN self-write an
// entry pointing at ANY member doc id they know. What stops that from
// granting membership is the member doc itself: a doc whose userId is
// another uid is rejected by leg 2, and leg 3 only matches the
// caller's own uid. The residual window is an UNCLAIMED legacy doc
// (no userId): pointing at it passes leg 2 for MEMBERSHIP (read path)
// only. It does NOT grant a send: the write path (resolveSenderMember,
// FIX1 B2) rejects userId-less docs, per the rules' create invariant
// (firestore.rules:813-815). The approval-time reclaim in
// approveJoinRequest binds userId onto the doc when the creator
// approves that person's join request. Member doc ids are
// Firestore auto-IDs (20 random chars, never sequential), so the
// pointer cannot be guessed; it must be learned, and learning it
// already requires listing the room's legacy unclaimed docs. This
// predicate is therefore exactly as strong as the rules' READ-path
// membership — the write path is deliberately stricter. No
// firestore.rules changes here.
import {
  firestoreRestGetDoc,
  firestoreRestListAll,
  type FirestoreDoc,
  type FirestoreRestDeps,
} from './firestore-rest.ts';

export type MembershipLeg = 'creator' | 'member-pointer' | 'user-query' | 'none';

export interface MembershipCheck {
  ok: boolean;
  leg: MembershipLeg;
}

// SPEC-FIX5 §6 Outcome B — same check as
// isApprovedMemberOrCreator, but also reports WHICH leg accepted the
// caller (or 'none'). Kept after the probe/diag removal (BUILD-FIX5-
// CLEANUP §2): a clean, tested seam with no logging in it, and the
// membership leg still matters for diagnosis and tests.
export async function checkMembershipWithLeg(
  rest: FirestoreRestDeps,
  roomId: string,
  uid: string,
  roomDoc?: FirestoreDoc | null
): Promise<MembershipCheck> {
  const room = roomDoc ?? (await firestoreRestGetDoc(rest, `rooms/${roomId}`));
  if (!room) return { ok: false, leg: 'none' };
  if (room.data.creatorUid === uid) return { ok: true, leg: 'creator' };
  // Leg 2 — memberId pointer (SPEC-FIX3 §3.2): resolve membership the
  // way the rules do.
  const entry = await firestoreRestGetDoc(rest, `users/${uid}/rooms/${roomId}`);
  const memberId =
    entry && typeof entry.data.memberId === 'string' ? entry.data.memberId : null;
  if (memberId) {
    const member = await firestoreRestGetDoc(rest, `rooms/${roomId}/members/${memberId}`);
    if (member && member.data.status === 'approved') {
      const owner = member.data.userId;
      // userId absent -> unclaimed pre-allowed doc: accept for
      // READ-path membership only (the write path enforces the
      // rules' create invariant separately — FIX1 B2). userId present
      // but someone else's -> never accept through this leg; fall
      // through to the query leg (which can only match the caller's
      // own uid).
      if (owner === undefined || owner === uid) return { ok: true, leg: 'member-pointer' };
    }
  }
  // Leg 3 — userId lookup fallback (unchanged semantics). SPEC-FIX5
  // H3: runQuery systematically returns 0 rows live (proven 18:18
  // +03 — the members runQuery returned 0 although 6 members exist),
  // so list the members subcollection (GET, proven live) and filter
  // in memory: accept iff some doc carries the caller's userId AND
  // status == 'approved'. A list failure throws FirestoreRestError
  // exactly as the old query failure did (500, never silent 403).
  const members = await firestoreRestListAll(rest, `rooms/${roomId}/members`);
  return members.some((doc) => doc.data.userId === uid && doc.data.status === 'approved')
    ? { ok: true, leg: 'user-query' }
    : { ok: false, leg: 'none' };
}

export async function isApprovedMemberOrCreator(
  rest: FirestoreRestDeps,
  roomId: string,
  uid: string,
  roomDoc?: FirestoreDoc | null
): Promise<boolean> {
  return (await checkMembershipWithLeg(rest, roomId, uid, roomDoc)).ok;
}
