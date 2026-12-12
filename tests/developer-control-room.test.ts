import { readFileSync } from 'node:fs';
import type { User } from 'firebase/auth';
import { parseHashRoute } from '../src/App';
import {
  isDeveloperSession,
  isSuspendedSession,
  type AuthSessionState,
} from '../src/services/auth';
import type { UserProfileRecord } from '../src/services/auth';
import {
  computeDeveloperStats,
  developerDeleteRoom,
  developerUpdateRoomSettings,
  fetchDeveloperDashboardData,
  filterDeveloperAccounts,
  filterDeveloperRooms,
  formatDeveloperActionLabel,
  type DeveloperBatchOp,
  type DeveloperRoomSubcollection,
  type DeveloperRoomSummary,
  type DeveloperUserSummary,
} from '../src/services/developer';

function setLocation(hash: string, pathname: string): void {
  (globalThis as unknown as { window: unknown }).window = {
    location: { hash, pathname, origin: 'https://apps.example.com' },
  };
}

describe('Developer Control Room, exclusive access, stats, filtering, and suspension guards', () => {
  test('parseHashRoute handles /developer in hash and pathname forms', () => {
    setLocation('#/developer', '/');
    expect(parseHashRoute()).toBe('/developer');

    setLocation('#/developer/', '/');
    expect(parseHashRoute()).toBe('/developer');

    setLocation('', '/developer');
    expect(parseHashRoute()).toBe('/developer');
  });

  test('isDeveloperSession and isSuspendedSession enforce strict account role & status gating', () => {
    const mockUser = { uid: 'u1' } as User;

    const unready: AuthSessionState = {
      authReady: false,
      user: mockUser,
      profile: {
        uid: 'u1',
        username: 'ali',
        usernameLower: 'ali',
        displayName: 'علي',
        isDeveloper: true,
        status: 'active',
        createdAt: null,
        updatedAt: null,
      },
    };
    expect(isDeveloperSession(unready)).toBe(false);

    const regularUser: AuthSessionState = {
      authReady: true,
      user: mockUser,
      profile: {
        uid: 'u2',
        username: 'ahmed',
        usernameLower: 'ahmed',
        displayName: 'أحمد',
        isDeveloper: false,
        status: 'active',
        createdAt: null,
        updatedAt: null,
      },
    };
    expect(isDeveloperSession(regularUser)).toBe(false);
    expect(isSuspendedSession(regularUser)).toBe(false);

    const suspendedUser: AuthSessionState = {
      authReady: true,
      user: mockUser,
      profile: {
        uid: 'u2',
        username: 'ahmed',
        usernameLower: 'ahmed',
        displayName: 'أحمد',
        isDeveloper: false,
        status: 'suspended',
        createdAt: null,
        updatedAt: null,
      },
    };
    expect(isDeveloperSession(suspendedUser)).toBe(false);
    expect(isSuspendedSession(suspendedUser)).toBe(true);

    const developerUser: AuthSessionState = {
      authReady: true,
      user: mockUser,
      profile: {
        uid: 'u1',
        username: 'ali',
        usernameLower: 'ali',
        displayName: 'علي',
        isDeveloper: true,
        status: 'active',
        createdAt: null,
        updatedAt: null,
      },
    };
    expect(isDeveloperSession(developerUser)).toBe(true);
    expect(isSuspendedSession(developerUser)).toBe(false);
  });

  test('computeDeveloperStats, filterDeveloperRooms, filterDeveloperAccounts, and action labels work accurately', () => {
    const rooms: DeveloperRoomSummary[] = [
      {
        roomId: 'r1',
        name: 'غرفة البرمجة',
        description: null,
        code: 'ABCD1234',
        creatorToken: 'tok1',
        creatorUid: 'u1',
        creatorName: 'علي',
        creatorUsername: 'ali',
        memberCount: 4,
        totalMemberRecords: 5,
        messageCount: 12,
        createdAt: new Date(2000),
      },
      {
        roomId: 'r2',
        name: 'الدعم الفني',
        description: 'مساعدة',
        code: 'XYZ99999',
        creatorToken: 'tok2',
        creatorUid: 'u2',
        creatorName: 'خالد',
        creatorUsername: 'khaled',
        memberCount: 2,
        totalMemberRecords: 2,
        messageCount: 5,
        createdAt: new Date(1000),
      },
    ];

    const accounts: DeveloperUserSummary[] = [
      {
        uid: 'u1',
        username: 'ali',
        usernameLower: 'ali',
        displayName: 'علي',
        isDeveloper: true,
        status: 'active',
        createdAt: new Date(1000),
        rooms: [{ roomId: 'r1', roomName: 'غرفة البرمجة', role: 'creator' }],
        roomsTotal: 1,
      },
      {
        uid: 'u2',
        username: 'khaled',
        usernameLower: 'khaled',
        displayName: 'خالد',
        isDeveloper: false,
        status: 'suspended',
        createdAt: new Date(2000),
        rooms: [{ roomId: 'r2', roomName: 'الدعم الفني', role: 'creator' }],
        roomsTotal: 1,
      },
    ];

    expect(computeDeveloperStats(rooms, accounts)).toEqual({
      totalRooms: 2,
      totalAccounts: 2,
      totalMessages: 17,
    });

    expect(filterDeveloperRooms(rooms, 'البرمجة').map((r) => r.roomId)).toEqual([
      'r1',
    ]);
    expect(filterDeveloperRooms(rooms, 'khaled').map((r) => r.roomId)).toEqual([
      'r2',
    ]);

    expect(filterDeveloperAccounts(accounts, 'ali').map((a) => a.uid)).toEqual([
      'u1',
    ]);
    expect(
      filterDeveloperAccounts(accounts, 'الدعم الفني').map((a) => a.uid)
    ).toEqual(['u2']);

    expect(formatDeveloperActionLabel('delete_room')).toBe('حذف غرفة');
    expect(formatDeveloperActionLabel('delete_message')).toBe('حذف رسالة');
    expect(formatDeveloperActionLabel('suspend_user')).toBe('إيقاف حساب');
    expect(formatDeveloperActionLabel('reactivate_user')).toBe(
      'إعادة تفعيل حساب'
    );
    expect(formatDeveloperActionLabel('update_room_settings')).toBe(
      'تعديل إعدادات غرفة'
    );
  });

  test('Developer Control Room UI & routes stay hidden from non-developers and implement all required controls', () => {
    const appSource = readFileSync(
      new URL('../src/App.tsx', import.meta.url),
      'utf8'
    );
    expect(appSource).toContain("if (route === '/developer')");
    expect(appSource).toContain('if (isDeveloperSession(authSession))');
    expect(appSource).toContain("navigate('/')");

    const navbarSource = readFileSync(
      new URL('../src/components/Navbar.tsx', import.meta.url),
      'utf8'
    );
    expect(navbarSource).toContain('{isDeveloper && (');
    expect(navbarSource).toContain('غرفة تحكم المطور');

    const accountSource = readFileSync(
      new URL('../src/pages/AccountPage.tsx', import.meta.url),
      'utf8'
    );
    expect(accountSource).toContain('{isDeveloper && onOpenDeveloper && (');
    expect(accountSource).toContain('SuspendedAccountNotice');

    const devPageSource = readFileSync(
      new URL('../src/pages/DeveloperPage.tsx', import.meta.url),
      'utf8'
    );
    expect(devPageSource).toContain('غرفة تحكم المطور');
    expect(devPageSource).toContain('عدد الغرف');
    expect(devPageSource).toContain('عدد الحسابات');
    expect(devPageSource).toContain('عدد الرسائل');
    expect(devPageSource).toContain('قائمة كل الغرف');
    expect(devPageSource).toContain('قائمة كل الحسابات');
    expect(devPageSource).toContain('سجل إجراءات المطور');
    expect(devPageSource).toContain('حذف الغرفة');
    expect(devPageSource).toContain('تعديل الإعدادات');
    expect(devPageSource).toContain('إيقاف الحساب');
    expect(devPageSource).toContain('إعادة تفعيل الحساب');
    expect(devPageSource).toContain('if (!isAuthorizedDeveloper || !authSession.profile)');
    expect(devPageSource).toContain("result.status === 'partial_failure'");
  });
});

