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

describe('sortHomeApps — downloads mode (cycle 9, (ح5) 400)', () => {
  function withDownloads(
    repo: string,
    name: string,
    count: number | null | undefined
  ): SortableApp {
    return {
      app: fakeApp(repo, name),
      publishedMs: 1000,
      apkSizeBytes: 10,
      apkDownloadCount: count,
    };
  }

  test('downloads: most-downloaded first, count-less apps last in input order', () => {
    const apps = [
      withDownloads('a', 'أ', 2),
      withDownloads('b', 'ب', null),
      withDownloads('c', 'ج', 14),
      withDownloads('d', 'د', undefined),
      withDownloads('e', 'هـ', 5),
    ];
    const sorted = sortHomeApps(apps, 'downloads');
    expect(sorted.map((e) => e.app.repo)).toEqual([
      'c',
      'e',
      'a',
      'b',
      'd',
    ]);
  });

  test('downloads: a missing count field behaves like null, not NaN', () => {
    const apps = [
      { app: fakeApp('a', 'أ'), publishedMs: 1000, apkSizeBytes: 10 },
      withDownloads('b', 'ب', 7),
    ];
    const sorted = sortHomeApps(apps, 'downloads');
    expect(sorted.map((e) => e.app.repo)).toEqual(['b', 'a']);
  });
});

describe('sortHomeApps — defensive guards (cycle 9, D3/D4)', () => {
  test('D3: undefined date/size fields sink to the end instead of a NaN comparator', () => {
    // QA-8 probe: [{u1: undefined}, {u2: 5}, {u3: undefined}] in
    // newest mode stayed [u1, u2, u3] — the comparator returned NaN
    // (undefined !== null, so b - a was NaN) and the dateless app sat
    // on top. `!= null` treats undefined like null.
    const apps = [
      { app: fakeApp('u1', 'أ'), publishedMs: undefined, apkSizeBytes: 10 },
      { app: fakeApp('u2', 'ب'), publishedMs: 5, apkSizeBytes: 20 },
      { app: fakeApp('u3', 'ج'), publishedMs: undefined, apkSizeBytes: 30 },
    ] as unknown as SortableApp[];
    expect(sortHomeApps(apps, 'newest').map((e) => e.app.repo)).toEqual([
      'u2',
      'u1',
      'u3',
    ]);
    expect(
      sortHomeApps(
        [
          { app: fakeApp('u1', 'أ'), publishedMs: 1, apkSizeBytes: undefined },
          { app: fakeApp('u2', 'ب'), publishedMs: 2, apkSizeBytes: 5 },
          { app: fakeApp('u3', 'ج'), publishedMs: 3, apkSizeBytes: undefined },
        ] as unknown as SortableApp[],
        'size'
      ).map((e) => e.app.repo)
    ).toEqual(['u2', 'u1', 'u3']);
  });

  test('D4: a null app name sorts as empty instead of crashing localeCompare', () => {
    // QA-8 probe: a null name in the middle crashed with «null is not
    // an object (evaluating localeCompare)» — depending on comparator
    // call order, null-first did not crash, so the bug hid.
    const apps = [
      entry('a', 'سباق المعلومات', 1000, 10),
      { app: fakeApp('b', null as unknown as string), publishedMs: 2000, apkSizeBytes: 20 },
      entry('c', 'مساعد المسلم', 3000, 30),
    ];
    const sorted = sortHomeApps(apps, 'name');
    // '' (the null name) first, then 'سباق' (س) before 'مساعد' (م)
    // in Arabic collation — the point is no crash, not the order.
    expect(sorted.map((e) => e.app.repo)).toEqual(['b', 'a', 'c']);
  });

  test('a non-array input returns [] instead of throwing', () => {
    expect(sortHomeApps(undefined as unknown as SortableApp[], 'newest')).toEqual(
      []
    );
    expect(sortHomeApps(null as unknown as SortableApp[], 'name')).toEqual([]);
  });
});
