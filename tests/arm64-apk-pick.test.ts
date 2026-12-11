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

// Phone-agent v1.0.36 live shape (2026-12-09): no arm64 asset at all,
// armeabi-v7a listed FIRST by upload order, app-release.apk is the
// right file for an arm64 phone (49,232,979 bytes) and armeabi-v7a
// (43,129,547 bytes) is the wrong pick the old rule made.
const PA_ARMEABI_V7A = {
  name: 'app-release-armeabi-v7a.apk',
  browser_download_url:
    'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/app-release-armeabi-v7a.apk',
  size: 43129547,
  download_count: 5,
};

const PA_APP_RELEASE = {
  name: 'app-release.apk',
  browser_download_url:
    'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/app-release.apk',
  size: 49232979,
  download_count: 12,
};

const PA_UNIVERSAL = {
  name: 'app-release-universal.apk',
  browser_download_url:
    'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/app-release-universal.apk',
  size: 61000000,
  download_count: 2,
};

const PA_META = { repo: 'phone-agent', name: 'وكيل الهاتف', category: 'أدوات' };

function phoneAgentReleaseWith(assets: unknown[]) {
  return {
    tag_name: 'v1.0.36',
    published_at: '2026-12-09T08:00:00Z',
    body: '## ما الجديد',
    html_url: 'https://github.com/Ali-awwww/phone-agent/releases/tag/v1.0.36',
    assets: assets as never,
  };
}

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
        'https://github.com/Ali-awwww/-Vibe-coding/releases/download/v1.0.0/app-release.apk',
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
      // LAUNCH-ITEM6: official GitHub release URL (al-rafeeq v1.0.0).
      browser_download_url:
        'https://github.com/Ali-awwww/al-rafeeq/releases/download/v1.0.0/App-ARM64-V8A-release.APK',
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
      // LAUNCH-ITEM6: official GitHub release URL (al-rafeeq v1.0.0).
      browser_download_url:
        'https://github.com/Ali-awwww/al-rafeeq/releases/download/v1.0.0/app-release.apk',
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

// APK preference order — tier 2: exact `app-release.apk` (this cycle):
// (1) arm64-v8a .apk, (2) exactly `app-release.apk`, (3) first .apk.
// The live bug: phone-agent v1.0.36 has no arm64 asset, so the old
// two-tier rule fell through to "first .apk" and picked
// app-release-armeabi-v7a.apk by upload order, while the release
// notes say app-release.apk is the right file for an arm64 phone.
// Written RED-first: the tier-2 find does not exist yet, so the
// "no arm64" cases below fail against the current code.
describe('app-release.apk tier — server parseReleaseRaw (this cycle)', () => {
  test('no arm64, armeabi-v7a listed FIRST + app-release.apk present → picks app-release.apk (live phone-agent v1.0.36 shape)', () => {
    const item = parseReleaseRaw(
      phoneAgentReleaseWith([PA_ARMEABI_V7A, PA_APP_RELEASE, PA_UNIVERSAL]),
      PA_META
    );
    expect(item).not.toBeNull();
    expect(item!.apkName).toBe('app-release.apk');
    expect(item!.apkUrl).toBe(PA_APP_RELEASE.browser_download_url);
    expect(item!.apkSizeBytes).toBe(49232979);
  });

  test('arm64 asset still beats app-release.apk when both present', () => {
    const item = parseReleaseRaw(
      releaseWith([PA_APP_RELEASE, ARM64]),
      META
    );
    expect(item).not.toBeNull();
    expect(item!.apkName).toBe('app-arm64-v8a-release.apk');
    expect(item!.apkSizeBytes).toBe(5494923);
  });

  test('single-APK release unchanged: app-release.apk alone still picked', () => {
    const item = parseReleaseRaw(
      phoneAgentReleaseWith([PA_APP_RELEASE]),
      PA_META
    );
    expect(item).not.toBeNull();
    expect(item!.apkName).toBe('app-release.apk');
    expect(item!.apkSizeBytes).toBe(49232979);
  });

  test('app-release.apk without a download URL is skipped and the next .apk is picked', () => {
    const noUrl = { name: 'app-release.apk', size: 49232979 };
    const item = parseReleaseRaw(
      phoneAgentReleaseWith([noUrl, PA_ARMEABI_V7A, PA_UNIVERSAL]),
      PA_META
    );
    expect(item).not.toBeNull();
    expect(item!.apkName).toBe('app-release-armeabi-v7a.apk');
  });

  test('exact match is case-insensitive (App-Release.APK)', () => {
    const upper = {
      name: 'App-Release.APK',
      // LAUNCH-ITEM6: official GitHub release URL (phone-agent v1.0.36).
      browser_download_url:
        'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/App-Release.APK',
      size: 49232979,
    };
    const item = parseReleaseRaw(
      phoneAgentReleaseWith([PA_ARMEABI_V7A, upper, PA_UNIVERSAL]),
      PA_META
    );
    expect(item).not.toBeNull();
    expect(item!.apkName).toBe('App-Release.APK');
  });

  test('app-release-universal.apk is NOT the exact match — first .apk wins when no exact app-release.apk exists', () => {
    const item = parseReleaseRaw(
      phoneAgentReleaseWith([PA_ARMEABI_V7A, PA_UNIVERSAL]),
      PA_META
    );
    expect(item).not.toBeNull();
    expect(item!.apkName).toBe('app-release-armeabi-v7a.apk');
  });
});

