import { readFileSync } from 'node:fs';
import QRCode from 'qrcode';
import { parseHashRoute } from '../src/App';
import { buildRoomShareUrl } from '../src/lib/share';
import {
  hashToInternalEmail,
  usernameToHashId,
  validateUsernameInput,
} from '../src/services/auth';
import {
  approveJoinRequest,
  claimPreAllowedMember,
  DEFAULT_ROOM_RANKS,
  filterRoomsByName,
  findPreAllowedApprovedMember,
  generateRoomCode,
  mergeCreatorSessions,
  normalizeRanksList,
  sortMessagesChronologically,
  submitJoinRequest,
  type RoomMemberRecord,
  type RoomMessageRecord,
  type RoomSearchResult,
  type RoomSettingsBatchOp,
} from '../src/services/rooms';

function setLocation(hash: string, pathname: string, origin = 'https://apps.example.com'): void {
  (globalThis as unknown as { window: unknown }).window = {
    location: { hash, pathname, origin },
  };
}

describe('Room creation, routing, search, members, ranks, join requests, chat, and sharing', () => {
  test('generateRoomCode produces unambiguous random codes of requested length', () => {
    const codeA = generateRoomCode(8);
    const codeB = generateRoomCode(8);
    expect(codeA).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    expect(codeB).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    expect(codeA).not.toBe(codeB);
  });

  test('normalizeRanksList trims, deduplicates case-insensitively, and falls back to defaults', () => {
    expect(normalizeRanksList()).toEqual([...DEFAULT_ROOM_RANKS]);
    expect(normalizeRanksList([])).toEqual([...DEFAULT_ROOM_RANKS]);
    expect(
      normalizeRanksList(['  قائد ', 'نائب', 'قائد', 'مشرف', 'عضو'])
    ).toEqual(['قائد', 'نائب', 'مشرف', 'عضو']);
  });

  test('findPreAllowedApprovedMember matches only active approved pre-allowed non-creator members', () => {
    const members: RoomMemberRecord[] = [
      {
        id: 'c1',
        name: 'أبو معاذ',
        rank: 'قائد',
        status: 'approved',
        preAllowed: true,
        isCreator: true,
        createdAt: null,
        updatedAt: null,
      },
      {
        id: 'm1',
        name: 'خالد',
        rank: 'مشرف',
        status: 'approved',
        preAllowed: true,
        isCreator: false,
        createdAt: null,
        updatedAt: null,
      },
      {
        id: 'm2',
        name: 'سعيد',
        rank: 'عضو',
        status: 'removed',
        preAllowed: true,
        isCreator: false,
        createdAt: null,
        updatedAt: null,
      },
    ];

    expect(findPreAllowedApprovedMember(members, ' خالد ')?.id).toBe('m1');
    expect(findPreAllowedApprovedMember(members, 'سعيد')).toBeNull();
    expect(findPreAllowedApprovedMember(members, 'أبو معاذ')).toBeNull();
    expect(findPreAllowedApprovedMember(members, 'زائر جديد')).toBeNull();
  });

  test('buildRoomShareUrl builds canonical hash link with roomId only', () => {
    setLocation('#/room/abc123', '/');
    const url = buildRoomShareUrl('room_ABC_123');
    expect(url).toBe('https://apps.example.com/#/room/room_ABC_123');
    expect(url).not.toContain('code=');
  });

  test('parseHashRoute handles /rooms, /create-room, /join-requests, and /room/<roomId> in hash and pathname forms', () => {
    setLocation('#/rooms', '/');
    expect(parseHashRoute()).toBe('/rooms');

    setLocation('#/rooms/', '/');
    expect(parseHashRoute()).toBe('/rooms');

    setLocation('', '/rooms');
    expect(parseHashRoute()).toBe('/rooms');

    setLocation('#/create-room', '/');
    expect(parseHashRoute()).toBe('/create-room');

    setLocation('#/create-room/', '/');
    expect(parseHashRoute()).toBe('/create-room');

    setLocation('', '/create-room');
    expect(parseHashRoute()).toBe('/create-room');

    setLocation('#/join-requests', '/');
    expect(parseHashRoute()).toBe('/join-requests');

    setLocation('#/join-requests/Rm9xYz12', '/');
    expect(parseHashRoute()).toBe('/join-requests/Rm9xYz12');

    setLocation('', '/join-requests');
    expect(parseHashRoute()).toBe('/join-requests');

    setLocation('', '/join-requests/Rm9xYz12');
    expect(parseHashRoute()).toBe('/join-requests/Rm9xYz12');

    setLocation('#/room/Rm9xYz12', '/');
    expect(parseHashRoute()).toBe('/room/Rm9xYz12');

    setLocation('#/room/Rm9xYz12/', '/');
    expect(parseHashRoute()).toBe('/room/Rm9xYz12');

    setLocation('', '/room/Rm9xYz12');
    expect(parseHashRoute()).toBe('/room/Rm9xYz12');

    setLocation('#/room/Rm9xYz12/settings', '/');
    expect(parseHashRoute()).toBe('/room/Rm9xYz12/settings');

    setLocation('', '/room/Rm9xYz12/settings');
    expect(parseHashRoute()).toBe('/room/Rm9xYz12/settings');

    setLocation('#/account', '/');
    expect(parseHashRoute()).toBe('/account');

    setLocation('', '/account');
    expect(parseHashRoute()).toBe('/account');
  });

  test('filterRoomsByName filters rooms strictly by room name', () => {
    const rooms: RoomSearchResult[] = [
      {
        id: '1',
        name: 'غرفة المطورين',
        description: 'نقاش عام حول البرمجة',
        ranks: ['قائد', 'عضو'],
        createdAt: new Date(2000),
      },
      {
        id: '2',
        name: 'دعم التطبيقات',
        description: 'أسئلة حول غرفة المطورين',
        ranks: ['مشرف', 'عضو'],
        createdAt: new Date(1000),
      },
    ];

    expect(filterRoomsByName(rooms, '')).toHaveLength(2);
    expect(filterRoomsByName(rooms, 'المطورين').map((r) => r.id)).toEqual(['1']);
    expect(filterRoomsByName(rooms, 'دعم').map((r) => r.id)).toEqual(['2']);
  });

  test('sortMessagesChronologically orders oldest to newest with pending timestamps at end', () => {
    const msgs: RoomMessageRecord[] = [
      {
        id: 'pending',
        senderName: 'علي',
        senderRank: 'عضو',
        memberId: 'm3',
        text: 'رسالة الآن',
        ts: null,
      },
      {
        id: 'm2',
        senderName: 'سعد',
        senderRank: 'مشرف',
        memberId: 'm2',
        text: 'الثانية',
        ts: new Date(2000),
      },
      {
        id: 'm1',
        senderName: 'أحمد',
        senderRank: 'قائد',
        memberId: 'm1',
        text: 'الأولى',
        ts: new Date(1000),
      },
    ];

    expect(sortMessagesChronologically(msgs).map((m) => m.id)).toEqual([
      'm1',
      'm2',
      'pending',
    ]);
  });

  test('QRCode generates valid PNG data URL for room share link', async () => {
    setLocation('', '/');
    const url = buildRoomShareUrl('Rm9xYz12');
    const dataUrl = await QRCode.toDataURL(url, { width: 256, margin: 2 });
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);
  });

  test('RoomsPage, CreateRoomPage, JoinRequestsPage, RoomPage, and Navbar implement required copy and flows', () => {
    const roomsSource = readFileSync(
      new URL('../src/pages/RoomsPage.tsx', import.meta.url),
      'utf8'
    );
    expect(roomsSource).toContain('غرف الدردشة');
    expect(roomsSource).toContain('ابحث عن غرفة بالاسم');
    expect(roomsSource).toContain('إنشاء غرفة');
    expect(roomsSource).toContain('طلبات الدخول');

    const createSource = readFileSync(
      new URL('../src/pages/CreateRoomPage.tsx', import.meta.url),
      'utf8'
    );
    expect(createSource).toContain('اسم الغرفة');
    expect(createSource).toContain('وصف قصير');
    expect(createSource).toContain('توليد رمز');
    expect(createSource).toContain('generateRoomCode');
    expect(createSource).toContain('قائمة الرتب');
    expect(createSource).toContain('أسماء الأعضاء المسموح لهم');

    const joinReqSource = readFileSync(
      new URL('../src/pages/JoinRequestsPage.tsx', import.meta.url),
      'utf8'
    );
    expect(joinReqSource).toContain('طلبات الدخول');
    expect(joinReqSource).toContain('موافقة');
    expect(joinReqSource).toContain('رفض');
    expect(joinReqSource).toContain('قائمة الأعضاء ورتبهم');
    expect(joinReqSource).toContain('إخراج');
    expect(joinReqSource).toContain('approveJoinRequest(');
    expect(joinReqSource).toContain('rejectJoinRequest(');
    expect(joinReqSource).toContain('updateMemberRank(');
    expect(joinReqSource).toContain('removeMember(');

    const roomSource = readFileSync(
      new URL('../src/pages/RoomPage.tsx', import.meta.url),
      'utf8'
    );
    expect(roomSource).toContain('أدخل رمز الغرفة للدخول');
    expect(roomSource).toContain('الرمز غير صحيح');
    expect(roomSource).toContain('تقديم طلب دخول');
    expect(roomSource).toContain('رُفض طلبك');
    expect(roomSource).toContain('displayRank');
    expect(roomSource).toContain('verifyRoomCodeAndFetchMembers(');
    expect(roomSource).not.toContain('fetchRoomMessages(roomId, candidate)');
    const roomsServiceSource = readFileSync(
      new URL('../src/services/rooms.ts', import.meta.url),
      'utf8'
    );
    expect(roomsServiceSource).toContain('verifyMessagesGate');
    expect(roomSource).toContain('subscribeRoomMessages(');
    expect(roomSource).toContain('subscribeRoomPublicInfo(');
    expect(roomSource).toContain('sendRoomMessage(');
    expect(roomSource).toContain('isCreatorActive && gateStep === \'unlocked\'');
    expect(roomSource).toContain('الإعدادات');
    expect(roomSource).toContain('لا رسائل بعد — ابدأ النقاش');
    expect(roomSource).toContain('إرسال');
    expect(roomSource).toContain('نسخ الرمز');
    expect(roomSource).toContain('تحميل الصورة');
    expect(roomSource).toContain('نسخ الرابط');

    const settingsSource = readFileSync(
      new URL('../src/pages/RoomSettingsPage.tsx', import.meta.url),
      'utf8'
    );
    expect(settingsSource).toContain('تعديل إعدادات الغرفة');
    expect(settingsSource).toContain('getCreatorSessionForRoom(roomId)');
    expect(settingsSource).toContain('غير مسموح بالوصول');
    expect(settingsSource).toContain('اسم الغرفة');
    expect(settingsSource).toContain('الوصف');
    expect(settingsSource).toContain('رمز الدخول');
    expect(settingsSource).toContain('قائمة الرتب');
    expect(settingsSource).toContain('أسماء الأعضاء المسموح لهم');
    expect(settingsSource).toContain('حفظ التعديلات');
    expect(settingsSource).toContain('updateRoomSettings(');

    const navbarSource = readFileSync(
      new URL('../src/components/Navbar.tsx', import.meta.url),
      'utf8'
    );
    const whatsNewIdx = navbarSource.indexOf('ما الجديد');
    const roomsIdx = navbarSource.indexOf('غرف الدردشة');
    const lockIdx = navbarSource.indexOf('<Lock');
    expect(whatsNewIdx).toBeGreaterThan(-1);
    expect(roomsIdx).toBeGreaterThan(whatsNewIdx);
    expect(lockIdx).toBeGreaterThan(whatsNewIdx);
    expect(lockIdx).toBeLessThan(roomsIdx);
    expect(navbarSource).toContain('التطبيقات');
    expect(navbarSource).toContain('GitHub');
    expect(navbarSource).not.toContain('إنشاء غرفة');

    const accountSource = readFileSync(
      new URL('../src/pages/AccountPage.tsx', import.meta.url),
      'utf8'
    );
    expect(accountSource).toContain('تسجيل الخروج');
    expect(accountSource).toContain('غرفي المحفوظة');
    expect(accountSource).toContain('AuthGatePanel');

    const authPanelSource = readFileSync(
      new URL('../src/components/AuthGatePanel.tsx', import.meta.url),
      'utf8'
    );
    expect(authPanelSource).toContain('المعرف (اسم المستخدم)');
    expect(authPanelSource).toContain('اسم العرض');
    expect(authPanelSource).toContain('كلمة السر');
    expect(authPanelSource).toContain('إنشاء حساب');
    expect(authPanelSource).toContain('تسجيل الدخول');
    expect(authPanelSource).not.toContain('البريد الإلكتروني');

    expect(createSource).toContain('AuthGatePanel');
    expect(roomSource).toContain('AuthGatePanel');
    expect(settingsSource).toContain('AuthGatePanel');
    expect(joinReqSource).toContain('AuthGatePanel');
  });

  test('auth helpers validate Arabic & Latin usernames, derive deterministic synthetic emails, and merge synced creator rooms', async () => {
    expect(validateUsernameInput('  Ahmad_Dev  ')).toEqual({
      valid: true,
      username: 'Ahmad_Dev',
      usernameLower: 'ahmad_dev',
    });
    expect(validateUsernameInput('أحمد_1')).toEqual({
      valid: true,
      username: 'أحمد_1',
      usernameLower: 'أحمد_1',
    });
    expect(validateUsernameInput('has space').valid).toBe(false);
    expect(validateUsernameInput('a').valid).toBe(false);

    const hashA = await usernameToHashId('ahmad_dev');
    const hashB = await usernameToHashId('أحمد_1');
    expect(hashA).toMatch(/^[a-f0-9]{64}$/);
    expect(hashB).toMatch(/^[a-f0-9]{64}$/);
    expect(hashA).not.toBe(hashB);

    const emailA = hashToInternalEmail(hashA);
    expect(emailA).toMatch(/^u_[a-f0-9]{40}@users\.apps-showcase\.invalid$/);

    const merged = mergeCreatorSessions(
      [
        {
          roomId: 'r1',
          roomName: 'غرفة متزامنة',
          role: 'creator',
          roomCode: 'XYZ123',
          creatorToken: 'TOKEN_1234567890123456',
          memberId: 'm1',
          memberName: 'أحمد',
          rank: 'قائد',
          updatedAt: null,
        },
      ],
      []
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].roomId).toBe('r1');
    expect(merged[0].code).toBe('XYZ123');
  });

  test('Prompt 16: pre-allowed member enters immediately by claiming userId + updatedAt without creating any join request', async () => {
    let capturedClaimPatch: { path: string; patch: Record<string, unknown> } | null = null;
    await claimPreAllowedMember('room_99', 'mem_pre_1', 'live99', {
      getUid: () => 'uid_khalid',
      updateMemberDoc: async (path, patch) => {
        capturedClaimPatch = { path, patch };
      },
    });
    expect(capturedClaimPatch).not.toBeNull();
    expect(capturedClaimPatch!.path).toBe('rooms/room_99/members/mem_pre_1');
    expect(Object.keys(capturedClaimPatch!.patch).sort()).toEqual([
      'updatedAt',
      'userId',
    ]);
    expect(capturedClaimPatch!.patch.userId).toBe('uid_khalid');

    let joinRequestCreated = false;
    let claimedTarget: { roomId: string; memberId: string; code: string } | null =
      null;
    let syncedUserRoom: Record<string, unknown> | null = null;

    const joinRes = await submitJoinRequest(
      'room_99',
      'LIVE99',
      ' خالد ',
      'عضو',
      'غرفة الاختبار',
      undefined,
      {
        getUid: () => 'uid_khalid',
        fetchMembers: async () => [
          {
            id: 'mem_pre_1',
            name: 'خالد',
            rank: 'مشرف',
            status: 'approved',
            roomCode: 'LIVE99',
            preAllowed: true,
            isCreator: false,
            createdAt: null,
            updatedAt: null,
          },
        ],
        claimPreAllowed: async (roomId, memberId, code) => {
          claimedTarget = { roomId, memberId, code };
        },
        createJoinRequestDoc: async () => {
          joinRequestCreated = true;
          return 'req_unexpected';
        },
        syncUserRoom: async (_uid, entry) => {
          syncedUserRoom = entry as unknown as Record<string, unknown>;
        },
      }
    );

    expect(joinRequestCreated).toBe(false);
    expect(claimedTarget).toEqual({
      roomId: 'room_99',
      memberId: 'mem_pre_1',
      code: 'LIVE99',
    });
    expect(joinRes.kind).toBe('pre_approved');
    if (joinRes.kind === 'pre_approved') {
      expect(joinRes.member.id).toBe('mem_pre_1');
      expect(joinRes.member.rank).toBe('مشرف');
      expect(joinRes.member.userId).toBe('uid_khalid');
    }
    expect(syncedUserRoom).toEqual({
      roomId: 'room_99',
      roomName: 'غرفة الاختبار',
      role: 'member',
      roomCode: 'LIVE99',
      memberId: 'mem_pre_1',
      memberName: 'خالد',
      rank: 'مشرف',
    });

    const roomSource = readFileSync(
      new URL('../src/pages/RoomPage.tsx', import.meta.url),
      'utf8'
    );
    expect(roomSource).toContain('claimPreAllowedMember(');
  });

  test('Prompt 16: submitJoinRequest resolves a taken profile icon to a free icon in the request (REV-B3)', async () => {
    let capturedPayload: Record<string, unknown> | null = null;
    const joinRes = await submitJoinRequest(
      'room_99',
      'LIVE99',
      'جديد',
      'عضو',
      'غرفة الاختبار',
      { avatarType: 'icon', avatarIcon: 'shield' },
      {
        getUid: () => 'uid_new',
        fetchMembers: async () => [
          {
            id: 'mem1',
            name: 'علي',
            rank: 'قائد',
            status: 'approved',
            roomCode: 'LIVE99',
            preAllowed: false,
            isCreator: true,
            userId: 'uid1',
            avatarType: 'icon',
            avatarIcon: 'shield',
            createdAt: null,
            updatedAt: null,
          },
          {
            id: 'mem2',
            name: 'خالد',
            rank: 'عضو',
            status: 'approved',
            roomCode: 'LIVE99',
            preAllowed: false,
            isCreator: false,
            userId: 'uid2',
            avatarType: 'icon',
            avatarIcon: 'crown',
            createdAt: null,
            updatedAt: null,
          },
        ],
        createJoinRequestDoc: async (_roomId, payload) => {
          capturedPayload = payload;
          return 'req_new';
        },
        syncUserRoom: async () => {},
      }
    );
    expect(joinRes.kind).toBe('pending');
    // The profile icon (shield) is taken — the request carries the
    // first free icon instead, never the duplicate.
    expect(capturedPayload).not.toBeNull();
    expect(
      (capturedPayload as unknown as Record<string, unknown>).avatarIcon
    ).toBe('sparkles');
  });

  test('Prompt 16: pre-approved join keeps the member icon when the profile icon is taken (REV-B3)', async () => {
    let avatarUpdateCalled = false;
    const joinRes = await submitJoinRequest(
      'room_99',
      'LIVE99',
      ' خالد ',
      'عضو',
      'غرفة الاختبار',
      { avatarType: 'icon', avatarIcon: 'shield' },
      {
        getUid: () => 'uid_khalid',
        fetchMembers: async () => [
          {
            id: 'mem_pre_1',
            name: 'خالد',
            rank: 'مشرف',
            status: 'approved',
            roomCode: 'LIVE99',
            preAllowed: true,
            isCreator: false,
            avatarType: 'icon',
            avatarIcon: 'rocket',
            createdAt: null,
            updatedAt: null,
          },
          {
            id: 'mem_other',
            name: 'علي',
            rank: 'قائد',
            status: 'approved',
            roomCode: 'LIVE99',
            preAllowed: false,
            isCreator: true,
            userId: 'uid1',
            avatarType: 'icon',
            avatarIcon: 'shield',
            createdAt: null,
            updatedAt: null,
          },
        ],
        claimPreAllowed: async () => {},
        updateMemberAvatar: async () => {
          avatarUpdateCalled = true;
        },
        createJoinRequestDoc: async () => {
          throw new Error('must not create a join request');
        },
        syncUserRoom: async () => {},
      }
    );
    expect(joinRes.kind).toBe('pre_approved');
    // The profile icon is taken: the member keeps their own icon —
    // no avatar overwrite at all (spec §9 F5).
    expect(avatarUpdateCalled).toBe(false);
    if (joinRes.kind === 'pre_approved') {
      expect(joinRes.member.avatarIcon).toBe('rocket');
    }
  });

  test('Prompt 16: approveJoinRequest reuses matching pre-allowed or existing member record instead of creating duplicates', async () => {
    let seq = 0;
    const opsA: RoomSettingsBatchOp[] = [];
    const resA = await approveJoinRequest(
      'room_99',
      'LIVE99',
      'CREATOR_TOKEN_1234567890ABCD',
      {
        id: 'req_1',
        name: 'خالد',
        requestedRank: 'عضو',
        uid: 'uid_khalid',
        createdAt: new Date(1000),
      },
      'مشرف',
      {
        listMembers: async () => [
          {
            id: 'mem_pre_1',
            name: 'خالد',
            rank: 'مشرف',
            status: 'approved',
            roomCode: 'LIVE99',
            preAllowed: true,
            isCreator: false,
            createdAt: null,
            updatedAt: null,
          },
        ],
        allocateDocId: () => `doc_${++seq}`,
        commitBatchOps: async (ops) => {
          opsA.push(...ops);
        },
      }
    );

    expect(resA.memberId).toBe('mem_pre_1');
    const createdMemberOpsA = opsA.filter(
      (op) => op.collectionPath === 'rooms/room_99/members' && op.kind === 'set'
    );
    const updatedMemberOpsA = opsA.filter(
      (op) => op.collectionPath === 'rooms/room_99/members' && op.kind === 'update'
    );
    expect(createdMemberOpsA).toHaveLength(0);
    expect(updatedMemberOpsA).toHaveLength(1);
    expect(updatedMemberOpsA[0].docId).toBe('mem_pre_1');
    expect(updatedMemberOpsA[0].data.userId).toBe('uid_khalid');
    const decisionOpA = opsA.find(
      (op) => op.collectionPath === 'rooms/room_99/decisions'
    );
    expect(decisionOpA?.data.memberId).toBe('mem_pre_1');

    // Also reuses an existing member record matched by userId without creating a duplicate
    const opsB: RoomSettingsBatchOp[] = [];
    const resB = await approveJoinRequest(
      'room_99',
      'LIVE99',
      'CREATOR_TOKEN_1234567890ABCD',
      {
        id: 'req_2',
        name: 'خالد',
        requestedRank: 'عضو',
        uid: 'uid_khalid',
        createdAt: new Date(2000),
      },
      'مشرف',
      {
        listMembers: async () => [
          {
            id: 'mem_existing_uid',
            name: 'خالد',
            rank: 'عضو',
            status: 'removed',
            roomCode: 'LIVE99',
            preAllowed: false,
            isCreator: false,
            userId: 'uid_khalid',
            createdAt: null,
            updatedAt: null,
          },
        ],
        allocateDocId: () => `doc_${++seq}`,
        commitBatchOps: async (ops) => {
          opsB.push(...ops);
        },
      }
    );

    expect(resB.memberId).toBe('mem_existing_uid');
    expect(
      opsB.filter(
        (op) => op.collectionPath === 'rooms/room_99/members' && op.kind === 'set'
      )
    ).toHaveLength(0);
    expect(
      opsB.find((op) => op.collectionPath === 'rooms/room_99/members')?.docId
    ).toBe('mem_existing_uid');
  });
});



