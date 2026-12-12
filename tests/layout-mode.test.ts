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

  test('frame classes constrain phone/tablet and widen desktop', () => {
    expect(frameClassForMode('auto')).toBe('');
    expect(frameClassForMode('phone')).toBe('phone-preview-frame');
    expect(frameClassForMode('tablet')).toContain('max-w-[834px]');
    expect(frameClassForMode('desktop')).toContain('min-w-[1024px]');
  });

  test('phone frame fills narrow screens, borders only past 430px', () => {
    const css = readFileSync(
      new URL('../src/index.css', import.meta.url),
      'utf8',
    );
    expect(css).toContain('width: min(430px, 100vw)');
    const media = css.indexOf('@media (min-width: 431px)');
    expect(media).toBeGreaterThan(-1);
    // Borders live inside the wider-than-frame media query, so a real
    // phone (frame fills the screen) shows no side borders or gaps.
    expect(css.indexOf('border-inline', media)).toBeGreaterThan(media);
    expect(css.slice(0, media)).not.toContain('border-inline');
  });
});
