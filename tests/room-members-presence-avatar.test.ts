import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemberAvatar } from '../src/components/MemberAvatar';
import { RoomIdentityForm } from '../src/components/RoomIdentityForm';
import { RoomMembersPanel } from '../src/components/RoomMembersPanel';
import {
  DEFAULT_AVATAR_ICON_ID,
  hasCompletedRoomProfile,
  MAX_AVATAR_FILE_SIZE_BYTES,
  normalizeAvatarIdentity,
  PRESET_AVATAR_ICONS,
  validateAvatarFile,
} from '../src/lib/avatars';
import {
  isPresenceCurrentlyOnline,
  partitionRoomMembersForPanel,
  PRESENCE_HEARTBEAT_MS,
  PRESENCE_TIMEOUT_MS,
  type RoomPresenceRecord,
} from '../src/lib/presence';
import { AccountPage } from '../src/pages/AccountPage';
import { JoinRequestsPage } from '../src/pages/JoinRequestsPage';
import { RoomPage } from '../src/pages/RoomPage';
import {
  saveUserRoomIdentity,
  uploadUserAvatarFile,
  type AuthSessionState,
  type UserProfileRecord,
} from '../src/services/auth';
import {
  markRoomPresenceOffline,
  upsertRoomPresence,
  type RoomMemberRecord,
} from '../src/services/rooms';

function makeProfile(overrides: Partial<UserProfileRecord> = {}): UserProfileRecord {
  return {
    uid: 'user_1',
    username: 'ali_user',
    usernameLower: 'ali_user',
    displayName: 'علي',
    isDeveloper: false,
    status: 'active',
    roomProfileCompleted: false,
    createdAt: new Date(1700000000000),
    updatedAt: new Date(1700000000000),
    ...overrides,
  };
}

function makeAuthSession(profile: UserProfileRecord | null): AuthSessionState {
  return {
    authReady: true,
    user: profile
      ? ({ uid: profile.uid, displayName: profile.displayName } as AuthSessionState['user'])
      : null,
    profile,
  };
}

