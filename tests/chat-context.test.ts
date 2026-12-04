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
  onRequestGet as chatQuotaOnRequestGet,
} from '../functions/api/chat';
import { buildAppsContextPayload, parseChatResponse } from '../src/services/chatContext';
import { formatArabicDate } from '../src/services/github';
import type { ReleasesMap, ReadmesMap } from '../src/types/app';

type CtxItem = Parameters<typeof formatAppsContextJson>[0][number];

const MA_DELTA_URL =
  'https://github.com/Ali-awwww/muslim-assistant/releases/download/v1.3.9%2B324/qabas-1.3.9%2B324-from-1.3.8%2B323.delta';
const MA_APK_URL =
  'https://github.com/Ali-awwww/muslim-assistant/releases/download/v1.3.9%2B324/app-release.apk';
// Cycle 17, 495: the CD_* constants below are HONEST synthetic values
// for the crash-diagnoser payload test only — `example.invalid` URLs,
// never another app's real release. (Cycle 16 renamed MA_* to CD_*
// on the false premise that the fixture data was crash-diagnoser's;
// the data is muslim-assistant's, so the names reverted. Renaming
// the MA fixtures to crash-diagnoser instead would be dishonest the
// other way: crash-diagnoser has never shipped a delta — its latest
// release is v1.0.9, APK only — so a CD delta URL would invent a
// release that does not exist.)
const CD_DELTA_URL =
  'https://example.invalid/crash-diagnoser/v1.0.9-from-v1.0.8.delta';
const CD_APK_URL = 'https://example.invalid/crash-diagnoser.apk';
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
  test('crash-diagnoser payload carries delta + sizes, market its web URL, phone-agent its scheme', () => {
    const releases: ReleasesMap = {
      'crash-diagnoser': {
        status: 'ready',
        release: {
          // Synthetic crash-diagnoser entry: tag v1.0.9 is the app's
          // real latest tag (APK only — no delta has ever shipped),
          // so the delta URL/name below are example.invalid dummies
          // exercising the pass-through, not real release data. The
          // byte counts are arbitrary pass-through magnitudes, not
          // measured sizes. A muslim-assistant entry would vanish
          // from the payload — buildAppsContextPayload iterates
          // APPS_CATALOG, and MA is retired (cycle 15, 482).
          tagName: 'v1.0.9',
          publishedAt: '2026-12-03T22:24:37Z',
          formattedDate: '4 ديسمبر 2026، 1:24 ص',
          body: 'تحديث',
          htmlUrl: 'https://example.invalid/cd',
          apkUrl: CD_APK_URL,
          apkName: 'app-release.apk',
          apkSizeBytes: 91943909,
          apkDownloadCount: 1234,
          deltaUrl: CD_DELTA_URL,
          deltaName: 'crash-diagnoser-1.0.9-from-1.0.8.delta',
          deltaSizeBytes: 8719773,
          isNew: true,
        },
        errorReason: null,
        errorMessage: null,
      },
    };
    const readmes: ReadmesMap = {};
    const payload = buildAppsContextPayload(releases, readmes);
    const cd = payload.find((p) => p.repo === 'crash-diagnoser');
    expect(cd?.deltaUrl).toBe(CD_DELTA_URL);
    expect(cd?.deltaSizeBytes).toBe(8719773);
    expect(cd?.apkSizeBytes).toBe(91943909);
    expect(cd?.webUrl).toBeNull();
    expect(cd?.androidScheme).toBeNull();
    const market = payload.find((p) => p.repo === 'abu-jrin-market');
    expect(market?.webUrl).toBe(MARKET_WEB_URL);
    expect(market?.androidScheme).toBeNull();
    const agent = payload.find((p) => p.repo === 'phone-agent');
    expect(agent?.androidScheme).toBe('phoneagent');
    expect(agent?.webUrl).toBeNull();
  });

  test('533 (cycle 18): the CD fixture formattedDate matches the real formatter for its publishedAt', () => {
    // The fixture at :264 paired publishedAt '2026-12-03T22:24:37Z'
    // with '3 ديسمبر 2026، 1:24 م' — wrong on BOTH the date (3 Dec
    // vs 4 Dec, Asia/Damascus) and the meridiem (م = PM vs ص = AM).
    // The real formatter gives '4 ديسمبر 2026، 1:24 ص', and the
    // standing fixture rel14-crash-diagnoser.json records the same
    // release's damascus as exactly that. Pin the formatter output
    // AND the fixture literal, so the value cannot drift again
    // unnoticed (the enclosing test never asserts formattedDate).
    expect(formatArabicDate('2026-12-03T22:24:37Z')).toBe(
      '4 ديسمبر 2026، 1:24 ص'
    );
    const self = readFileSync(
      new URL('./chat-context.test.ts', import.meta.url),
      'utf8'
    );
    // Pin the FIXTURE pairing itself (not just the formatter): the
    // formattedDate on the line after this publishedAt must be the
    // corrected value. A bare includes() check would be vacuous —
    // this test's own assertion literal contains the same string.
    expect(
      /publishedAt: '2026-12-03T22:24:37Z',\s*\n\s*formattedDate: '4 ديسمبر 2026، 1:24 ص'/.test(
        self
      )
    ).toBe(true);
    // The old needle is built dynamically (never written literally):
    // this test's own source would otherwise contain it.
    const oldNeedle = ['formattedDate', '3 ديسمبر 2026، 1:24 م'].join(
      ": '"
    );
    expect(self.includes(`${oldNeedle}'`)).toBe(false);
  });
});

