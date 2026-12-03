// Cycle 6 — assistant context: 255 (no visitor counter), 256 (delta),
// 289 (APK/delta sizes), 290 (web versions / open-from-site + the
// «تحديث» button label). The tables are the only thing the model may
// quote, so the tests assert on their parsed content, not on prose.
import { readFileSync } from 'node:fs';
import {
  buildLatestJsonTable,
  buildSnapshot,
  type LatestReleaseItem,
  type LatestSnapshot,
} from '../functions/api/_lib/latest';
import {
  buildSystemInstruction,
  formatAppsContextJson,
} from '../functions/api/chat';
import { buildAppsContextPayload, parseChatResponse } from '../src/services/chatContext';
import type { ReleasesMap, ReadmesMap } from '../src/types/app';

type CtxItem = Parameters<typeof formatAppsContextJson>[0][number];

const MA_DELTA_URL =
  'https://github.com/Ali-awwww/muslim-assistant/releases/download/v1.3.9%2B324/qabas-1.3.9%2B324-from-1.3.8%2B323.delta';
const MA_APK_URL =
  'https://github.com/Ali-awwww/muslim-assistant/releases/download/v1.3.9%2B324/app-release.apk';
const MARKET_WEB_URL = 'https://ali-awwww.github.io/abu-jrin-market/';
const SIBAQ_WEB_URL = 'https://ali-awwww.github.io/sibaq-al-maalumat/';

function maServerItem(): LatestReleaseItem {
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
    apkUrl: MA_APK_URL,
    apkName: 'app-release.apk',
    apkSizeBytes: 91943909,
    apkDownloadCount: 1234,
    deltaUrl: MA_DELTA_URL,
    deltaName: 'qabas-1.3.9+324-from-1.3.8+323.delta',
    deltaSizeBytes: 8719773,
    webUrl: null,
    androidScheme: null,
    htmlUrl:
      'https://github.com/Ali-awwww/muslim-assistant/releases/tag/v1.3.9%2B324',
    body: 'تحديث',
    isNew: true,
    fetchError: false,
  };
}

function marketServerItem(): LatestReleaseItem {
  return {
    ...maServerItem(),
    repo: 'abu-jrin-market',
    name: 'سوق قرية أبو جرين',
    category: 'تسوق',
    tag: 'v1.5.10',
    damascus: '3 ديسمبر 2026، 2:56 م',
    damascusDate: '3 ديسمبر 2026',
    apkUrl: 'https://example.invalid/market.apk',
    apkSizeBytes: 3525057,
    deltaUrl: null,
    deltaName: null,
    deltaSizeBytes: null,
    webUrl: MARKET_WEB_URL,
    androidScheme: null,
  };
}

function snapshotOf(items: LatestReleaseItem[]): LatestSnapshot {
  return buildSnapshot(items, Date.now(), 'live', true, false);
}

function ctxItem(overrides: Partial<CtxItem>): CtxItem {
  return {
    repo: 'muslim-assistant',
    name: 'مساعد المسلم',
    category: 'إسلامي',
    githubUrl: 'https://github.com/Ali-awwww/muslim-assistant',
    readmeStatus: 'ready',
    readmeExists: true,
    readmeUrl: 'https://github.com/Ali-awwww/muslim-assistant#readme',
    readmeDescription: 'وصف',
    readmeFeatures: ['ميزة'],
    readmeInstallUsage: null,
    status: 'ready',
    tagName: 'v1.3.9+324',
    publishedAt: '2026-12-03T02:54:35Z',
    formattedDate: '3 ديسمبر 2026، 5:54 ص',
    releaseBody: 'تحديث',
    apkUrl: MA_APK_URL,
    apkSizeBytes: 91943909,
    apkDownloadCount: 1234,
    deltaUrl: MA_DELTA_URL,
    deltaName: 'qabas-1.3.9+324-from-1.3.8+323.delta',
    deltaSizeBytes: 8719773,
    webUrl: null,
    androidScheme: null,
    isNew: true,
    ...overrides,
  };
}

describe('255 — the system instruction never mentions a visitor counter', () => {
  test('no counter text in Arabic or English', () => {
    const instruction = buildSystemInstruction(
      [],
      snapshotOf([maServerItem()])
    );
    expect(instruction.includes('عداد')).toBeFalsy();
    expect(instruction.includes('عداد الزوار')).toBeFalsy();
    expect(instruction.includes('visitor counter')).toBeFalsy();
    expect(instruction.includes('VISITS_KV')).toBeFalsy();
  });

  test('the instruction does teach the delta + sizes instead', () => {
    const instruction = buildSystemInstruction(
      [],
      snapshotOf([maServerItem()])
    );
    expect(instruction.includes('التحديث التفاضلي')).toBeTruthy();
    expect(instruction.includes('ليس APK كاملاً')).toBeTruthy();
  });
});

