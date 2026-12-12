// Cycle 11 — screenshots (backlog 257 + 405).
// 257 was already built in cycle 6 (the section renders only when an
// app defines screenshots); these tests PIN that behaviour — all 8
// apps define zero screenshots, so the section must stay hidden for
// every one of them — and prove the 405 ordering/caption mechanism
// with fixtures, since no real image exists yet (content still waits
// for Ali's phone; nothing here invents one).
import { existsSync, readFileSync } from 'node:fs';
import { APPS_CATALOG } from '../src/data/apps';
import { sortScreenshots } from '../src/lib/screenshots';
import type { AppScreenshot } from '../src/types/app';

const DETAIL_SOURCE = readFileSync(
  new URL('../src/pages/AppDetailPage.tsx', import.meta.url),
  'utf8'
);

// A three-shot fixture deliberately listed in the WRONG order
// (result first, setup last) — the mechanism must still render
// setup → action → result.
const FIXTURE: AppScreenshot[] = [
  {
    src: '/screenshots/muslim-assistant/3-result.png',
    order: 3,
    caption: 'النتيجة: التذكير يصلك في وقته',
    alt: 'لقطة شاشة تُظهر إشعار تذكير الأذان في وقته',
  },
  {
    src: '/screenshots/muslim-assistant/1-setup.png',
    order: 1,
    caption: 'الإعداد: اختر الأوقات التي تريد التذكير بها',
    alt: 'لقطة شاشة تُظهر شاشة إعداد أوقات التذكير',
  },
  {
    src: '/screenshots/muslim-assistant/2-action.png',
    order: 2,
    caption: 'الفعل: فعّل التذكير بضغطة واحدة',
    alt: 'لقطة شاشة تُظهر زر تفعيل التذكير',
  },
];

describe('257: the screenshots section stays hidden with zero screenshots', () => {
  test('all 6 catalog apps define no screenshots, and no screenshots directory exists', () => {
    expect(APPS_CATALOG.length).toBe(6);
    for (const app of APPS_CATALOG) {
      expect(app.screenshots ?? []).toEqual([]);
    }
    expect(
      existsSync(
        new URL('../public/screenshots', import.meta.url).pathname
      )
    ).toBe(false);
  });

  test('the detail page gates the section on a non-empty list (not a placeholder)', () => {
    // The gate, not an empty grid: with no screenshots the section
    // (heading included) must not render at all.
    expect(
      DETAIL_SOURCE.includes(
        'app.screenshots && app.screenshots.length > 0'
      )
    ).toBe(true);
    expect(DETAIL_SOURCE.includes('لقطات الشاشة')).toBe(true);
  });
});

describe('405: ordering / caption / alt mechanism (fixture-proven, no real images)', () => {
  test('sortScreenshots renders usefulness-first: setup → action → result', () => {
    const sorted = sortScreenshots(FIXTURE);
    expect(sorted.map((s) => s.order)).toEqual([1, 2, 3]);
    expect(sorted.map((s) => s.src)).toEqual([
      '/screenshots/muslim-assistant/1-setup.png',
      '/screenshots/muslim-assistant/2-action.png',
      '/screenshots/muslim-assistant/3-result.png',
    ]);
    // The first three are what ~90% of visitors ever see — the setup
    // shot (the most useful) must be first, not the result shot.
    expect(sorted[0].caption).toBe(
      'الإعداد: اختر الأوقات التي تريد التذكير بها'
    );
  });

  test('sortScreenshots is stable for ties and never mutates its input', () => {
    const tied: AppScreenshot[] = [
      { src: '/a.png', order: 1, caption: 'أول إعداد', alt: 'أ' },
      { src: '/b.png', order: 1, caption: 'ثاني إعداد', alt: 'ب' },
      { src: '/c.png', order: 2, caption: 'فعل', alt: 'ج' },
    ];
    const before = tied.map((s) => s.src);
    const sorted = sortScreenshots(tied);
    expect(sorted.map((s) => s.src)).toEqual(['/a.png', '/b.png', '/c.png']);
    expect(tied.map((s) => s.src)).toEqual(before);
    expect(sorted).not.toBe(tied);
  });

  test('every fixture entry carries order + caption + alt (the 405 contract)', () => {
    for (const shot of FIXTURE) {
      expect(typeof shot.order).toBe('number');
      expect(shot.caption.trim().length).toBeGreaterThan(0);
      expect(shot.alt.trim().length).toBeGreaterThan(0);
      // The alt is descriptive, not the old generic label.
      expect(shot.alt).not.toBe('لقطة شاشة من مساعد المسلم');
    }
  });

  test('the detail page renders through sortScreenshots with caption + descriptive alt', () => {
    expect(DETAIL_SOURCE.includes('sortScreenshots(app.screenshots)')).toBe(
      true
    );
    expect(DETAIL_SOURCE.includes('<figcaption')).toBe(true);
    expect(DETAIL_SOURCE.includes('{shot.caption}')).toBe(true);
    expect(DETAIL_SOURCE.includes('alt={shot.alt}')).toBe(true);
    // The old generic alt is gone: no «لقطة شاشة من ${app.name}».
    expect(
      DETAIL_SOURCE.includes('لقطة شاشة من ${app.name}')
    ).toBe(false);
  });
});