describe('Developer Room Deletion & Settings Audit Ordering (Prompt 20)', () => {
  function makeDevProfile(): UserProfileRecord {
    return {
      uid: 'dev-uid-1',
      username: 'abumoadh',
      usernameLower: 'abumoadh',
      displayName: 'أبو معاذ',
      isDeveloper: true,
      status: 'active',
      createdAt: new Date(1000),
      updatedAt: new Date(1000),
    };
  }

  function makeRoomSummary(
    overrides?: Partial<DeveloperRoomSummary>
  ): DeveloperRoomSummary {
    return {
      roomId: 'room-1',
      name: 'غرفة التجربة',
      description: 'وصف',
      code: 'ROOM1234',
      creatorToken: 'creator-token-1234567890',
      creatorUid: 'creator-1',
      creatorName: 'أحمد',
      creatorUsername: 'ahmed',
      memberCount: 2,
      totalMemberRecords: 2,
      messageCount: 1250,
      createdAt: new Date(1000),
      ...overrides,
    };
  }

  function makeAccounts(
    uids: string[],
    roomId: string
  ): DeveloperUserSummary[] {
    return uids.map((uid) => ({
      uid,
      username: uid,
      usernameLower: uid,
      displayName: uid,
      isDeveloper: false,
      status: 'active',
      createdAt: new Date(1000),
      rooms: [{ roomId, roomName: 'غرفة التجربة', role: 'member' }],
      roomsTotal: 1,
    }));
  }

  test('developerDeleteRoom writes audit log + deletes room in Batch 0, paginates >1000 messages cleanly, and leaves zero leftovers', async () => {
    const roomId = 'room-big';
    const subcollections: Record<DeveloperRoomSubcollection, Map<string, boolean>> = {
      messages: new Map(),
      members: new Map(),
      joinRequests: new Map(),
      decisions: new Map(),
      memberHistory: new Map(),
      creatorProofs: new Map(),
      presence: new Map(),
      reports: new Map(),
    };
    for (let i = 0; i < 1250; i++) {
      subcollections.messages.set(`msg-${i}`, true);
    }
    for (let i = 0; i < 12; i++) {
      subcollections.members.set(`mem-${i}`, true);
    }
    subcollections.joinRequests.set('req-1', true);
    subcollections.decisions.set('dec-1', true);
    subcollections.memberHistory.set('hist-1', true);
    subcollections.creatorProofs.set('proof-1', true);
    subcollections.presence.set('mem-0', true);

    const topLevelDocs = new Map<string, Record<string, unknown>>([
      [`rooms/${roomId}`, { name: 'غرفة كبيرة' }],
      [`roomSearch/${roomId}`, { name: 'غرفة كبيرة' }],
      [`users/creator-1/rooms/${roomId}`, { roomId }],
      [`users/member-2/rooms/${roomId}`, { roomId }],
    ]);
    const developerLogs = new Map<string, Record<string, unknown>>();
    const committedBatches: DeveloperBatchOp[][] = [];
    let seq = 0;

    const result = await developerDeleteRoom(
      {
        room: makeRoomSummary({ roomId, name: 'غرفة كبيرة', messageCount: 1250 }),
        accounts: makeAccounts(['creator-1', 'member-2'], roomId),
        developer: makeDevProfile(),
      },
      {
        allocateDocId: (col) => `${col}-id-${++seq}`,
        countSubcollection: async (_rId, sub) => subcollections[sub].size,
        listSubcollectionPage: async (_rId, sub, pageSize) =>
          Array.from(subcollections[sub].keys()).slice(0, pageSize),
        userRoomExists: async (uid, rId) =>
          topLevelDocs.has(`users/${uid}/rooms/${rId}`),
        clearLocalRoomCaches: () => {},
        commitBatchOps: async (ops) => {
          committedBatches.push(ops);
          for (const op of ops) {
            if (op.kind === 'set' && op.collectionPath === 'developerLogs') {
              developerLogs.set(op.docId, op.data);
            } else if (op.kind === 'delete') {
              const prefix = `rooms/${roomId}/`;
              if (op.collectionPath.startsWith(prefix)) {
                const sub = op.collectionPath.slice(
                  prefix.length
                ) as DeveloperRoomSubcollection;
                subcollections[sub].delete(op.docId);
              } else {
                topLevelDocs.delete(`${op.collectionPath}/${op.docId}`);
              }
            }
          }
        },
      }
    );

    expect(result.status).toBe('completed');
    expect(result.failures).toEqual([]);
    expect(result.deletedCounts.messages).toBe(1250);
    expect(result.remainingCounts.messages).toBe(0);
    expect(result.deletedCounts.presence).toBe(1);
    expect(result.deletedCounts.userRooms).toBe(2);
    expect(result.totalDeleted).toBe(1250 + 12 + 1 + 1 + 1 + 1 + 1 + 2);

    // Batch 0 must atomically delete rooms + roomSearch AND create developerLogs.
    expect(committedBatches[0]).toHaveLength(3);
    expect(committedBatches[0].map((o) => `${o.kind}:${o.collectionPath}`)).toEqual([
      'delete:rooms',
      'delete:roomSearch',
      'set:developerLogs',
    ]);

    // Nothing remains in any subcollection or top-level doc.
    for (const sub of Object.keys(subcollections) as DeveloperRoomSubcollection[]) {
      expect(subcollections[sub].size).toBe(0);
    }
    expect(topLevelDocs.size).toBe(0);
    expect(developerLogs.size).toBe(1);
    expect(developerLogs.get(result.auditLogId)?.action).toBe('delete_room');
  });

  test('developerDeleteRoom logs and surfaces mid-way partial failure instead of throwing after damage', async () => {
    const roomId = 'room-partial';
    const subcollections: Record<DeveloperRoomSubcollection, Map<string, boolean>> = {
      messages: new Map(),
      members: new Map([['mem-1', true]]),
      joinRequests: new Map(),
      decisions: new Map(),
      memberHistory: new Map(),
      creatorProofs: new Map(),
      presence: new Map([['mem-1', true]]),
      reports: new Map(),
    };
    for (let i = 0; i < 900; i++) {
      subcollections.messages.set(`msg-${i}`, true);
    }

    const topLevelDocs = new Map<string, Record<string, unknown>>([
      [`rooms/${roomId}`, { name: 'غرفة متعطلة' }],
      [`roomSearch/${roomId}`, { name: 'غرفة متعطلة' }],
      [`users/creator-1/rooms/${roomId}`, { roomId }],
    ]);
    const developerLogs = new Map<string, Record<string, unknown>>();
    let seq = 0;
    let messageBatchCount = 0;

    const result = await developerDeleteRoom(
      {
        room: makeRoomSummary({ roomId, name: 'غرفة متعطلة', messageCount: 900 }),
        accounts: makeAccounts(['creator-1'], roomId),
        developer: makeDevProfile(),
      },
      {
        allocateDocId: (col) => `${col}-id-${++seq}`,
        countSubcollection: async (_rId, sub) => subcollections[sub].size,
        listSubcollectionPage: async (_rId, sub, pageSize) =>
          Array.from(subcollections[sub].keys()).slice(0, pageSize),
        userRoomExists: async (uid, rId) =>
          topLevelDocs.has(`users/${uid}/rooms/${rId}`),
        clearLocalRoomCaches: () => {},
        commitBatchOps: async (ops) => {
          const isMessagesDelete = ops.some(
            (o) =>
              o.kind === 'delete' &&
              o.collectionPath === `rooms/${roomId}/messages`
          );
          if (isMessagesDelete) {
            messageBatchCount += 1;
            if (messageBatchCount === 2) {
              throw new Error('simulated network timeout on batch 2');
            }
          }
          for (const op of ops) {
            if (op.kind === 'set' && op.collectionPath === 'developerLogs') {
              developerLogs.set(op.docId, op.data);
            } else if (op.kind === 'delete') {
              const prefix = `rooms/${roomId}/`;
              if (op.collectionPath.startsWith(prefix)) {
                const sub = op.collectionPath.slice(
                  prefix.length
                ) as DeveloperRoomSubcollection;
                subcollections[sub].delete(op.docId);
              } else {
                topLevelDocs.delete(`${op.collectionPath}/${op.docId}`);
              }
            }
          }
        },
      }
    );

    expect(result.status).toBe('partial_failure');
    expect(result.deletedCounts.messages).toBe(400);
    expect(result.remainingCounts.messages).toBe(500);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0].scope).toBe('messages');
    expect(result.failures[0].remainingCount).toBe(500);

    // Other subcollections and userRooms were still cleaned up.
    expect(subcollections.members.size).toBe(0);
    expect(subcollections.presence.size).toBe(0);
    expect(topLevelDocs.size).toBe(0);

    // Both the initial delete log and the partial failure log are recorded.
    expect(developerLogs.has(result.auditLogId)).toBe(true);
    expect(result.partialAuditLogId).toBeTruthy();
    expect(developerLogs.has(result.partialAuditLogId!)).toBe(true);
    expect(String(developerLogs.get(result.partialAuditLogId!)?.details)).toContain(
      'فشل جزئي'
    );
  });

  test('developerUpdateRoomSettings writes audit log in the same batch as the first sync chunk and surfaces partial sync failure', async () => {
    const roomId = 'room-sync';
    const uids = Array.from({ length: 405 }, (_, i) => `user-${i}`);
    const batches: DeveloperBatchOp[][] = [];
    const developerLogs = new Map<string, Record<string, unknown>>();
    let seq = 0;

    // 1. Happy path across 405 synced accounts: Batch 0 has 1 log + 399 updates, Batch 1 has 6 updates.
    const okResult = await developerUpdateRoomSettings(
      {
        room: makeRoomSummary({ roomId }),
        name: 'اسم محدث',
        description: 'وصف',
        code: 'NEW9999',
        accounts: makeAccounts(uids, roomId),
        developer: makeDevProfile(),
      },
      {
        runUpdateRoomSettings: async (arg) => ({
          roomId: arg.roomId,
          name: arg.name,
          description: arg.description ?? null,
          code: arg.code,
          creatorMemberId: 'm1',
          creatorName: 'أحمد',
        }),
        allocateDocId: (col) => `${col}-id-${++seq}`,
        userRoomExists: async () => true,
        commitBatchOps: async (ops) => {
          batches.push(ops);
          for (const op of ops) {
            if (op.kind === 'set' && op.collectionPath === 'developerLogs') {
              developerLogs.set(op.docId, op.data);
            }
          }
        },
      }
    );

    expect(okResult.status).toBe('completed');
    expect(okResult.syncedUserRoomCount).toBe(405);
    expect(batches).toHaveLength(2);
    expect(batches[0]).toHaveLength(400);
    expect(batches[0][0].kind).toBe('set');
    expect(batches[0][0].collectionPath).toBe('developerLogs');
    expect(batches[0].slice(1).every((op) => op.kind === 'update')).toBe(true);
    expect(batches[1]).toHaveLength(6);

    // 2. Mid-way failure on batch 2: log from batch 0 stays persisted + partial failure logged & surfaced.
    const failLogs = new Map<string, Record<string, unknown>>();
    let callCount = 0;
    const partialResult = await developerUpdateRoomSettings(
      {
        room: makeRoomSummary({ roomId }),
        name: 'اسم محدث 2',
        description: 'وصف',
        code: 'NEW8888',
        accounts: makeAccounts(uids, roomId),
        developer: makeDevProfile(),
      },
      {
        runUpdateRoomSettings: async (arg) => ({
          roomId: arg.roomId,
          name: arg.name,
          description: arg.description ?? null,
          code: arg.code,
          creatorMemberId: 'm1',
          creatorName: 'أحمد',
        }),
        allocateDocId: (col) => `${col}-id-${++seq}`,
        userRoomExists: async () => true,
        commitBatchOps: async (ops) => {
          callCount += 1;
          if (callCount === 2) {
            throw new Error('simulated sync failure on chunk 2');
          }
          for (const op of ops) {
            if (op.kind === 'set' && op.collectionPath === 'developerLogs') {
              failLogs.set(op.docId, op.data);
            }
          }
        },
      }
    );

    expect(partialResult.status).toBe('partial_failure');
    expect(partialResult.syncedUserRoomCount).toBe(399);
    expect(partialResult.failures).toHaveLength(1);
    expect(partialResult.failures[0].remainingCount).toBe(6);
    expect(partialResult.auditLogId).toBeTruthy();
    expect(partialResult.partialAuditLogId).toBeTruthy();
    expect(failLogs.size).toBe(2);
  });
});

