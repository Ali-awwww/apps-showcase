// Launch item 4 — app permissions (SPEC-LAUNCH-ITEM4):
// every app declares its real sensitive permissions (read from each
// repo's real AndroidManifest.xml on main, 2026-12-11 — see the SPEC),
// the detail page shows them BEFORE the download button, warns about
// sideloading, and links «إبلاغ عن مشكلة» to the repo's GitHub Issues.
import { readFileSync } from 'node:fs';
import { APPS_CATALOG } from '../src/data/apps';

const DETAIL_SOURCE = readFileSync(
  new URL('../src/pages/AppDetailPage.tsx', import.meta.url),
  'utf8'
);
const PERMISSIONS_SOURCE = readFileSync(
  new URL('../src/components/AppPermissions.tsx', import.meta.url),
  'utf8'
);

// Every permission id used in the catalog must be a real Android
// permission name read from a manifest (or 'accessibility-service',
// the service declaration, which is not a uses-permission but is the
// most sensitive grant of all). Nothing invented.
const KNOWN_PERMISSION_IDS = new Set([
  'accessibility-service',
  'android.permission.INTERNET',
  'android.permission.QUERY_ALL_PACKAGES',
  'android.permission.PACKAGE_USAGE_STATS',
  'android.permission.RECORD_AUDIO',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.SCHEDULE_EXACT_ALARM',
  'com.android.alarm.permission.SET_ALARM',
  'android.permission.MANAGE_EXTERNAL_STORAGE',
  'android.permission.SYSTEM_ALERT_WINDOW',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.USE_BIOMETRIC',
  'android.permission.USE_FINGERPRINT',
  'android.permission.WRITE_SETTINGS',
  'android.permission.MODIFY_AUDIO_SETTINGS',
  'android.permission.READ_MEDIA_AUDIO',
  'android.permission.READ_MEDIA_VIDEO',
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.WRITE_EXTERNAL_STORAGE',
  'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
]);

// Expected counts, from the manifests read for the SPEC:
// phone-agent 16, AW 9, Vibe 3, crash-diagnoser 3, family-games 0,
// sadiq-al-muslim 4, sibaq 1, abu-jrin-market 2.
const EXPECTED_COUNTS: Record<string, number> = {
  'phone-agent': 16,
  '-AW': 9,
  '-Vibe-coding': 3,
  'crash-diagnoser': 3,
  'family-games': 0,
  'sadiq-al-muslim': 4,
  'sibaq-al-maalumat': 1,
  'abu-jrin-market': 2,
};

describe('launch item 4 — permissions data is filled for every app', () => {
  test('all eight apps declare a permissions array', () => {
    expect(APPS_CATALOG.length).toBe(8);
    for (const app of APPS_CATALOG) {
      expect(Array.isArray(app.permissions)).toBe(true);
    }
  });

  test('counts match the real manifests (SPEC §2)', () => {
    for (const app of APPS_CATALOG) {
      expect(app.permissions?.length).toBe(EXPECTED_COUNTS[app.repo]);
    }
  });

  test('phone-agent, first and in detail: accessibility, mic, app list, usage stats', () => {
    const agent = APPS_CATALOG.find((a) => a.repo === 'phone-agent');
    const ids = (agent?.permissions ?? []).map((p) => p.id);
    for (const id of [
      'accessibility-service',
      'android.permission.RECORD_AUDIO',
      'android.permission.QUERY_ALL_PACKAGES',
      'android.permission.PACKAGE_USAGE_STATS',
      'android.permission.MANAGE_EXTERNAL_STORAGE',
      'android.permission.SYSTEM_ALERT_WINDOW',
    ]) {
      expect(ids).toContain(id);
    }
  });

  test('family-games declares explicitly zero sensitive permissions (offline by design)', () => {
    const games = APPS_CATALOG.find((a) => a.repo === 'family-games');
    expect(games?.permissions).toEqual([]);
  });

  test('every permission has a real id, a plain-Arabic title and a why', () => {
    for (const app of APPS_CATALOG) {
      const ids = new Set<string>();
      for (const p of app.permissions ?? []) {
        expect(KNOWN_PERMISSION_IDS.has(p.id)).toBe(true);
        expect(typeof p.title).toBe('string');
        expect(p.title.trim().length).toBeGreaterThan(0);
        expect(typeof p.why).toBe('string');
        expect(p.why.trim().length).toBeGreaterThan(0);
        expect(ids.has(p.id)).toBe(false);
        ids.add(p.id);
      }
    }
  });
});

describe('launch item 4 — detail page wiring', () => {
  test('the component exists and handles the empty case honestly', () => {
    expect(PERMISSIONS_SOURCE.includes('export function AppPermissions')).toBe(
      true
    );
    expect(PERMISSIONS_SOURCE.includes('export function SideloadWarning')).toBe(
      true
    );
    expect(
      PERMISSIONS_SOURCE.includes('export function ReportIssueButton')
    ).toBe(true);
    expect(PERMISSIONS_SOURCE.includes('لا يحتاج أي صلاحية حساسة')).toBe(
      true
    );
  });

  test('the permissions section renders BEFORE the download block', () => {
    expect(
      DETAIL_SOURCE.includes("from '../components/AppPermissions'")
    ).toBe(true);
    const permissionsAt = DETAIL_SOURCE.indexOf('<AppPermissions');
    const downloadAt = DETAIL_SOURCE.indexOf('pt-5 border-t');
    expect(permissionsAt).toBeGreaterThan(-1);
    expect(downloadAt).toBeGreaterThan(-1);
    expect(permissionsAt).toBeLessThan(downloadAt);
  });

  test('the sideload warning renders before the «تحميل APK» button', () => {
    expect(DETAIL_SOURCE.includes('<SideloadWarning')).toBe(true);
    expect(PERMISSIONS_SOURCE.includes('خارج Google Play')).toBe(true);
    expect(PERMISSIONS_SOURCE.includes('المنصة الرسمية')).toBe(true);
    const warningAt = DETAIL_SOURCE.indexOf('<SideloadWarning');
    const downloadAt = DETAIL_SOURCE.indexOf('تحميل APK');
    expect(warningAt).toBeGreaterThan(-1);
    expect(warningAt).toBeLessThan(downloadAt);
  });

  test('«إبلاغ عن مشكلة» links to the app repo GitHub Issues', () => {
    expect(DETAIL_SOURCE.includes('<ReportIssueButton')).toBe(true);
    expect(PERMISSIONS_SOURCE.includes('/issues/new')).toBe(true);
    expect(PERMISSIONS_SOURCE.includes('إبلاغ عن مشكلة')).toBe(true);
  });
});
