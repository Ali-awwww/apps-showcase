// Cycle 7 — search covers version + changelog, with a result count
// (backlog 261).
import {
  normaliseArabicSearchText,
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

describe('rankAppSearch (cycle 20, 540 — Arabic orthography normalisation)', () => {
  // Backlog 540: «ابو جرين» / «مشخص» / «قريه» ranked −1 against the
  // indexed «أبو جرين» / «مشخّص» / «قرية». The query AND the indexed
  // text are normalised (plain alef, ة→ه, ى→ي, ؤ→و, ئ→ي, tashkeel
  // stripped), so unvowelled / plain-alef forms match.
  const DIAGNOSER: AppDefinition = {
    repo: 'crash-diagnoser',
    name: 'مشخّص الكراش',
    category: 'أدوات',
    iconId: 'crash-diagnoser',
  };

  test('plain-alef query matches a hamza-alef name', () => {
    expect(rankAppSearch(APP, README, RELEASE, 'ابو جرين')).toBe(0);
    expect(rankAppSearch(APP, README, RELEASE, 'أبو جرين')).toBe(0);
    expect(rankAppSearch(APP, README, RELEASE, 'إبو جرين')).toBe(0);
  });

  test('teh-marbuta query matches a ة name, and vice versa', () => {
    expect(rankAppSearch(APP, README, RELEASE, 'قريه')).toBe(0);
    expect(rankAppSearch(APP, README, RELEASE, 'قرية')).toBe(0);
  });

  test('unvowelled query matches a shaddad name', () => {
    expect(rankAppSearch(DIAGNOSER, null, null, 'مشخص')).toBe(0);
    expect(rankAppSearch(DIAGNOSER, null, null, 'مشخّص')).toBe(0);
  });

  test('a vowelled query matches the unvowelled index', () => {
    expect(rankAppSearch(DIAGNOSER, null, null, 'مُشخَّص')).toBe(0);
    expect(rankAppSearch(APP, README, RELEASE, 'سُوق')).toBe(0);
  });

  test('hamza-on-waw / hamza-on-yeh collapse to the bare letter', () => {
    expect(rankAppSearch(DIAGNOSER, null, null, 'مشخص الكراش')).toBe(0);
    // «مؤذن»-style form: ؤ in the query matches و in the index.
    const wawApp: AppDefinition = {
      repo: 'phone-agent',
      name: 'تطبيق واعد',
      category: 'أدوات',
      iconId: 'phone-agent',
    };
    expect(rankAppSearch(wawApp, null, null, 'واعد')).toBe(0);
    expect(rankAppSearch(wawApp, null, null, 'ؤاعد')).toBe(0);
  });

  test('normalisation preserves the rank (name match stays rank 0)', () => {
    expect(rankAppSearch(APP, README, RELEASE, 'ابو جرين')).toBe(0);
    expect(rankAppSearch(DIAGNOSER, null, null, 'مشخص')).toBe(0);
  });

  test('a genuinely absent query still ranks −1 after normalisation', () => {
    expect(rankAppSearch(APP, README, RELEASE, 'كلمة غائبة')).toBe(-1);
    expect(rankAppSearch(DIAGNOSER, null, null, 'غير موجود')).toBe(-1);
  });

  test('normaliseArabicSearchText itself: the full collapse set', () => {
    expect(normaliseArabicSearchText('أإآٱ')).toBe('اااا');
    expect(normaliseArabicSearchText('قرية')).toBe('قريه');
    expect(normaliseArabicSearchText('مشخّص')).toBe('مشخص');
    expect(normaliseArabicSearchText('مُشخَّص')).toBe('مشخص');
    expect(normaliseArabicSearchText('مؤذن')).toBe('موذن');
    expect(normaliseArabicSearchText('قارئ')).toBe('قاري');
    expect(normaliseArabicSearchText('ســوق')).toBe('سوق');
    expect(normaliseArabicSearchText('Phone-Agent')).toBe('phone-agent');
  });
});

describe('normaliseArabicSearchText (cycle 21, N4 — combining hamza/maddah marks)', () => {
  // Cycle-20 reviewer's N4: the strip set omitted U+0653 (combining
  // maddah), U+0654 (combining hamza above) and U+0655 (combining
  // hamza below), so a DECOMPOSED input (bare alef + combining hamza)
  // did not collapse. Phone keyboards produce precomposed forms, so
  // this is polish, not a real-world gap — verified here with
  // decomposed input.
  test('decomposed alef + combining hamza above (U+0654) collapses to plain alef', () => {
    expect(normaliseArabicSearchText('ا\u0654بو جرين')).toBe('ابو جرين');
    expect(rankAppSearch(APP, README, RELEASE, 'ا\u0654بو جرين')).toBe(0);
  });

  test('decomposed alef + combining maddah (U+0653) / hamza below (U+0655) collapse', () => {
    expect(normaliseArabicSearchText('ا\u0653')).toBe('ا');
    expect(normaliseArabicSearchText('ا\u0655')).toBe('ا');
    expect(normaliseArabicSearchText('ا\u0654')).toBe('ا');
  });

  test('precomposed forms still collapse exactly as before (no regression)', () => {
    expect(normaliseArabicSearchText('أإآٱ')).toBe('اااا');
    expect(normaliseArabicSearchText('مشخّص')).toBe('مشخص');
    expect(rankAppSearch(APP, README, RELEASE, 'ابو جرين')).toBe(0);
    expect(rankAppSearch(APP, README, RELEASE, 'كلمة غائبة')).toBe(-1);
  });
});