describe('495 — every fixture URL is named for the app whose data it carries (cycle 17)', () => {
  test('MA_* constants hold muslim-assistant URLs; CD_* constants hold only example.invalid URLs', () => {
    // The cycle-16 CD_* rename was misleading (REVIEW-16 F2): the
    // constants held MA release URLs inside MA fixtures in 7 of 10
    // use-sites. The revert (MA_*) plus honest synthetic CD_* values
    // is pinned here so the names cannot drift from the data again.
    expect(MA_DELTA_URL).toContain('muslim-assistant');
    expect(MA_APK_URL).toContain('muslim-assistant');
    expect(CD_DELTA_URL).toContain('example.invalid');
    expect(CD_APK_URL).toContain('example.invalid');
    expect(CD_DELTA_URL).toContain('crash-diagnoser');
    expect(CD_APK_URL).toContain('crash-diagnoser');
    for (const url of [CD_DELTA_URL, CD_APK_URL]) {
      expect(url).not.toContain('muslim-assistant');
      expect(url).not.toContain('github.com');
    }
  });

  test('the CD_* constants are used only by the crash-diagnoser payload test', () => {
    const source = readFileSync(
      new URL('./chat-context.test.ts', import.meta.url),
      'utf8'
    );
    // Count only the code BEFORE this 495 describe (this test's own
    // references would otherwise inflate the count).
    const before = source.slice(0, source.indexOf("describe('495"));
    const uses = before
      .split('\n')
      .filter((l) => l.includes('CD_DELTA_URL') || l.includes('CD_APK_URL'));
    // 2 definitions + 3 payload-test use-sites (apkUrl, deltaUrl,
    // the deltaUrl assertion). Every other URL in this file is an
    // MA_* (MA fixtures), MARKET_WEB_URL, or SIBAQ_WEB_URL.
    expect(uses.length).toBe(5);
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

describe('451 — the remaining allowance is shown (cycle 10, backlog 451)', () => {
  test('a successful reply parses with its remaining count (not null)', () => {
    // Cycle 10 server shape: { reply, model, remaining } — the count
    // AFTER this question consumed one (used 0 → 19 left).
    expect(
      parseChatResponse({ reply: 'أهلاً بك!', model: 'gemini', remaining: 19 })
    ).toEqual({
      reply: 'أهلاً بك!',
      error: null,
      rateLimited: false,
      remaining: 19,
    });
  });

  test('the chatbot reads the quota on open and refreshes it after each reply (source pin)', () => {
    const source = readFileSync(
      new URL('../src/components/GeminiChatbot.tsx', import.meta.url),
      'utf8'
    );
    // On open: GET /api/chat (consumes nothing) fills `remaining`.
    expect(source.includes("fetch('/api/chat'")).toBe(true);
    expect(source.includes("method: 'GET'")).toBe(true);
    // After each reply: the POST response's `remaining` refreshes it.
    expect(source.includes('if (data.remaining !== null)')).toBe(true);
    expect(source.includes('setRemaining(data.remaining)')).toBe(true);
    // Rendered: «متبقٍّ X من 20 سؤالاً اليوم», hidden while unknown.
    expect(source.includes('متبقٍّ {remaining} من')).toBe(true);
    expect(source.includes('DAILY_QUESTION_LIMIT')).toBe(true);
    expect(source.includes('remaining !== null')).toBe(true);
    // At 0 the same state also locks the input (existing behaviour).
    expect(source.includes('if (parsed.remaining <= 0)')).toBe(true);
  });

  test('the success reply carries remaining = 20 − used − 1 (source pin)', () => {
    const source = readFileSync(
      new URL('../functions/api/chat.ts', import.meta.url),
      'utf8'
    );
    expect(
      source.includes('DAILY_QUESTIONS_PER_VISITOR - quota.used - 1')
    ).toBe(true);
  });

  test('GET /api/chat reports the remaining allowance without consuming it', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const store = new Map<string, string>();
    const kv = {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string) => {
        store.set(key, value);
      },
    };
    const contextFor = (ip: string) => ({
      request: new Request('https://example.invalid/api/chat', {
        headers: { 'cf-connecting-ip': ip },
      }),
      env: { VISITS_KV: kv },
    });

    // Fresh visitor: 20 left, not limited — and the read consumed nothing.
    const fresh = await chatQuotaOnRequestGet(contextFor('1.2.3.4'));
    expect(fresh.status).toBe(200);
    expect(await fresh.json()).toEqual({
      remaining: 20,
      dailyLimit: 20,
      rateLimited: false,
    });
    expect(store.size).toBe(0);

    // 19 used: 1 left.
    store.set(`rate:1.2.3.4:${today}`, '19');
    const oneLeft = await chatQuotaOnRequestGet(contextFor('1.2.3.4'));
    expect(await oneLeft.json()).toEqual({
      remaining: 1,
      dailyLimit: 20,
      rateLimited: false,
    });

    // 20 used: 0 left + limited (the client locks on this).
    store.set(`rate:1.2.3.4:${today}`, '20');
    const exhausted = await chatQuotaOnRequestGet(contextFor('1.2.3.4'));
    expect(await exhausted.json()).toEqual({
      remaining: 0,
      dailyLimit: 20,
      rateLimited: true,
    });

    // KV unavailable: fail-closed (503), never a guessed number.
    const down = await chatQuotaOnRequestGet({
      request: new Request('https://example.invalid/api/chat', {
        headers: { 'cf-connecting-ip': '1.2.3.4' },
      }),
      env: {},
    });
    expect(down.status).toBe(503);
  });
});