describe('app-release.apk tier — client parseReleasePayload (this cycle)', () => {
  test('no arm64, armeabi-v7a listed FIRST + app-release.apk present → picks app-release.apk (live phone-agent v1.0.36 shape)', () => {
    const release = parseReleasePayload(
      phoneAgentReleaseWith([PA_ARMEABI_V7A, PA_APP_RELEASE, PA_UNIVERSAL]) as never
    );
    expect(release.apkName).toBe('app-release.apk');
    expect(release.apkUrl).toBe(PA_APP_RELEASE.browser_download_url);
    expect(release.apkSizeBytes).toBe(49232979);
  });

  test('arm64 asset still beats app-release.apk when both present', () => {
    const release = parseReleasePayload(
      releaseWith([PA_APP_RELEASE, ARM64]) as never
    );
    expect(release.apkName).toBe('app-arm64-v8a-release.apk');
    expect(release.apkSizeBytes).toBe(5494923);
  });

  test('single-APK release unchanged: app-release.apk alone still picked', () => {
    const release = parseReleasePayload(
      phoneAgentReleaseWith([PA_APP_RELEASE]) as never
    );
    expect(release.apkName).toBe('app-release.apk');
    expect(release.apkSizeBytes).toBe(49232979);
  });

  test('app-release.apk without a download URL is skipped and the next .apk is picked', () => {
    const noUrl = { name: 'app-release.apk', size: 49232979 };
    const release = parseReleasePayload(
      phoneAgentReleaseWith([noUrl, PA_ARMEABI_V7A, PA_UNIVERSAL]) as never
    );
    expect(release.apkName).toBe('app-release-armeabi-v7a.apk');
  });

  test('exact match is case-insensitive (App-Release.APK)', () => {
    const upper = {
      name: 'App-Release.APK',
      // LAUNCH-ITEM6: official GitHub release URL (phone-agent v1.0.36).
      browser_download_url:
        'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/App-Release.APK',
      size: 49232979,
    };
    const release = parseReleasePayload(
      phoneAgentReleaseWith([PA_ARMEABI_V7A, upper, PA_UNIVERSAL]) as never
    );
    expect(release.apkName).toBe('App-Release.APK');
  });

  test('app-release-universal.apk is NOT the exact match — first .apk wins when no exact app-release.apk exists', () => {
    const release = parseReleasePayload(
      phoneAgentReleaseWith([PA_ARMEABI_V7A, PA_UNIVERSAL]) as never
    );
    expect(release.apkName).toBe('app-release-armeabi-v7a.apk');
  });
});
