// Cycle 8, (ح4) 333 (backlog 320): the home grid sorts newest-first
// only, hard-coded. The sort is user-chosen now (newest / name / size)
// via src/lib/appSort.ts — these tests cover the pure sort; the select
// wiring itself is source-pinned in tests/home-page.test.ts.
import {
  sortHomeApps,
  type SortableApp,
} from '../src/lib/appSort';
import type { AppDefinition } from '../src/types/app';

function fakeApp(repo: string, name: string): AppDefinition {
  return { repo, name, category: 'أدوات', iconId: 'phone-agent' };
}

function entry(
  repo: string,
  name: string,
  publishedMs: number | null,
  apkSizeBytes: number | null
): SortableApp {
  return { app: fakeApp(repo, name), publishedMs, apkSizeBytes };
}

describe('sortHomeApps', () => {
  test('newest: dates descending, dateless apps last in input order', () => {
    const apps = [
      entry('a', 'أ', 1000, 10),
      entry('b', 'ب', null, 20),
      entry('c', 'ج', 3000, 30),
      entry('d', 'د', null, 40),
      entry('e', 'هـ', 2000, 50),
    ];
    const sorted = sortHomeApps(apps, 'newest');
    expect(sorted.map((e) => e.app.repo)).toEqual([
      'c',
      'e',
      'a',
      'b',
      'd',
    ]);
  });

  test('name: Arabic alphabetical, stable', () => {
    const apps = [
      entry('sibaq', 'سباق المعلومات', 1000, 10),
      entry('ma', 'مساعد المسلم', 3000, 30),
      entry('market', 'سوق قرية أبو جرين', 2000, 20),
      entry('adhan', 'مذكر الأذان', 4000, 40),
    ];
    const sorted = sortHomeApps(apps, 'name');
    const names = sorted.map((e) => e.app.name);
    const expected = [...names].sort((a, b) => a.localeCompare(b, 'ar'));
    expect(names).toEqual(expected);
    // And it is not the newest order (the sort actually changed).
    expect(sorted.map((e) => e.app.repo)).not.toEqual([
      'adhan',
      'ma',
      'market',
      'sibaq',
    ]);
  });

  test('size: largest APK first, APK-less apps last in input order', () => {
    const apps = [
      entry('a', 'أ', 1000, 100),
      entry('b', 'ب', 2000, null),
      entry('c', 'ج', 3000, 500),
      entry('d', 'د', 4000, null),
      entry('e', 'هـ', 5000, 300),
    ];
    const sorted = sortHomeApps(apps, 'size');
    expect(sorted.map((e) => e.app.repo)).toEqual([
      'c',
      'e',
      'a',
      'b',
      'd',
    ]);
  });

  test('ties keep the input order (stable sort)', () => {
    const apps = [
      entry('a', 'أ', 1000, 100),
      entry('b', 'ب', 1000, 100),
      entry('c', 'ج', 1000, 100),
    ];
    expect(sortHomeApps(apps, 'newest').map((e) => e.app.repo)).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(sortHomeApps(apps, 'size').map((e) => e.app.repo)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  test('the input list is not mutated', () => {
    const apps = [entry('a', 'أ', 1000, 10), entry('b', 'ب', 3000, 30)];
    sortHomeApps(apps, 'newest');
    expect(apps.map((e) => e.app.repo)).toEqual(['a', 'b']);
  });
});
