// Card-center cycle (Ali, 2026-12-12): phone compact cards — icon,
// name, badge and meta centered; no blank gaps (meta reserve is
// width-aware, buttons follow meta with a small gap, no
// justify-between pushing buttons to the card bottom on phone).
// Tablet/laptop (sm:) unchanged.
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const CARD = read('../src/components/AppCard.tsx');
const CSS = read('../src/index.css');

describe('phone card centering + no blank gaps', () => {
  test('icon + name centered on phone, start-aligned at sm', () => {
    expect(CARD.includes('items-center sm:items-start text-center sm:text-start')).toBe(true);
    expect(CARD.includes('justify-center sm:justify-start gap-2.5')).toBe(true);
    expect(CARD.includes('justify-center sm:justify-start gap-x-2')).toBe(true);
  });

  test('buttons follow meta tightly on phone', () => {
    expect(CARD.includes('justify-start sm:justify-between gap-2 sm:gap-5')).toBe(true);
    expect(CARD.includes('pt-2 sm:pt-4 border-t')).toBe(true);
    expect(CARD.includes('<div className="sm:space-y-4">')).toBe(true);
  });

  test('meta reserve: 1 line phone, 2 only below 121px content box', () => {
    expect(CSS.includes('min-height: 1lh;')).toBe(true);
    expect(CSS.includes('@container (width < 121px)')).toBe(true);
    // sm+ container tiers untouched.
    expect(CSS.includes('@container (width < 430px)')).toBe(true);
    expect(CSS.includes('@container (width < 266px)')).toBe(true);
  });
});
