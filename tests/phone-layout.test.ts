// Phone-layout cycle (Ali, 2026-12-12): likes tablet+laptop modes,
// dislikes phone — single-column cards huge/empty, hero oversized.
// Phone (<640, base classes; sm: restores tablet/laptop untouched):
// 2-column compact cards, description hidden, meta = version+size,
// download full-width, details small, hero compact. Touch >=44px.
import { readFileSync } from 'node:fs';

const read = (p: string) =>
  readFileSync(new URL(p, import.meta.url), 'utf8');
const HOME = read('../src/pages/HomePage.tsx');
const CARD = read('../src/components/AppCard.tsx');
const CSS = read('../src/index.css');

describe('phone layout (compact 2-col, tablet/laptop unchanged)', () => {
  test('grid is 2 columns on phone, 3 on laptop', () => {
    expect(HOME.includes('grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-6')).toBe(true);
  });

  test('hero compact on phone, restored at sm', () => {
    expect(HOME.includes('p-4 sm:p-10')).toBe(true);
    expect(HOME.includes('text-xl sm:text-4xl lg:text-[42px]')).toBe(true);
    expect(HOME.includes('pt-4 sm:pt-12')).toBe(true);
  });

  test('card compact + stacked header on phone, restored at sm', () => {
    expect(CARD.includes('p-3 sm:p-6')).toBe(true);
    expect(CARD.includes('flex flex-col sm:flex-row items-center sm:items-start')).toBe(true);
    expect(CARD.includes('text-[15px] sm:text-xl')).toBe(true);
  });

  test('description hidden on phone only', () => {
    expect(CARD.includes('<div className="hidden sm:block">')).toBe(true);
  });

  test('meta keeps version+size, hides category/date/count on phone', () => {
    expect(CARD.includes('hidden sm:inline text-slate-300 font-medium')).toBe(true);
    expect(CARD.includes('hidden sm:inline whitespace-nowrap')).toBe(true);
    expect(CARD.includes('hidden sm:inline font-mono-tabular')).toBe(true);
    expect(CARD.includes('meta-reserve')).toBe(true);
    expect(CSS.includes('.meta-reserve')).toBe(true);
  });

  test('buttons: download full-width phone, touch targets >=44px', () => {
    expect(CARD.includes('w-full sm:w-auto min-w-0 sm:min-w-[150px] min-h-[44px] sm:min-h-[48px]')).toBe(true);
    expect(CARD.includes('min-w-0 sm:min-w-[110px] min-h-[44px]')).toBe(true);
    // No phone button may keep a fixed min-width wider than a compact
    // card's content box (~134px at 360px viewport).
    expect(CARD.includes('flex-1 min-w-[150px]')).toBe(false);
    expect(CARD.includes('flex-1 min-w-[120px]')).toBe(false);
    expect(CARD.includes('flex-1 min-w-[110px]')).toBe(false);
  });

  test('search + category chips stay usable on phone', () => {
    expect(HOME.includes('min-h-[48px]')).toBe(true);
    expect(HOME.includes('min-h-[44px] px-3 sm:px-4')).toBe(true);
    expect(HOME.includes('overflow-x-auto')).toBe(true);
  });
});
