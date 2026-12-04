// Cycle 7 — search covers version + changelog, with a result count
// (backlog 261).
import {
  formatSearchResultCount,
  matchesAppSearch,
  rankAppSearch,
} from '../src/lib/appSearch';
import type { AppDefinition, ParsedReadme, ParsedRelease } from '../src/types/app';

const APP: AppDefinition = {
  repo: 'abu-jrin-market',
  name: 'سوق قرية أبو جرين',
  category: 'تسوق',
  iconId: 'abu-jrin-market',
};

const README: ParsedReadme = {
  exists: true,
  rawMarkdown: 'raw body with the word الأذان inside — never matched',
  description: 'سوق القرية للبيع والشراء',
  shortDescription: 'سوق القرية',
  features: ['تصفح المنتجات', 'تواصل مع البائع'],
  installUsageMarkdown: null,
  htmlUrl: 'https://example.invalid/readme',
};

const RELEASE: ParsedRelease = {
  tagName: 'v1.5.10',
  publishedAt: '2026-12-03T11:56:00Z',
  formattedDate: '3 ديسمبر 2026',
  body: '- إصلاح عطل في الخريطة\n- تحسين سرعة التحميل',
  htmlUrl: 'https://example.invalid/r',
  apkUrl: 'https://example.invalid/market.apk',
  apkName: 'app-release.apk',
  apkSizeBytes: 3525057,
  apkDownloadCount: 1234,
  deltaUrl: null,
  deltaName: null,
  deltaSizeBytes: null,
  isNew: true,
};

describe('matchesAppSearch', () => {
  test('matches the release tag', () => {
    expect(matchesAppSearch(APP, README, RELEASE, '1.5.10')).toBe(true);
    expect(matchesAppSearch(APP, README, RELEASE, 'v1.5')).toBe(true);
    expect(matchesAppSearch(APP, README, RELEASE, '1.5.11')).toBe(false);
  });

  test('matches a word from the changelog body', () => {
    expect(matchesAppSearch(APP, README, RELEASE, 'الخريطة')).toBe(true);
    expect(matchesAppSearch(APP, README, RELEASE, 'سرعة التحميل')).toBe(true);
    expect(matchesAppSearch(APP, README, RELEASE, 'كلمة غائبة')).toBe(false);
  });

  test('still matches name / repo / category / README as before', () => {
    expect(matchesAppSearch(APP, README, RELEASE, 'سوق')).toBe(true);
    expect(matchesAppSearch(APP, README, RELEASE, 'abu-jrin')).toBe(true);
    expect(matchesAppSearch(APP, README, RELEASE, 'تسوق')).toBe(true);
    expect(matchesAppSearch(APP, README, RELEASE, 'البائع')).toBe(true);
  });

  test('never matches the raw README body', () => {
    expect(matchesAppSearch(APP, README, RELEASE, 'الأذان')).toBe(false);
  });

  test('empty query matches everything; missing release still matches name', () => {
    expect(matchesAppSearch(APP, README, RELEASE, '  ')).toBe(true);
    expect(matchesAppSearch(APP, README, null, 'سوق')).toBe(true);
    expect(matchesAppSearch(APP, README, null, '1.5.10')).toBe(false);
  });
});

describe('rankAppSearch (cycle 9, (ح5) 406 — relevance first)', () => {
  test('name matches rank 0, tag/body rank 1, description/category rank 2, no match −1', () => {
    expect(rankAppSearch(APP, README, RELEASE, 'سوق')).toBe(0);
    expect(rankAppSearch(APP, README, RELEASE, 'abu-jrin')).toBe(0);
    expect(rankAppSearch(APP, README, RELEASE, '1.5.10')).toBe(1);
    expect(rankAppSearch(APP, README, RELEASE, 'الخريطة')).toBe(1);
    expect(rankAppSearch(APP, README, RELEASE, 'البائع')).toBe(2);
    expect(rankAppSearch(APP, README, RELEASE, 'تسوق')).toBe(2);
    expect(rankAppSearch(APP, README, RELEASE, 'كلمة غائبة')).toBe(-1);
    expect(rankAppSearch(APP, README, RELEASE, '  ')).toBe(0);
  });

  test('a name match outranks a body match for the same query', () => {
    // «وكيل» in the name of the phone agent vs «وكيل» in another
    // app's body: the name match must sort first even if the body
    // match is newer. (Cycle 15, 482: the fixture was Sibaq — the
    // retired app — swapped to a remaining one; the ranking rule
    // under test is unchanged.)
    const agent: AppDefinition = {
      repo: 'phone-agent',
      name: 'وكيل الهاتف',
      category: 'أدوات',
      iconId: 'phone-agent',
    };
    const other: AppDefinition = {
      repo: '-AW',
      name: 'تطبيق آخر',
      category: 'أدوات',
      iconId: '-AW',
    };
    const otherRelease: ParsedRelease = {
      ...RELEASE,
      tagName: 'v1.0.0',
      body: '- أضفنا وضع وكيل جديد',
    };
    expect(rankAppSearch(agent, null, null, 'وكيل')).toBe(0);
    expect(rankAppSearch(other, null, otherRelease, 'وكيل')).toBe(1);
  });
});

describe('formatSearchResultCount', () => {
  test('Arabic plurals: 0 / 1 / 2 / 3 / 11', () => {
    expect(formatSearchResultCount(0)).toBe('لا توجد نتائج مطابقة');
    expect(formatSearchResultCount(1)).toBe('نتيجة واحدة');
    expect(formatSearchResultCount(2)).toBe('نتيجتان');
    expect(formatSearchResultCount(3)).toBe('3 نتائج');
    expect(formatSearchResultCount(9)).toBe('9 نتائج');
    expect(formatSearchResultCount(11)).toBe('11 نتيجة');
  });
});