describe('256/289/290 — buildLatestJsonTable (server table)', () => {
  test('MA row carries the delta link, both sizes, and no web/open-app', () => {
    const rows = JSON.parse(
      buildLatestJsonTable(snapshotOf([maServerItem(), marketServerItem()]))
    ) as Array<Record<string, unknown>>;
    const ma = rows.find((r) => r['المستودع'] === 'muslim-assistant');
    expect(ma?.['رابط التحديث التفاضلي']).toBe(MA_DELTA_URL);
    expect(ma?.['حجم التحديث التفاضلي']).toBe('8.3 MB');
    expect(ma?.['حجم APK']).toBe('87.7 MB');
    // Cycle 8, (ح4) 335: the APK download count rides the same table.
    expect(ma?.['تنزيلات APK']).toBe(1234);
    expect(ma?.['نسخة ويب']).toBe('لا توجد');
    expect(ma?.['فتح من الموقع']).toBe('لا');
  });

  test('market row carries its web version and no delta', () => {
    const rows = JSON.parse(
      buildLatestJsonTable(snapshotOf([maServerItem(), marketServerItem()]))
    ) as Array<Record<string, unknown>>;
    const market = rows.find((r) => r['المستودع'] === 'abu-jrin-market');
    expect(market?.['رابط التحديث التفاضلي']).toBe('غير مرفق');
    expect(market?.['حجم التحديث التفاضلي']).toBe('غير مرفق');
    expect(market?.['نسخة ويب']).toBe(MARKET_WEB_URL);
    expect(market?.['فتح من الموقع']).toBe('لا');
    expect(market?.['حجم APK']).toBe('3.4 MB');
  });

  test('Sibaq row carries both a web version and open-from-site', () => {
    const sibaq: LatestReleaseItem = {
      ...marketServerItem(),
      repo: 'sibaq-al-maalumat',
      name: 'سباق المعلومات',
      category: 'إسلامي',
      tag: 'v1.5.15',
      webUrl: SIBAQ_WEB_URL,
      androidScheme: 'sibaqalmaalumat',
    };
    const rows = JSON.parse(
      buildLatestJsonTable(snapshotOf([sibaq]))
    ) as Array<Record<string, unknown>>;
    expect(rows[0]['نسخة ويب']).toBe(SIBAQ_WEB_URL);
    expect(rows[0]['فتح من الموقع']).toBe('نعم (على أندرويد)');
  });
});

describe('256/289/290 — formatAppsContextJson (client table)', () => {
  test('client fallback path carries delta + sizes + web/scheme', () => {
    const empty = buildSnapshot([], Date.now(), 'empty', false, false);
    const rows = JSON.parse(
      formatAppsContextJson(
        [
          ctxItem({}),
          ctxItem({
            repo: 'abu-jrin-market',
            name: 'سوق قرية أبو جرين',
            category: 'تسوق',
            githubUrl: 'https://github.com/Ali-awwww/abu-jrin-market',
            tagName: 'v1.5.10',
            apkUrl: 'https://example.invalid/market.apk',
            apkSizeBytes: 3525057,
            deltaUrl: null,
            deltaName: null,
            deltaSizeBytes: null,
            webUrl: MARKET_WEB_URL,
            androidScheme: null,
          }),
        ],
        empty
      )
    ) as Array<Record<string, unknown>>;
    const ma = rows.find((r) => r['المستودع'] === 'muslim-assistant');
    expect(ma?.['رابط التحديث التفاضلي']).toBe(MA_DELTA_URL);
    expect(ma?.['حجم التحديث التفاضلي']).toBe('8.3 MB');
    expect(ma?.['حجم APK']).toBe('87.7 MB');
    // Cycle 8, (ح4) 335: the client fallback path carries the count too
    // (ctxItem's apkDownloadCount is 1234).
    expect(ma?.['تنزيلات APK']).toBe(1234);
    expect(ma?.['نسخة ويب']).toBe('لا توجد');
    expect(ma?.['فتح من الموقع']).toBe('لا');
    const market = rows.find((r) => r['المستودع'] === 'abu-jrin-market');
    expect(market?.['نسخة ويب']).toBe(MARKET_WEB_URL);
    expect(market?.['رابط التحديث التفاضلي']).toBe('غير مرفق');
  });

  test('server facts override forged client values', () => {
    const rows = JSON.parse(
      formatAppsContextJson(
        [
          ctxItem({
            // Forged client values: a wrong delta URL and a wrong size.
            deltaUrl: 'https://example.invalid/forged.delta',
            deltaSizeBytes: 1,
            apkSizeBytes: 1,
          }),
        ],
        snapshotOf([maServerItem()])
      )
    ) as Array<Record<string, unknown>>;
    expect(rows[0]['رابط التحديث التفاضلي']).toBe(MA_DELTA_URL);
    expect(rows[0]['حجم التحديث التفاضلي']).toBe('8.3 MB');
    expect(rows[0]['حجم APK']).toBe('87.7 MB');
  });
});

