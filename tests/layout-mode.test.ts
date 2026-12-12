import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  LAYOUT_MODE_STORAGE_KEY,
  frameClassForMode,
  modeForWidth,
  parseLayoutMode,
  readStoredLayoutMode,
  storeLayoutMode,
} from '../src/lib/layoutMode';

describe('layout mode logic', () => {
  test('widths map to phone/tablet/desktop at 640 and 1024', () => {
    expect(modeForWidth(360)).toBe('phone');
    expect(modeForWidth(639)).toBe('phone');
    expect(modeForWidth(640)).toBe('tablet');
    expect(modeForWidth(1023)).toBe('tablet');
    expect(modeForWidth(1024)).toBe('desktop');
    expect(modeForWidth(1920)).toBe('desktop');
  });

  test('parse accepts the four modes and rejects anything else', () => {
    expect(parseLayoutMode('auto')).toBe('auto');
    expect(parseLayoutMode('phone')).toBe('phone');
    expect(parseLayoutMode('tablet')).toBe('tablet');
    expect(parseLayoutMode('desktop')).toBe('desktop');
    expect(parseLayoutMode('wide')).toBe('auto');
    expect(parseLayoutMode(null)).toBe('auto');
    expect(parseLayoutMode(undefined)).toBe('auto');
  });

  test('stored mode round-trips through storage', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    expect(readStoredLayoutMode(storage)).toBe('auto');
    storeLayoutMode(storage, 'phone');
    expect(store.get(LAYOUT_MODE_STORAGE_KEY)).toBe('phone');
    expect(readStoredLayoutMode(storage)).toBe('phone');
    storeLayoutMode(storage, 'auto');
    expect(readStoredLayoutMode(storage)).toBe('auto');
  });

  test('no width caps in any preview mode (zoom fix)', () => {
    expect(frameClassForMode('auto')).toBe('');
    expect(frameClassForMode('phone')).toBe('phone-preview-frame');
    for (const mode of ['tablet', 'desktop'] as const) {
      expect(frameClassForMode(mode)).toContain('w-full');
      expect(frameClassForMode(mode)).not.toMatch(/max-w-\[|min-w-\[/);
    }
  });

  test('phone frame is full viewport width at any zoom', () => {
    const css = readFileSync(
      new URL('../src/index.css', import.meta.url),
      'utf8',
    );
    expect(css).toContain('width: 100dvw');
    expect(css).not.toContain('min(430px');
  });
});
