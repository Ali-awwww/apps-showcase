import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const src = readFileSync(
  path.resolve(import.meta.dirname, '../src/pages/RoomsPage.tsx'),
  'utf8'
);

describe('rooms page layout (Ali screenshot)', () => {
  test('room cards are full width, never half columns', () => {
    expect(src).not.toContain('sm:grid-cols-2');
    expect(src).not.toContain('md:grid-cols-2');
    expect(src).not.toContain('lg:grid-cols-3');
    expect(src).toContain('grid grid-cols-1 gap-2.5');
    expect(src).toContain('grid grid-cols-1 gap-3');
  });
  test('my rooms are deduped from the public list', () => {
    expect(src).toContain('myRoomIds');
    expect(src).toContain('!myRoomIds.has(room.id)');
    expect(src).toContain('غرف أخرى');
  });
  test('spacing is tight, no huge empty bottom padding', () => {
    expect(src).toContain('py-4 sm:py-6 space-y-4');
    expect(src).not.toContain('py-8 sm:py-12 space-y-8');
  });
});
