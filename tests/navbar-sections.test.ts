import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/components/Navbar.tsx', import.meta.url), 'utf8');

describe('top sections row', () => {
  test('phone: own row below, centered, four equal columns', () => {
    expect(src).toContain('order-3 sm:order-none w-full sm:w-auto mt-1 sm:mt-0 grid grid-cols-4 sm:flex');
  });
  test('each section equal height, centered text, 44px touch on phone', () => {
    const items = src.match(/justify-center text-center min-h-\[44px\] sm:min-h-0/g) ?? [];
    expect(items.length).toBe(4);
  });
});
