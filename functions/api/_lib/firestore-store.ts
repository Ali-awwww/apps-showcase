// SPEC-D1-1.0.0 §11 — the REFERENCE ChatStore over the Firestore
// service-account REST API. Behaviour is the pre-migration behaviour,
// verbatim: same calls the handlers made before this cycle, moved
// behind the ChatStore seam so the §11 contract tests can run the
// same request against this store and the D1 store and compare
// byte-identical payloads. Kept until cutover, then archived.
import {
  firestoreRestCreate,
  firestoreRestDelete,
  firestoreRestGetDoc,
  firestoreRestList,
  firestoreRestListAll,
  firestoreRestPatch,
  type FirestoreDoc,
  type FirestoreRestDeps,
} from './firestore-rest.ts';
import type { ChatStore, DeleteRoomCounts, MessagesPage } from './chat-store.ts';
import { decodePageCursor, docTsMs } from './chat-store.ts';

function sortedMessages(docs: FirestoreDoc[]): FirestoreDoc[] {
  return docs
    .filter((d) => d.data.ts instanceof Date)
    .sort((a, b) => {
      const ta = (a.data.ts as Date).getTime();
      const tb = (b.data.ts as Date).getTime();
      if (ta !== tb) return ta - tb;
      return a.id.localeCompare(b.id);
    });
}

// S3 (spec §6.3): keyset page over an in-memory list — same order as
// the D1 SQL ((t DESC, id DESC)) and the same cursor semantics:
// keep rows strictly after the cursor, then take the limit.
function applyPage(
  docs: FirestoreDoc[],
  limit: number,
  cursor: string | undefined,
  tsField: string
): FirestoreDoc[] {
  const page = decodePageCursor(cursor ?? '');
  const sorted = [...docs].sort((a, b) => {
    const ta = docTsMs(a, tsField);
    const tb = docTsMs(b, tsField);
    if (ta !== tb) return tb - ta;
    return b.id.localeCompare(a.id);
  });
  if (!page) return sorted.slice(0, limit);
  return sorted
    .filter((d) => {
      const t = docTsMs(d, tsField);
      return t < page.t || (t === page.t && d.id < page.id);
    })
    .slice(0, limit);
}

async function upsert(
  rest: FirestoreRestDeps,
  path: string,
  data: Record<string, unknown>
): Promise<void> {
  const existing = await firestoreRestGetDoc(rest, path);
  if (existing) {
    await firestoreRestPatch(rest, path, data);
  } else {
    const parts = path.split('/');
    const id = parts.pop()!;
    await firestoreRestCreate(rest, parts.join('/'), id, data);
  }
}

export class FirestoreChatStore implements ChatStore {
  readonly kind = 'firestore' as const;
  constructor(private rest: FirestoreRestDeps) {}

