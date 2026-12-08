import { readFileSync } from 'node:fs';
import type { User } from 'firebase/auth';
import { parseHashRoute } from '../src/App';
import {
  isDeveloperSession,
  isSuspendedSession,
  type AuthSessionState,
} from '../src/services/auth';
import {
  computeDeveloperStats,
  filterDeveloperAccounts,
  filterDeveloperRooms,
  formatDeveloperActionLabel,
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
        ranks: ['قائد', 'عضو'],
        memberCount: 4,
        totalMemberRecords: 5,
        messageCount: 12,
        createdAt: new Date(2000),
        allowedMembers: [],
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
        ranks: ['مشرف', 'عضو'],
        memberCount: 2,
        totalMemberRecords: 2,
        messageCount: 5,
        createdAt: new Date(1000),
        allowedMembers: [],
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
  });
});