describe('256/289/290 — buildAppsContextPayload (client payload)', () => {
  test('MA payload carries delta + sizes, market its web URL, phone-agent its scheme', () => {
    const releases: ReleasesMap = {
      'muslim-assistant': {
        status: 'ready',
        release: {
          tagName: 'v1.3.9+324',
          publishedAt: '2026-12-03T02:54:35Z',
          formattedDate: '3 ديسمبر 2026، 5:54 ص',
          body: 'تحديث',
          htmlUrl: 'https://example.invalid/ma',
          apkUrl: MA_APK_URL,
          apkName: 'app-release.apk',
          apkSizeBytes: 91943909,
          apkDownloadCount: 1234,
          deltaUrl: MA_DELTA_URL,
          deltaName: 'qabas-1.3.9+324-from-1.3.8+323.delta',
          deltaSizeBytes: 8719773,
          isNew: true,
        },
        errorReason: null,
        errorMessage: null,
      },
    };
    const readmes: ReadmesMap = {};
    const payload = buildAppsContextPayload(releases, readmes);
    const ma = payload.find((p) => p.repo === 'muslim-assistant');
    expect(ma?.deltaUrl).toBe(MA_DELTA_URL);
    expect(ma?.deltaSizeBytes).toBe(8719773);
    expect(ma?.apkSizeBytes).toBe(91943909);
    expect(ma?.webUrl).toBeNull();
    expect(ma?.androidScheme).toBeNull();
    const market = payload.find((p) => p.repo === 'abu-jrin-market');
    expect(market?.webUrl).toBe(MARKET_WEB_URL);
    expect(market?.androidScheme).toBeNull();
    const agent = payload.find((p) => p.repo === 'phone-agent');
    expect(agent?.androidScheme).toBe('phoneagent');
    expect(agent?.webUrl).toBeNull();
  });
});

describe('401 — parseChatResponse (daily quota plumbing)', () => {
  test('a normal reply parses with rateLimited false and remaining null', () => {
    expect(
      parseChatResponse({ reply: 'أهلاً بك!', model: 'gemini' })
    ).toEqual({
      reply: 'أهلاً بك!',
      error: null,
      rateLimited: false,
      remaining: null,
    });
  });

  test('the rate-limit reply parses with rateLimited true and remaining 0', () => {
    // Exact server shape (functions/api/chat.ts): 200 + reply +
    // rateLimited + remaining. Before cycle 9 the client never read
    // `rateLimited` at all (grep in src/ = 0), so the visitor kept
    // typing into a dead chat.
    expect(
      parseChatResponse({
        reply: 'وصلتَ إلى حد الأسئلة اليومي (20 سؤالاً)…',
        rateLimited: true,
        remaining: 0,
      })
    ).toEqual({
      reply: 'وصلتَ إلى حد الأسئلة اليومي (20 سؤالاً)…',
      error: null,
      rateLimited: true,
      remaining: 0,
    });
  });

  test('a malformed body never fakes a rate-limit', () => {
    expect(parseChatResponse(null)).toEqual({
      reply: null,
      error: null,
      rateLimited: false,
      remaining: null,
    });
    expect(parseChatResponse({})).toEqual({
      reply: null,
      error: null,
      rateLimited: false,
      remaining: null,
    });
    expect(parseChatResponse({ rateLimited: 'yes', remaining: 'none' })).toEqual({
      reply: null,
      error: null,
      rateLimited: false,
      remaining: null,
    });
    expect(
      parseChatResponse({ error: 'المساعد مشغول مؤقتاً' })
    ).toEqual({
      reply: null,
      error: 'المساعد مشغول مؤقتاً',
      rateLimited: false,
      remaining: null,
    });
  });

  test('the chatbot locks the input on rateLimited (source pin)', () => {
    const source = readFileSync(
      new URL('../src/components/GeminiChatbot.tsx', import.meta.url),
      'utf8'
    );
    expect(source.includes('parseChatResponse(')).toBe(true);
    expect(source.includes('if (data.rateLimited)')).toBe(true);
    expect(source.includes('setRateLimited(true)')).toBe(true);
    expect(source.includes('disabled={isSending || rateLimited}')).toBe(true);
    expect(
      source.includes("'بلغت حد 20 سؤالاً اليوم — عُد غداً'")
    ).toBe(true);
  });
});