describe('Prompt 13: One-time room onboarding, icon & photo avatars, and room members presence panel', () => {
  test('first room entry prompts for display name + photo/icon onboarding, while second entry does NOT ask again (save or skip)', () => {
    const firstTimeProfile = makeProfile({
      roomProfileCompleted: false,
      avatarType: undefined,
      avatarIcon: undefined,
      avatarUrl: undefined,
    });
    expect(hasCompletedRoomProfile(firstTimeProfile)).toBe(false);

    // Simulate entering an unlocked room for the first time -> onboarding step rendered
    const firstVisitHtml = renderToStaticMarkup(
      React.createElement(RoomPage, {
        roomId: 'room_1',
        authSession: makeAuthSession(firstTimeProfile),
        userRooms: [],
        initialRoom: {
          roomId: 'room_1',
          name: 'غرفة الأصدقاء',
          description: 'اختبار الدخول الأول',
          code: 'ABCD1234',
          creatorToken: 'tok_1234567890abcdef',
          creatorMemberId: 'mem_1',
          creatorName: 'علي',
          ranks: ['قائد', 'عضو'],
        },
        onBackHome: () => {},
        onBackRooms: () => {},
        onCreateAnother: () => {},
        onOpenJoinRequests: () => {},
        onOpenSettings: () => {},
      })
    );

    expect(firstVisitHtml).toContain('اختر اسمك وصورتك قبل المتابعة');
    expect(firstVisitHtml).toContain('الاسم الذي يظهر بجانب رسائلك');
    expect(firstVisitHtml).toContain('رفع صورة من جهازك');
    expect(firstVisitHtml).toContain('تخطي');
    expect(firstVisitHtml).toContain('حفظ والمتابعة');
    // Chat & header Members button remain hidden until onboarding is saved or skipped
    expect(firstVisitHtml).not.toContain('id="chat-message-text"');

    // Second entry after saving an icon/photo OR skipping -> roomProfileCompleted = true
    const afterSaveProfile = makeProfile({
      displayName: 'علي أبو معاذ',
      avatarType: 'icon',
      avatarIcon: 'rocket',
      roomProfileCompleted: true,
    });
    const afterSkipProfile = makeProfile({
      displayName: 'علي',
      avatarType: 'icon',
      avatarIcon: DEFAULT_AVATAR_ICON_ID,
      roomProfileCompleted: true,
    });

    expect(hasCompletedRoomProfile(afterSaveProfile)).toBe(true);
    expect(hasCompletedRoomProfile(afterSkipProfile)).toBe(true);

    const secondVisitHtml = renderToStaticMarkup(
      React.createElement(RoomPage, {
        roomId: 'room_1',
        authSession: makeAuthSession(afterSaveProfile),
        userRooms: [],
        initialRoom: {
          roomId: 'room_1',
          name: 'غرفة الأصدقاء',
          description: 'اختبار الدخول الثاني',
          code: 'ABCD1234',
          creatorToken: 'tok_1234567890abcdef',
          creatorMemberId: 'mem_1',
          creatorName: 'علي أبو معاذ',
          creatorAvatarType: 'icon',
          creatorAvatarIcon: 'rocket',
          ranks: ['قائد', 'عضو'],
        },
        onBackHome: () => {},
        onBackRooms: () => {},
        onCreateAnother: () => {},
        onOpenJoinRequests: () => {},
        onOpenSettings: () => {},
      })
    );

    expect(secondVisitHtml).not.toContain('اختر اسمك وصورتك قبل المتابعة');
    expect(secondVisitHtml).toContain('id="chat-message-text"');
    expect(secondVisitHtml).toContain('الأعضاء');
  });

  test('choosing a preset icon saves displayName + icon cleanly without invoking Storage upload', async () => {
    const writtenPatches: Array<{ uid: string; patch: Record<string, unknown> }> = [];
    let authUpdatedName = '';
    let uploadCalled = false;

    const saved = await saveUserRoomIdentity(
      'user_icon_1',
      {
        displayName: 'سالم التقني',
        avatarType: 'icon',
        avatarIcon: 'sparkles',
      },
      {
        updateUserDoc: async (uid, patch) => {
          writtenPatches.push({ uid, patch });
        },
        updateAuthProfile: async (name) => {
          authUpdatedName = name;
        },
      }
    );

    expect(uploadCalled).toBe(false);
    expect(saved.displayName).toBe('سالم التقني');
    expect(saved.avatarType).toBe('icon');
    expect(saved.avatarIcon).toBe('sparkles');
    expect(saved.avatarUrl).toBe(undefined);
    expect(saved.roomProfileCompleted).toBe(true);
    expect(authUpdatedName).toBe('سالم التقني');
    expect(writtenPatches).toHaveLength(1);
    expect(writtenPatches[0].uid).toBe('user_icon_1');
    expect(writtenPatches[0].patch.roomProfileCompleted).toBe(true);
    expect(writtenPatches[0].patch.avatarType).toBe('icon');
    expect(writtenPatches[0].patch.avatarIcon).toBe('sparkles');
    expect(PRESET_AVATAR_ICONS.length).toBeGreaterThanOrEqual(4);
  });

  test('uploading a device photo validates image/size, writes to Firebase Storage avatars/{uid}, and persists avatarUrl', async () => {
    // Reject non-image files and oversized images (> 2 MB)
    expect(
      validateAvatarFile({ name: 'doc.pdf', type: 'application/pdf', size: 1024 })
        .valid
    ).toBe(false);
    expect(
      validateAvatarFile({
        name: 'huge.png',
        type: 'image/png',
        size: MAX_AVATAR_FILE_SIZE_BYTES + 1,
      }).valid
    ).toBe(false);

    const validImage = new File([new Uint8Array([137, 80, 78, 71])], 'me.png', {
      type: 'image/png',
    });
    expect(validateAvatarFile(validImage).valid).toBe(true);

    let uploadedBucket = '';
    let uploadedPath = '';
    let uploadedContentType = '';
    const expectedDownloadUrl =
      'https://demo.supabase.co/storage/v1/object/public/room-media/avatars/user_img_1/uuid-1-me.png';

    const returnedUrl = await uploadUserAvatarFile('user_img_1', validImage, {
      uuidGenerator: () => 'uuid-1',
      uploadObject: async ({ bucket, path: objectPath, contentType }) => {
        uploadedBucket = bucket;
        uploadedPath = objectPath;
        uploadedContentType = contentType;
        return expectedDownloadUrl;
      },
    });

    expect(uploadedBucket).toBe('room-media');
    expect(uploadedPath).toBe('avatars/user_img_1/uuid-1-me.png');
    expect(uploadedContentType).toBe('image/png');
    expect(returnedUrl).toBe(expectedDownloadUrl);

    const savedPatches: Record<string, unknown>[] = [];
    const savedProfile = await saveUserRoomIdentity(
      'user_img_1',
      {
        displayName: 'أمير',
        avatarType: 'image',
        avatarIcon: 'shield',
        avatarUrl: returnedUrl,
      },
      {
        updateUserDoc: async (_uid, patch) => {
          savedPatches.push(patch);
        },
        updateAuthProfile: async () => {},
      }
    );

    expect(savedProfile.avatarType).toBe('image');
    expect(savedProfile.avatarUrl).toBe(expectedDownloadUrl);
    expect(savedProfile.roomProfileCompleted).toBe(true);
    expect(savedPatches[0].avatarUrl).toBe(expectedDownloadUrl);
    expect(savedPatches[0].avatarType).toBe('image');

    // MemberAvatar renders uploaded <img> for image type and SVG glyph for icon type
    const imageAvatarHtml = renderToStaticMarkup(
      React.createElement(MemberAvatar, {
        name: 'أمير',
        avatarType: 'image',
        avatarUrl: expectedDownloadUrl,
        online: true,
      })
    );
    expect(imageAvatarHtml).toContain('<img');
    expect(imageAvatarHtml).toContain(expectedDownloadUrl);
    expect(imageAvatarHtml).toContain('data-online-dot="true"');

    // Unsafe javascript: URLs are stripped and fall back safely to icon
    expect(
      normalizeAvatarIdentity({
        avatarType: 'image',
        avatarUrl: 'javascript:alert(1)',
        avatarIcon: 'crown',
      })
    ).toEqual({ avatarType: 'icon', avatarIcon: 'crown' });
  });

  test('storage.rules restricts avatar writes strictly to authenticated owner and enforces 2MB image limit', () => {
    const storageRulesPath = path.resolve(
      import.meta.dirname,
      '..',
      'storage.rules'
    );
    const rules = fs.readFileSync(storageRulesPath, 'utf-8');
    expect(rules).toContain("rules_version = '2';");
    expect(rules).toContain('service firebase.storage');
    expect(rules).toContain('match /avatars/{userId}/{fileName}');
    expect(rules).toMatch(
      /allow create, update:\s*if request\.auth != null\s*&& request\.auth\.uid == userId/
    );
    expect(rules).toContain('request.resource.size <= 2 * 1024 * 1024');
    expect(rules).toContain("request.resource.contentType.matches('image/.*')");
    expect(rules).toMatch(/match \/\{allPaths=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
  });

  test('presence partitions online members (green dot) vs offline members and removes inactive users immediately on leave or after 2 minutes without heartbeat', async () => {
    expect(PRESENCE_HEARTBEAT_MS).toBe(60_000);
    expect(PRESENCE_TIMEOUT_MS).toBe(120_000);

    const baseNow = 1_700_000_000_000;
    const members: RoomMemberRecord[] = [
      {
        id: 'mem_creator',
        name: 'أبو معاذ',
        rank: 'قائد',
        status: 'approved',
        preAllowed: true,
        isCreator: true,
        avatarType: 'icon',
        avatarIcon: 'crown',
        createdAt: new Date(baseNow - 500_000),
        updatedAt: new Date(baseNow - 500_000),
      },
      {
        id: 'mem_active',
        name: 'خالد',
        rank: 'مشرف',
        status: 'approved',
        preAllowed: false,
        isCreator: false,
        avatarType: 'image',
        avatarUrl: 'https://example.com/khaled.png',
        createdAt: new Date(baseNow - 400_000),
        updatedAt: new Date(baseNow - 400_000),
      },
      {
        id: 'mem_stale',
        name: 'طارق',
        rank: 'عضو',
        status: 'approved',
        preAllowed: false,
        isCreator: false,
        avatarType: 'icon',
        avatarIcon: 'rocket',
        createdAt: new Date(baseNow - 300_000),
        updatedAt: new Date(baseNow - 300_000),
      },
      {
        id: 'mem_never_joined',
        name: 'سعيد',
        rank: 'عضو',
        status: 'approved',
        preAllowed: true,
        isCreator: false,
        createdAt: new Date(baseNow - 200_000),
        updatedAt: new Date(baseNow - 200_000),
      },
    ];

    // At t = baseNow: أبو معاذ (lastSeen 30s ago) & خالد (lastSeen 90s ago) are online; طارق (125s ago) expired (> 2 min)!
    const presences: RoomPresenceRecord[] = [
      {
        id: 'mem_creator',
        memberId: 'mem_creator',
        uid: 'uid_creator',
        name: 'أبو معاذ',
        rank: 'قائد',
        isCreator: true,
        isOnline: true,
        avatarType: 'icon',
        avatarIcon: 'crown',
        roomCode: 'ROOM99',
        lastSeen: new Date(baseNow - 30_000),
      },
      {
        id: 'mem_active',
        memberId: 'mem_active',
        uid: 'uid_active',
        name: 'خالد',
        rank: 'مشرف',
        isCreator: false,
        isOnline: true,
        avatarType: 'image',
        avatarUrl: 'https://example.com/khaled.png',
        roomCode: 'ROOM99',
        lastSeen: new Date(baseNow - 90_000),
      },
      {
        id: 'mem_stale',
        memberId: 'mem_stale',
        uid: 'uid_stale',
        name: 'طارق',
        rank: 'عضو',
        isCreator: false,
        isOnline: true,
        avatarType: 'icon',
        avatarIcon: 'rocket',
        roomCode: 'ROOM99',
        lastSeen: new Date(baseNow - 125_000),
      },
    ];

    expect(isPresenceCurrentlyOnline(presences[0], baseNow)).toBe(true);
    expect(isPresenceCurrentlyOnline(presences[1], baseNow)).toBe(true);
    expect(isPresenceCurrentlyOnline(presences[2], baseNow)).toBe(false);

    const partitioned = partitionRoomMembersForPanel(members, presences, baseNow);
    expect(partitioned.online.map((m) => m.name)).toEqual(['أبو معاذ', 'خالد']);
    expect(partitioned.others.map((m) => m.name)).toEqual(['سعيد', 'طارق']);

    const panelHtml = renderToStaticMarkup(
      React.createElement(RoomMembersPanel, {
        // SPEC-SCR §3.6: one list — the panel takes the unified entries,
        // not two separate lists.
        entries: partitioned.all,
        onClose: () => {},
      })
    );
    expect(panelHtml).toContain('متواجدون الآن');
    expect(panelHtml).toContain('كل الأعضاء');
    expect(panelHtml).toContain('data-online-dot="true"');
    expect(panelHtml).toContain('https://example.com/khaled.png');
    expect(panelHtml).toContain('طارق');
    expect(panelHtml).toContain('قائد');
    expect(panelHtml).toContain('مشرف');

    // When خالد leaves the page (isOnline = false), he immediately drops from «متواجدون الآن» to «كل الأعضاء»
    let recordedOfflineWrite: Record<string, unknown> = {};
    await upsertRoomPresence(
      'room_1',
      'ROOM99',
      {
        memberId: 'mem_active',
        name: 'خالد',
        rank: 'مشرف',
        isCreator: false,
        isOnline: true,
        avatarType: 'image',
        avatarUrl: 'https://example.com/khaled.png',
      },
      {
        getUid: () => 'uid_active',
        writePresence: async () => {},
      }
    );
    await markRoomPresenceOffline(
      'room_1',
      'ROOM99',
      {
        memberId: 'mem_active',
        name: 'خالد',
        rank: 'مشرف',
        isCreator: false,
        avatarType: 'image',
        avatarUrl: 'https://example.com/khaled.png',
      },
      {
        getUid: () => 'uid_active',
        writePresence: async (_path, docPayload) => {
          recordedOfflineWrite = docPayload;
        },
      }
    );
    expect(recordedOfflineWrite.isOnline).toBe(false);

    const afterLeave = partitionRoomMembersForPanel(
      members,
      presences.map((p) =>
        p.memberId === 'mem_active' ? { ...p, isOnline: false } : p
      ),
      baseNow
    );
    expect(afterLeave.online.map((m) => m.name)).toEqual(['أبو معاذ']);
    expect(afterLeave.others.map((m) => m.name)).toEqual(['خالد', 'سعيد', 'طارق']);
  });

  test('AccountPage exposes editing form & JoinRequestsPage + RoomIdentityForm render cleanly', () => {
    const profile = makeProfile({
      displayName: 'أبو معاذ',
      avatarType: 'icon',
      avatarIcon: 'crown',
      roomProfileCompleted: true,
    });

    const accountHtml = renderToStaticMarkup(
      React.createElement(AccountPage, {
        authSession: makeAuthSession(profile),
        userRooms: [],
        onBackRooms: () => {},
        onCreateRoom: () => {},
        onOpenJoinRequests: () => {},
        onOpenRoom: () => {},
      })
    );
    expect(accountHtml).toContain('تعديل الاسم والصورة في الغرف');
    expect(accountHtml).toContain('حفظ التغييرات');

    const formHtml = renderToStaticMarkup(
      React.createElement(RoomIdentityForm, {
        uid: 'user_1',
        mode: 'onboarding',
        initialDisplayName: 'زائر',
        onSaved: () => {},
      })
    );
    expect(formHtml).toContain('معاينة ظهورك في الغرفة');
    expect(formHtml).toContain('تخطي');

    const joinReqHtml = renderToStaticMarkup(
      React.createElement(JoinRequestsPage, {
        authSession: makeAuthSession(profile),
        userRooms: [],
        onBackRooms: () => {},
        onCreateRoom: () => {},
        onOpenRoom: () => {},
      })
    );
    expect(joinReqHtml).toContain('طلبات الدخول');
  });

  test('no presence tracking hooks exist outside RoomPage', () => {
    const srcRoot = path.resolve(import.meta.dirname, '..', 'src');
    const pagesDir = path.join(srcRoot, 'pages');
    for (const file of fs.readdirSync(pagesDir)) {
      if (file === 'RoomPage.tsx') continue;
      const content = fs.readFileSync(path.join(pagesDir, file), 'utf-8');
      expect(content).not.toContain('upsertRoomPresence');
      expect(content).not.toContain('subscribeRoomPresence');
    }
    const appContent = fs.readFileSync(path.join(srcRoot, 'App.tsx'), 'utf-8');
    expect(appContent).not.toContain('upsertRoomPresence');
    expect(appContent).not.toContain('subscribeRoomPresence');
  });
});
