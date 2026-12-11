// Launch item 8 — tags/keywords search (SPEC-LAUNCH-ITEM8.md).
// RED: `tags` does not exist on AppDefinition yet and rankAppSearch
// does not match tags.
import { matchesAppSearch, rankAppSearch } from '../src/lib/appSearch';
import type { AppDefinition } from '../src/types/app';

const VIBE: AppDefinition = {
  repo: '-Vibe-coding',
  name: 'فيب كودينغ',
  category: 'تطوير',
  iconId: '-Vibe-coding',
  tags: ['برمجة', 'تحليل الأعطال', 'ذكاء اصطناعي', 'مطورين'],
};

const DIAGNOSER: AppDefinition = {
  repo: 'crash-diagnoser',
  name: 'مشخّص الكراش',
  category: 'أدوات',
  iconId: 'crash-diagnoser',
  tags: ['تشخيص الأعطال', 'كراش', 'سجل الأعطال', 'شيزوكو'],
};

// No `tags` field at all — fixtures like this must keep compiling and
// keep searching exactly as before.
const UNTAGGED: AppDefinition = {
  repo: 'phone-agent',
  name: 'وكيل الهاتف',
  category: 'أدوات',
  iconId: 'phone-agent',
};

describe('tag search (launch item 8)', () => {
  test('«برمجة» finds فيب كودينغ only — the one app whose real job is programming', () => {
    expect(matchesAppSearch(VIBE, null, null, 'برمجة')).toBe(true);
    expect(matchesAppSearch(DIAGNOSER, null, null, 'برمجة')).toBe(false);
    expect(matchesAppSearch(UNTAGGED, null, null, 'برمجة')).toBe(false);
  });

  test('a tag match ranks 1 — below the name (0), above description/category (2)', () => {
    expect(rankAppSearch(VIBE, null, null, 'برمجة')).toBe(1);
    expect(rankAppSearch(VIBE, null, null, 'فيب')).toBe(0);
    expect(rankAppSearch(VIBE, null, null, 'تطوير')).toBe(2);
  });

  test('an absent word still ranks −1 for every app', () => {
    expect(rankAppSearch(VIBE, null, null, 'كلمة غائبة')).toBe(-1);
    expect(rankAppSearch(DIAGNOSER, null, null, 'كلمة غائبة')).toBe(-1);
    expect(rankAppSearch(UNTAGGED, null, null, 'كلمة غائبة')).toBe(-1);
  });

  test('Arabic normalisation applies to tags too (plain alef / teh marbuta / tashkeel)', () => {
    // «شيزوكو» is a tag on the diagnoser (not in its name): a vowelled
    // query still finds it at tag rank 1.
    expect(rankAppSearch(DIAGNOSER, null, null, 'شِيزُوكُو')).toBe(1);
    // «مطورين» tag: plain-alef query matches the hamza-alef form.
    const withHamza: AppDefinition = {
      ...VIBE,
      tags: ['مطوّرين', 'برمجة'],
    };
    expect(rankAppSearch(withHamza, null, null, 'مطورين')).toBe(1);
  });

  test('an app without tags searches exactly as before', () => {
    expect(rankAppSearch(UNTAGGED, null, null, 'وكيل')).toBe(0);
    expect(rankAppSearch(UNTAGGED, null, null, 'أدوات')).toBe(2);
    expect(rankAppSearch(UNTAGGED, null, null, 'برمجة')).toBe(-1);
  });

  test('a tag never outranks a name match for the same query', () => {
    // «كراش» is the diagnoser's NAME and another app's tag: the name
    // match must sort first.
    const taggedOther: AppDefinition = {
      repo: '-AW',
      name: 'تطبيق آخر',
      category: 'أدوات',
      iconId: '-AW',
      tags: ['كراش'],
    };
    expect(rankAppSearch(DIAGNOSER, null, null, 'كراش')).toBe(0);
    expect(rankAppSearch(taggedOther, null, null, 'كراش')).toBe(1);
  });
});
