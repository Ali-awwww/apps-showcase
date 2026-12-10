// SPEC-FIX2-1.0.0 — shared room-membership check for the ChatAPI
// server paths (bot tokens, room-messages read, webhook create).
//
// Defect 3: the three paths only queried rooms/{roomId}/members for
// userId == uid with status 'approved', so a room CREATOR whose member
// doc is missing, carries a stale uid, or is marked 'removed' was
// rejected as a non-member. The room doc itself carries creatorUid, and
// the creator is definitionally an approved member — check it first
// and skip the member-doc lookup entirely for creators.
//
// Non-creator semantics are unchanged: an approved member doc is
// required; a non-member or removed member is still rejected.
import {
  firestoreRestGetDoc,
  firestoreRestRunQuery,
  type FirestoreDoc,
  type FirestoreRestDeps,
} from './firestore-rest.ts';

export async function isApprovedMemberOrCreator(
  rest: FirestoreRestDeps,
  roomId: string,
  uid: string,
  roomDoc?: FirestoreDoc | null
): Promise<boolean> {
  const room = roomDoc ?? (await firestoreRestGetDoc(rest, `rooms/${roomId}`));
  if (!room) return false;
  if (room.data.creatorUid === uid) return true;
  const docs = await firestoreRestRunQuery(rest, `rooms/${roomId}`, {
    from: [{ collectionId: 'members' }],
    where: {
      fieldFilter: {
        field: { fieldPath: 'userId' },
        op: 'EQUAL',
        value: { stringValue: uid },
      },
    },
    limit: 5,
  });
  return docs.some((doc) => doc.data.status === 'approved');
}