  getPlatformConfig(): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, 'platformConfig/chatapi');
  }
  getDeveloperConfig(): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, 'platformConfig/developer');
  }
  async putPlatformConfig(
    configId: string,
    flags: Record<string, unknown>,
    updatedAtMs: number
  ): Promise<void> {
    await upsert(this.rest, `platformConfig/${configId}`, {
      ...flags,
      updatedAt: new Date(updatedAtMs),
    });
  }
  async putDeveloperConfig(uid: string, updatedAtMs: number): Promise<void> {
    await upsert(this.rest, 'platformConfig/developer', {
      uid,
      updatedAt: new Date(updatedAtMs),
    });
  }

  getUser(uid: string): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, `users/${uid}`);
  }
  async putUser(uid: string, data: Record<string, unknown>): Promise<void> {
    await upsert(this.rest, `users/${uid}`, data);
  }
  async patchUser(uid: string, patch: Record<string, unknown>): Promise<boolean> {
    return firestoreRestPatch(this.rest, `users/${uid}`, patch);
  }
  async listUsers(limit: number, cursor?: string): Promise<FirestoreDoc[]> {
    const docs = await firestoreRestListAll(this.rest, 'users');
    return applyPage(docs, limit, cursor, 'createdAt');
  }
  getUsernameClaim(hash: string): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, `usernames/${hash}`);
  }
  async putUsernameClaim(
    hash: string,
    data: Record<string, unknown>
  ): Promise<void> {
    await upsert(this.rest, `usernames/${hash}`, data);
  }
  async claimUsernameBundle(
    hash: string,
    claimData: Record<string, unknown>,
    uid: string,
    userData: Record<string, unknown>
  ): Promise<'ok' | 'taken'> {
    const existing = await firestoreRestGetDoc(this.rest, `usernames/${hash}`);
    if (existing && existing.data.uid !== uid) return 'taken';
    // Same-uid re-claim is idempotent (see d1-store.ts): only ensure
    // the users row exists.
    if (!existing) {
      await firestoreRestCreate(this.rest, 'usernames', hash, claimData);
    }
    const user = await firestoreRestGetDoc(this.rest, `users/${uid}`);
    if (!user) {
      await firestoreRestCreate(this.rest, 'users', uid, userData);
    }
    return 'ok';
  }

  getRoom(roomId: string): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, `rooms/${roomId}`);
  }
  async putRoom(roomId: string, data: Record<string, unknown>): Promise<void> {
    await upsert(this.rest, `rooms/${roomId}`, data);
  }
  async listRoomsAdmin(limit: number, cursor?: string): Promise<FirestoreDoc[]> {
    const docs = await firestoreRestListAll(this.rest, 'rooms');
    return applyPage(docs, limit, cursor, 'createdAt');
  }
  async listRoomsPublic(
    q: string | null,
    limit: number
  ): Promise<FirestoreDoc[]> {
    // The old client read roomSearch orderBy createdAt desc (full
    // collection). The store mirrors that, filtered by name prefix.
    const docs = await firestoreRestListAll(this.rest, 'roomSearch');
    const filtered = q
      ? docs.filter(
          (d) =>
            typeof d.data.name === 'string' &&
            d.data.name.toLowerCase().startsWith(q.toLowerCase())
        )
      : docs;
    return filtered
      .sort((a, b) => {
        const ta = a.data.createdAt instanceof Date ? a.data.createdAt.getTime() : 0;
        const tb = b.data.createdAt instanceof Date ? b.data.createdAt.getTime() : 0;
        return tb - ta;
      })
      .slice(0, limit);
  }
  async patchRoom(
    roomId: string,
    patch: Record<string, unknown>
  ): Promise<boolean> {
    return firestoreRestPatch(this.rest, `rooms/${roomId}`, patch);
  }
  async bumpMembersVersion(_roomId: string): Promise<void> {
    // Firestore rooms carry no membersVersion; the version endpoint
    // reads it from D1 only. No-op on the reference store.
  }
  async bumpMessagesVersion(_roomId: string): Promise<void> {
    // F-QA2-1: same as bumpMembersVersion — Firestore rooms carry no
    // messagesVersion; the version endpoint reads 0 on this store.
  }

  getUserRoomEntry(uid: string, roomId: string): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, `users/${uid}/rooms/${roomId}`);
  }
  async putUserRoomEntry(
    uid: string,
    roomId: string,
    data: Record<string, unknown>
  ): Promise<void> {
    await upsert(this.rest, `users/${uid}/rooms/${roomId}`, data);
  }
  async listRoomUserEntries(roomId: string): Promise<FirestoreDoc[]> {
    const users = await firestoreRestListAll(this.rest, 'users');
    const out: FirestoreDoc[] = [];
    for (const u of users) {
      const entry = await firestoreRestGetDoc(
        this.rest,
        `users/${u.id}/rooms/${roomId}`
      );
      if (entry) out.push({ ...entry, data: { ...entry.data, uid: u.id } });
    }
    return out;
  }
  async listUserRooms(uid: string): Promise<FirestoreDoc[]> {
    const docs = await firestoreRestListAll(this.rest, `users/${uid}/rooms`);
    const withUid: FirestoreDoc[] = docs.map((d) => ({
      ...d,
      data: { ...d.data, uid },
    }));
    return withUid.sort((a, b) => {
      const ta = a.data.updatedAt instanceof Date ? a.data.updatedAt.getTime() : 0;
      const tb = b.data.updatedAt instanceof Date ? b.data.updatedAt.getTime() : 0;
      return tb - ta;
    });
  }
  async deleteUserRoomEntry(uid: string, roomId: string): Promise<boolean> {
    return firestoreRestDelete(this.rest, `users/${uid}/rooms/${roomId}`);
  }

  getRoomMember(roomId: string, memberId: string): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, `rooms/${roomId}/members/${memberId}`);
  }
  async putRoomMember(
    roomId: string,
    memberId: string,
    data: Record<string, unknown>
  ): Promise<void> {
    await upsert(this.rest, `rooms/${roomId}/members/${memberId}`, data);
  }
  listRoomMembers(roomId: string): Promise<FirestoreDoc[]> {
    return firestoreRestListAll(this.rest, `rooms/${roomId}/members`);
  }
  async countRoomMembers(roomId: string): Promise<number> {
    const members = await firestoreRestListAll(this.rest, `rooms/${roomId}/members`);
    return members.length;
  }
  async findRoomMemberByUser(
    roomId: string,
    uid: string
  ): Promise<FirestoreDoc | null> {
    const members = await firestoreRestListAll(this.rest, `rooms/${roomId}/members`);
    return (
      members.find((d) => d.data.userId === uid && d.data.status === 'approved') ??
      null
    );
  }
  async patchRoomMember(
    roomId: string,
    memberId: string,
    patch: Record<string, unknown>
  ): Promise<boolean> {
    return firestoreRestPatch(
      this.rest,
      `rooms/${roomId}/members/${memberId}`,
      patch
    );
  }

  getMessage(roomId: string, messageId: string): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, `rooms/${roomId}/messages/${messageId}`);
  }
  async listMessagesAfter(
    roomId: string,
    afterId: string | null,
    limit: number
  ): Promise<MessagesPage> {
    // Verbatim pre-migration read: ListAll + in-memory ts sort/page
    // (SPEC-FIX5 H3). The D1 store replaces this with the indexed
    // cursor query; the contract tests prove both answer identically.
    const listed = await firestoreRestListAll(this.rest, `rooms/${roomId}/messages`);
    const candidates = sortedMessages(listed);
    const fresh = afterId
      ? candidates.slice(candidates.findIndex((d) => d.id === afterId) + 1)
      : candidates;
    return { docs: fresh.slice(0, limit), hasMore: fresh.length > limit };
  }
  async listRoomMessages(roomId: string, limit: number): Promise<FirestoreDoc[]> {
    const listed = await firestoreRestListAll(this.rest, `rooms/${roomId}/messages`);
    return sortedMessages(listed).slice(0, limit);
  }
  async createMessage(
    roomId: string,
    messageId: string,
    data: Record<string, unknown>
  ): Promise<boolean> {
    return firestoreRestCreate(this.rest, `rooms/${roomId}/messages`, messageId, data);
  }
  async patchMessage(
    roomId: string,
    messageId: string,
    patch: Record<string, unknown>
  ): Promise<boolean> {
    return firestoreRestPatch(
      this.rest,
      `rooms/${roomId}/messages/${messageId}`,
      patch
    );
  }
  async deleteMessage(roomId: string, messageId: string): Promise<boolean> {
    return firestoreRestDelete(this.rest, `rooms/${roomId}/messages/${messageId}`);
  }

  getJoinRequest(roomId: string, requestId: string): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(
      this.rest,
      `rooms/${roomId}/joinRequests/${requestId}`
    );
  }
  listJoinRequests(roomId: string): Promise<FirestoreDoc[]> {
    return firestoreRestListAll(this.rest, `rooms/${roomId}/joinRequests`);
  }
  async createJoinRequest(
    roomId: string,
    requestId: string,
    data: Record<string, unknown>
  ): Promise<boolean> {
    return firestoreRestCreate(
      this.rest,
      `rooms/${roomId}/joinRequests`,
      requestId,
      data
    );
  }
  async deleteJoinRequest(roomId: string, requestId: string): Promise<boolean> {
    return firestoreRestDelete(
      this.rest,
      `rooms/${roomId}/joinRequests/${requestId}`
    );
  }
  getDecision(roomId: string, requestId: string): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, `rooms/${roomId}/decisions/${requestId}`);
  }
  async createDecision(
    roomId: string,
    requestId: string,
    data: Record<string, unknown>
  ): Promise<boolean> {
    return firestoreRestCreate(
      this.rest,
      `rooms/${roomId}/decisions`,
      requestId,
      data
    );
  }
  listDecisions(roomId: string): Promise<FirestoreDoc[]> {
    return firestoreRestListAll(this.rest, `rooms/${roomId}/decisions`);
  }
  async createMemberHistory(
    roomId: string,
    historyId: string,
    data: Record<string, unknown>
  ): Promise<boolean> {
    return firestoreRestCreate(
      this.rest,
      `rooms/${roomId}/memberHistory`,
      historyId,
      data
    );
  }
  listMemberHistory(roomId: string): Promise<FirestoreDoc[]> {
    return firestoreRestListAll(this.rest, `rooms/${roomId}/memberHistory`);
  }
  async createCreatorProof(
    roomId: string,
    proofId: string,
    data: Record<string, unknown>
  ): Promise<boolean> {
    return firestoreRestCreate(
      this.rest,
      `rooms/${roomId}/creatorProofs`,
      proofId,
      data
    );
  }

  getIconClaim(roomId: string, iconId: string): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, `rooms/${roomId}/iconClaims/${iconId}`);
  }
  listIconClaims(roomId: string): Promise<FirestoreDoc[]> {
    return firestoreRestListAll(this.rest, `rooms/${roomId}/iconClaims`);
  }
  async claimIcon(
    roomId: string,
    iconId: string,
    memberId: string,
    userId: string,
    createdAtMs: number
  ): Promise<'ok' | 'taken'> {
    const existing = await firestoreRestGetDoc(
      this.rest,
      `rooms/${roomId}/iconClaims/${iconId}`
    );
    if (existing && existing.data.memberId !== memberId) return 'taken';
    const claims = await firestoreRestListAll(this.rest, `rooms/${roomId}/iconClaims`);
    for (const c of claims) {
      if (c.data.memberId === memberId && c.id !== iconId) {
        await firestoreRestDelete(this.rest, `rooms/${roomId}/iconClaims/${c.id}`);
      }
    }
    await upsert(this.rest, `rooms/${roomId}/iconClaims/${iconId}`, {
      memberId,
      userId,
      createdAt: new Date(createdAtMs),
    });
    await firestoreRestPatch(this.rest, `rooms/${roomId}/members/${memberId}`, {
      avatarType: 'icon',
      avatarIcon: iconId,
    });
    return 'ok';
  }
  async releaseIconClaim(roomId: string, memberId: string): Promise<void> {
    const claims = await firestoreRestListAll(this.rest, `rooms/${roomId}/iconClaims`);
    for (const c of claims) {
      if (c.data.memberId === memberId) {
        await firestoreRestDelete(this.rest, `rooms/${roomId}/iconClaims/${c.id}`);
      }
    }
  }

  async listPresence(roomId: string, sinceMs: number): Promise<FirestoreDoc[]> {
    const docs = await firestoreRestListAll(this.rest, `rooms/${roomId}/presence`);
    return docs.filter(
      (d) =>
        d.data.lastSeen instanceof Date && d.data.lastSeen.getTime() >= sinceMs
    );
  }
  async upsertPresence(
    roomId: string,
    memberId: string,
    data: Record<string, unknown>
  ): Promise<void> {
    await upsert(this.rest, `rooms/${roomId}/presence/${memberId}`, data);
  }

  getBotTokenByHash(hash: string): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, `botTokens/${hash}`);
  }
  listUserBotTokens(uid: string): Promise<FirestoreDoc[]> {
    return firestoreRestList(this.rest, `users/${uid}/botTokens`);
  }
  getUserBotToken(uid: string, tokenId: string): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, `users/${uid}/botTokens/${tokenId}`);
  }
  async createBotTokenPair(
    hash: string,
    hashData: Record<string, unknown>,
    tokenId: string,
    userData: Record<string, unknown>
  ): Promise<boolean> {
    // Pre-migration behaviour: two sequential creates (D10 notes the
    // half-fail mode; the D1 store fixes it with one batch()).
    const okHash = await firestoreRestCreate(this.rest, 'botTokens', hash, hashData);
    const uid = typeof hashData.uid === 'string' ? hashData.uid : '';
    const okUser = await firestoreRestCreate(
      this.rest,
      `users/${uid}/botTokens`,
      tokenId,
      userData
    );
    return okHash && okUser;
  }
  async revokeBotToken(
    uid: string,
    tokenId: string
  ): Promise<'ok' | 'not-found' | 'failed'> {
    const userDoc = await firestoreRestGetDoc(
      this.rest,
      `users/${uid}/botTokens/${tokenId}`
    );
    if (!userDoc) return 'not-found';
    const okUser = await firestoreRestPatch(
      this.rest,
      `users/${uid}/botTokens/${tokenId}`,
      { revoked: true }
    );
    const hash =
      typeof userDoc.data.tokenHash === 'string' ? userDoc.data.tokenHash : null;
    let okHash = true;
    if (hash) {
      okHash = await firestoreRestPatch(this.rest, `botTokens/${hash}`, {
        revoked: true,
      });
    }
    return okUser && okHash ? 'ok' : 'failed';
  }
  async touchBotTokenLastUsed(hash: string, at: Date): Promise<void> {
    await firestoreRestPatch(this.rest, `botTokens/${hash}`, { lastUsedAt: at });
  }

  listUserWebhooks(uid: string): Promise<FirestoreDoc[]> {
    return firestoreRestList(this.rest, `users/${uid}/webhooks`);
  }
  getUserWebhook(uid: string, webhookId: string): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, `users/${uid}/webhooks/${webhookId}`);
  }
  getWebhookSecret(webhookId: string): Promise<FirestoreDoc | null> {
    return firestoreRestGetDoc(this.rest, `webhookSecrets/${webhookId}`);
  }
  async createWebhookPair(
    uid: string,
    webhookId: string,
    hookData: Record<string, unknown>,
    secretData: Record<string, unknown>
  ): Promise<boolean> {
    const okHook = await firestoreRestCreate(
      this.rest,
      `users/${uid}/webhooks`,
      webhookId,
      hookData
    );
    const okSecret = await firestoreRestCreate(
      this.rest,
      'webhookSecrets',
      webhookId,
      secretData
    );
    return okHook && okSecret;
  }
  async deleteWebhookPair(uid: string, webhookId: string): Promise<boolean> {
    const okHook = await firestoreRestDelete(
      this.rest,
      `users/${uid}/webhooks/${webhookId}`
    );
    const okSecret = await firestoreRestDelete(
      this.rest,
      `webhookSecrets/${webhookId}`
    );
    return okHook && okSecret;
  }
  async patchWebhook(
    uid: string,
    webhookId: string,
    patch: Record<string, unknown>
  ): Promise<boolean> {
    return firestoreRestPatch(
      this.rest,
      `users/${uid}/webhooks/${webhookId}`,
      patch
    );
  }

  async createDeveloperLog(
    logId: string,
    entry: Record<string, unknown>
  ): Promise<void> {
    await firestoreRestCreate(this.rest, 'developerLogs', logId, entry);
  }
  async listDeveloperLogs(limit: number, cursor?: string): Promise<FirestoreDoc[]> {
    const docs = await firestoreRestListAll(this.rest, 'developerLogs');
    return applyPage(docs, limit, cursor, 'ts');
  }

  async createRoomBundle(
    roomId: string,
    roomData: Record<string, unknown>,
    memberId: string,
    memberData: Record<string, unknown>,
    userRoomData: Record<string, unknown>,
    historyId: string,
    historyData: Record<string, unknown>
  ): Promise<boolean> {
    const uid = typeof roomData.creatorUid === 'string' ? roomData.creatorUid : '';
    await this.putRoom(roomId, roomData);
    await this.putRoomMember(roomId, memberId, memberData);
    await this.putUserRoomEntry(uid, roomId, userRoomData);
    await this.createMemberHistory(roomId, historyId, historyData);
    return true;
  }
  async createJoinRequestBundle(
    roomId: string,
    requestId: string,
    requestData: Record<string, unknown>,
    uid: string,
    userRoomData: Record<string, unknown>
  ): Promise<boolean> {
    await this.createJoinRequest(roomId, requestId, requestData);
    await this.putUserRoomEntry(uid, roomId, userRoomData);
    return true;
  }
  async approveJoinBundle(
    roomId: string,
    requestId: string,
    memberId: string,
    memberData: Record<string, unknown>,
    uid: string,
    userRoomData: Record<string, unknown>,
    decisionData: Record<string, unknown>,
    historyId: string,
    historyData: Record<string, unknown>,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean> {
    await this.putRoomMember(roomId, memberId, memberData);
    if (uid) {
      await this.putUserRoomEntry(uid, roomId, userRoomData);
    }
    await this.createDecision(roomId, requestId, decisionData);
    await this.createMemberHistory(roomId, historyId, historyData);
    await this.deleteJoinRequest(roomId, requestId);
    await this.createCreatorProof(roomId, proofId, proofData);
    return true;
  }
  async rejectJoinBundle(
    roomId: string,
    requestId: string,
    decisionData: Record<string, unknown>,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean> {
    await this.createDecision(roomId, requestId, decisionData);
    const rejectUid = typeof decisionData.uid === 'string' ? decisionData.uid : null;
    if (rejectUid) {
      const entry = await this.getUserRoomEntry(rejectUid, roomId);
      if (entry) {
        await this.putUserRoomEntry(rejectUid, roomId, { ...entry.data, role: 'rejected' });
      }
    }
    await this.deleteJoinRequest(roomId, requestId);
    await this.createCreatorProof(roomId, proofId, proofData);
    return true;
  }
  async removeMemberBundle(
    roomId: string,
    memberId: string,
    uid: string | null,
    historyId: string,
    historyData: Record<string, unknown>,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean> {
    await this.patchRoomMember(roomId, memberId, {
      status: 'removed',
      updatedAt: historyData.ts,
    });
    if (uid) {
      const entry = await this.getUserRoomEntry(uid, roomId);
      if (entry) {
        await this.putUserRoomEntry(uid, roomId, { ...entry.data, role: 'removed' });
      }
    }
    await this.createMemberHistory(roomId, historyId, historyData);
    await this.createCreatorProof(roomId, proofId, proofData);
    await this.releaseIconClaim(roomId, memberId);
    return true;
  }
  async updateRoomSettingsBundle(
    roomId: string,
    roomPatch: Record<string, unknown>,
    newName: string | null,
    proofId: string,
    proofData: Record<string, unknown>
  ): Promise<boolean> {
    await this.patchRoom(roomId, roomPatch);
    if (newName !== null || typeof roomPatch.code === 'string') {
      // Firestore has no fan-out statement: rewrite every user_rooms
      // pointer by scanning the users collection.
      const users = await firestoreRestListAll(this.rest, 'users');
      for (const u of users) {
        const entry = await this.getUserRoomEntry(u.id, roomId);
        if (entry) {
          await this.putUserRoomEntry(u.id, roomId, {
            ...entry.data,
            ...(newName !== null ? { roomName: newName } : {}),
            ...(typeof roomPatch.code === 'string' ? { roomCode: roomPatch.code } : {}),
          });
        }
      }
    }
    await this.createCreatorProof(roomId, proofId, proofData);
    return true;
  }

  async deleteRoomCascade(roomId: string): Promise<DeleteRoomCounts> {
    const counts: DeleteRoomCounts = {
      messages: 0,
      members: 0,
      joinRequests: 0,
      decisions: 0,
      memberHistory: 0,
      creatorProofs: 0,
      presence: 0,
      userRooms: 0,
    };
    const subs: Array<[keyof DeleteRoomCounts, string]> = [
      ['messages', 'messages'],
      ['members', 'members'],
      ['joinRequests', 'joinRequests'],
      ['decisions', 'decisions'],
      ['memberHistory', 'memberHistory'],
      ['creatorProofs', 'creatorProofs'],
      ['presence', 'presence'],
    ];
    for (const [key, coll] of subs) {
      const docs = await firestoreRestListAll(this.rest, `rooms/${roomId}/${coll}`);
      for (const d of docs) {
        await firestoreRestDelete(this.rest, `rooms/${roomId}/${coll}/${d.id}`);
        counts[key]++;
      }
    }
    await firestoreRestDelete(this.rest, `rooms/${roomId}`);
    // user_rooms pointers: scan every user (dashboard cap is 300).
    const users = await firestoreRestListAll(this.rest, 'users');
    for (const u of users) {
      const entry = await firestoreRestGetDoc(
        this.rest,
        `users/${u.id}/rooms/${roomId}`
      );
      if (entry) {
        await firestoreRestDelete(this.rest, `users/${u.id}/rooms/${roomId}`);
        counts.userRooms++;
      }
    }
    return counts;
  }
}
