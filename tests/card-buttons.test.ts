import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/components/AppCard.tsx', import.meta.url), 'utf8');

describe('phone compact card buttons', () => {
  test('stacks buttons vertically full-width on phone, row from sm up', () => {
    expect(src).toContain('flex flex-col sm:flex-row sm:flex-wrap items-stretch');
    // every card action: full width, no flex shrink on phone; flex-1 from sm
    const actions = src.match(/flex-none sm:flex-1 w-full sm:w-auto min-w-0/g) ?? [];
    expect(actions.length).toBe(6);
    expect(src).not.toContain('className="flex-1 min-w-0');
    expect(src).not.toMatch(/(^|\s)flex-1 w-full/);
  });
  test('keeps 44px touch height on phone', () => {
    expect(src).toContain('min-h-[44px] sm:min-h-[48px]');
  });
});
