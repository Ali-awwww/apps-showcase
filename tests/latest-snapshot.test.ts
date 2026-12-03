// Cycle 6 — server latest snapshot: size formatting + old-cache
// normalisation (deltaUrl undefined-vs-null, backlog item 5 / QA-5 §6).
import {
  buildSnapshot,
  formatSizeBytes,
  type LatestReleaseItem,
  type LatestSnapshot,
} from '../functions/api/_lib/latest';

function maItem(overrides: Partial<LatestReleaseItem> = {}): LatestReleaseItem {
  return {
    repo: 'muslim-assistant',
    name: 'مساعد المسلم',
    category: 'إسلامي',
    hasRelease: true,
    tag: 'v1.3.9+324',
    publishedAt: '2026-12-03T02:54:35Z',
    damascus: '3 ديسمبر 2026، 5:54 ص',
    damascusDate: '3 ديسمبر 2026',
    relative: 'منذ 11 ساعة',
    apkUrl:
      'https://github.com/Ali-awwww/muslim-assistant/releases/download/v1.3.9%2B324/app-release.apk',
    apkName: 'app-release.apk',
    apkSizeBytes: 91943909,
    apkDownloadCount: 1234,
    deltaUrl:
      'https://github.com/Ali-awwww/muslim-assistant/releases/download/v1.3.9%2B324/qabas-1.3.9%2B324-from-1.3.8%2B323.delta',
    deltaName: 'qabas-1.3.9+324-from-1.3.8+323.delta',
    deltaSizeBytes: 8719773,
    webUrl: null,
    androidScheme: null,
    htmlUrl:
      'https://github.com/Ali-awwww/muslim-assistant/releases/tag/v1.3.9%2B324',
    body: 'تحديث',
    isNew: true,
    fetchError: false,
    ...overrides,
  };
}

describe('formatSizeBytes', () => {
  test('formats the live MA APK size', () => {
    expect(formatSizeBytes(91943909)).toBe('87.7 MB');
  });
  test('formats the live delta size', () => {
    expect(formatSizeBytes(8719773)).toBe('8.3 MB');
  });
  test('null and zero are absent, not "0 KB"', () => {
    expect(formatSizeBytes(null)).toBeNull();
    expect(formatSizeBytes(0)).toBeNull();
    expect(formatSizeBytes(-5)).toBeNull();
  });
  test('sub-KB rounds up to 1 KB, GB branch works', () => {
    expect(formatSizeBytes(500)).toBe('1 KB');
    expect(formatSizeBytes(1536)).toBe('2 KB');
    expect(formatSizeBytes(1073741824)).toBe('1.0 GB');
  });
});

describe('buildSnapshot normalisation', () => {
  test('old v1 KV cache item (no delta/web/scheme fields) becomes null, not undefined', () => {
    // A v1 cache entry, as stored: the delta fields did not exist yet.
    const v1Item = JSON.parse(
      JSON.stringify({
        ...maItem(),
        deltaUrl: undefined,
        deltaName: undefined,
        deltaSizeBytes: undefined,
        webUrl: undefined,
        androidScheme: undefined,
      })
    ) as LatestReleaseItem;
    const snapshot: LatestSnapshot = buildSnapshot(
      [v1Item],
      Date.now(),
      'cache',
      true,
      false
    );
    const item = snapshot.items[0];
    expect(item.deltaUrl).toBeNull();
    expect(item.deltaName).toBeNull();
    expect(item.deltaSizeBytes).toBeNull();
    expect(item.webUrl).toBeNull();
    expect(item.androidScheme).toBeNull();
    // And the absence is null, never undefined, for every consumer.
    expect('deltaUrl' in item).toBeTruthy();
    expect(item.deltaUrl === undefined).toBeFalsy();
  });

  test('web/scheme are filled from the APPS mirror when the entry lacks them', () => {
    const marketV1 = {
      repo: 'abu-jrin-market',
      name: 'سوق قرية أبو جرين',
      category: 'تسوق',
      hasRelease: true,
      tag: 'v1.5.10',
      publishedAt: '2026-12-03T11:56:00Z',
      damascus: '3 ديسمبر 2026، 2:56 م',
      damascusDate: '3 ديسمبر 2026',
      relative: 'منذ 3 ساعات',
      apkUrl: 'https://example.invalid/market.apk',
      apkName: 'app-release.apk',
      apkSizeBytes: 3525057,
      htmlUrl: 'https://example.invalid/market',
      body: '',
      isNew: true,
    } as LatestReleaseItem;
    const snapshot = buildSnapshot([marketV1], Date.now(), 'cache', true, false);
    expect(snapshot.items[0].webUrl).toBe(
      'https://ali-awwww.github.io/abu-jrin-market/'
    );
    expect(snapshot.items[0].androidScheme).toBeNull();
    expect(snapshot.items[0].deltaUrl).toBeNull();
  });

  test('a live item keeps its own values', () => {
    const snapshot = buildSnapshot([maItem()], Date.now(), 'live', true, false);
    expect(snapshot.items[0].deltaUrl).toContain('qabas-1.3.9');
    expect(snapshot.items[0].deltaSizeBytes).toBe(8719773);
  });
});