describe('Developer dashboard client pagination (S3)', () => {
  const dashUser = (uid: string) => ({
    uid,
    username: uid,
    status: 'active',
    isDeveloper: false,
    createdAt: '2026-06-01T00:00:00.000Z',
  });
  const dashRoom = {
    id: 'r1',
    name: 'R1',
    code: '11111111',
    creatorUid: null,
    createdAt: '2026-06-01T00:00:00.000Z',
  };
  const noMore = {
    users: { hasMore: false, nextCursor: null },
    rooms: { hasMore: false, nextCursor: null },
    logs: { hasMore: false, nextCursor: null },
  };

  test('fetchDeveloperDashboardData follows cursors until every section ends', async () => {
    const page1 = {
      ok: true,
      users: [dashUser('u1'), dashUser('u2')],
      rooms: [dashRoom],
      logs: [],
      memberCounts: { r1: 2 },
      pagination: {
        users: { hasMore: true, nextCursor: 'c1' },
        rooms: { hasMore: false, nextCursor: null },
        logs: { hasMore: false, nextCursor: null },
      },
    };
    const page2 = {
      ok: true,
      users: [dashUser('u3')],
      rooms: [dashRoom],
      logs: [],
      memberCounts: { r1: 2 },
      pagination: noMore,
    };
    const pages = [page1, page2];
    const calls: string[] = [];
    let i = 0;
    const fetchImpl = async (url: string) => {
      calls.push(url);
      const payload = pages[Math.min(i, pages.length - 1)];
      i += 1;
      return { ok: true, json: async () => payload } as any;
    };
    const data = await fetchDeveloperDashboardData({
      fetchImpl,
      getIdToken: async () => 'tok',
    } as any);
    expect(data.accounts.map((a) => a.uid)).toEqual(['u1', 'u2', 'u3']);
    expect(data.rooms).toHaveLength(1);
    expect(data.rooms[0].memberCount).toBe(2);
    expect(data.truncated).toBe(false);
    expect(calls).toHaveLength(2);
    // The follow-up fetch carries the users cursor and asks for only
    // one row of the finished sections.
    expect(calls[1]).toContain('users_cursor=c1');
    expect(calls[1]).toContain('rooms_limit=1');
    expect(calls[1]).toContain('logs_limit=1');
  });

  test('fetchDeveloperDashboardData stops at 20 pages and reports truncated', async () => {
    const calls: string[] = [];
    let n = 0;
    const fetchImpl = async (url: string) => {
      calls.push(url);
      n += 1;
      return {
        ok: true,
        json: async () => ({
          ok: true,
          users: [dashUser(`u${n}`)],
          rooms: [],
          logs: [],
          memberCounts: {},
          pagination: {
            users: { hasMore: true, nextCursor: `c${n}` },
            rooms: { hasMore: false, nextCursor: null },
            logs: { hasMore: false, nextCursor: null },
          },
        }),
      } as any;
    };
    const data = await fetchDeveloperDashboardData({
      fetchImpl,
      getIdToken: async () => 'tok',
    } as any);
    expect(calls).toHaveLength(20);
    expect(data.accounts).toHaveLength(20);
    expect(data.truncated).toBe(true);
  });

  test('fetchDeveloperDashboardData works with a server that has no pagination', async () => {
    const fetchImpl = async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        users: [dashUser('u1')],
        rooms: [dashRoom],
        logs: [],
        memberCounts: { r1: 2 },
      }),
    }) as any;
    const data = await fetchDeveloperDashboardData({
      fetchImpl,
      getIdToken: async () => 'tok',
    } as any);
    expect(data.accounts.map((a) => a.uid)).toEqual(['u1']);
    expect(data.truncated).toBe(false);
  });
});
