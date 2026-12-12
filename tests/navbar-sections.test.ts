import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/components/Navbar.tsx', import.meta.url), 'utf8');

describe('top sections row', () => {
  test('phone: own row below, centered, four equal columns', () => {
    expect(src).toContain('w-full max-w-3xl mx-auto grid grid-cols-4');
  });
  test('each section equal height, centered text, 44px touch on phone', () => {
    const items = src.match(/justify-center text-center min-h-\[44px\] h-11/g) ?? [];
    expect(items.length).toBe(4);
  });
});
