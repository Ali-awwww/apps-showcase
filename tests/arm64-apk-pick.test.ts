// Cycle 41 — arm64-v8a preference rule (RESEARCH-41 §6a): when a release
// attaches two APKs (al-rafeeq v1.0.0 ships arm64-v8a + armeabi-v7a),
// the primary MUST be the arm64 one — GitHub's asset order is upload
// order, not a contract, so "first .apk" could pick armeabi after a
// re-upload. The rule applies at BOTH parse sites (server
// parseReleaseRaw + client parseReleasePayload) so the two can never
// disagree; the fallback is today's behaviour (first .apk).
// Written RED-first: parseReleaseRaw / parseReleasePayload are not
// exported yet, so these imports fail until the implementation lands.
import { parseReleaseRaw } from '../functions/api/_lib/latest';
import { parseReleasePayload } from '../src/services/github';

const META = { repo: 'al-rafeeq', name: 'الرفيق', category: 'أدوات' };

const ARM64 = {
  name: 'app-arm64-v8a-release.apk',
  browser_download_url:
    'https://github.com/Ali-awwww/al-rafeeq/releases/download/v1.0.0/app-arm64-v8a-release.apk',
  size: 5494923,
  download_count: 3,
};

const ARMEABI = {
  name: 'app-armeabi-v7a-release.apk',
  browser_download_url:
    'https://github.com/Ali-awwww/al-rafeeq/releases/download/v1.0.0/app-armeabi-v7a-release.apk',
  size: 5492236,
  download_count: 1,
};

function releaseWith(assets: unknown[]) {
  return {
    tag_name: 'v1.0.0',
    published_at: '2026-12-05T18:43:42Z',
    body: '## ما الجديد',
    html_url: 'https://github.com/Ali-awwww/al-rafeeq/releases/tag/v1.0.0',
    assets: assets as never,
  };
}

describe('arm64-v8a preference — server parseReleaseRaw (cycle 41)', () => {
  test('armeabi listed FIRST still picks arm64 (the live order is not a contract)', () => {
    const item = parseReleaseRaw(releaseWith([ARMEABI, ARM64]), META);
    expect(item).not.toBeNull();
    expect(item!.apkName).toBe('app-arm64-v8a-release.apk');
    expect(item!.apkUrl).toBe(ARM64.browser_download_url);
    expect(item!.apkSizeBytes).toBe(5494923);
  });

  test('arm64 listed first still picks arm64 (today’s live order)', () => {
    const item = parseReleaseRaw(releaseWith([ARM64, ARMEABI]), META);
    expect(item).not.toBeNull();
    expect(item!.apkName).toBe('app-arm64-v8a-release.apk');
    expect(item!.apkSizeBytes).toBe(5494923);
  });

  test('single-APK release is unchanged: first .apk (Vibe shape)', () => {
    const single = {
      name: 'app-release.apk',
      browser_download_url:
        'https://github.com/Ali-awwww/-Vibe-coding/releases/download/v1.0.13/app-release.apk',
      size: 24983406,
    };
    const item = parseReleaseRaw(
      releaseWith([single]),
      { repo: '-Vibe-coding', name: 'فيب كودينغ', category: 'تطوير' }
    );
    expect(item).not.toBeNull();
    expect(item!.apkName).toBe('app-release.apk');
    expect(item!.apkSizeBytes).toBe(24983406);
  });

  test('no APK at all → nulls (unchanged)', () => {
    const item = parseReleaseRaw(releaseWith([]), META);
    expect(item).not.toBeNull();
    expect(item!.apkUrl).toBeNull();
    expect(item!.apkName).toBeNull();
    expect(item!.apkSizeBytes).toBeNull();
  });

  test('the match is case-insensitive on name and suffix', () => {
    const upper = {
      name: 'App-ARM64-V8A-release.APK',
      browser_download_url: 'https://example.invalid/arm64.apk',
      size: 100,
    };
    const item = parseReleaseRaw(releaseWith([ARMEABI, upper]), META);
    expect(item).not.toBeNull();
    expect(item!.apkName).toBe('App-ARM64-V8A-release.APK');
  });

  test('an .apk without a download URL is skipped, not picked', () => {
    const noUrl = { name: 'app-arm64-v8a-release.apk', size: 100 };
    const item = parseReleaseRaw(releaseWith([noUrl, ARMEABI]), META);
    expect(item).not.toBeNull();
    expect(item!.apkName).toBe('app-armeabi-v7a-release.apk');
  });
});

describe('arm64-v8a preference — client parseReleasePayload (cycle 41)', () => {
  test('armeabi listed FIRST still picks arm64', () => {
    const release = parseReleasePayload(releaseWith([ARMEABI, ARM64]) as never);
    expect(release.apkName).toBe('app-arm64-v8a-release.apk');
    expect(release.apkUrl).toBe(ARM64.browser_download_url);
    expect(release.apkSizeBytes).toBe(5494923);
  });

  test('single-APK release is unchanged: first .apk', () => {
    const single = {
      name: 'app-release.apk',
      browser_download_url: 'https://example.invalid/app-release.apk',
      size: 24983406,
    };
    const release = parseReleasePayload(releaseWith([single]) as never);
    expect(release.apkName).toBe('app-release.apk');
    expect(release.apkSizeBytes).toBe(24983406);
  });

  test('no APK at all → nulls (unchanged)', () => {
    const release = parseReleasePayload(releaseWith([]) as never);
    expect(release.apkUrl).toBeNull();
    expect(release.apkName).toBeNull();
    expect(release.apkSizeBytes).toBeNull();
  });
});
