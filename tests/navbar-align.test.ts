import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
const nav = readFileSync(new URL('../src/components/Navbar.tsx', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../src/components/LayoutModeSwitcher.tsx', import.meta.url), 'utf8');
describe('navbar alignment at any zoom', () => {
  test('sections row centered equal columns', () => {
    expect(nav).toContain('w-full max-w-3xl mx-auto grid grid-cols-4');
  });
  test('options row centered equal columns', () => {
    expect(nav).toContain('w-full max-w-3xl mx-auto grid grid-flow-col auto-cols-fr');
    expect(nav).toContain('w-full h-11 items-center justify-center');
    expect(sw).toContain('w-full h-11 items-center justify-center');
  });
});
