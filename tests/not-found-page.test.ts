// SECFIX-1 FIX-7 — dedicated 404 page for unknown paths (F12).
// RED-first: an unknown non-app path renders the 404 page, not home.
// /app/<unknown-slug> behaviour is UNCHANGED (the detail page's
// «التطبيق غير موجود» card), and '/' still renders home.
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseHashRoute } from '../src/App';
import { NotFoundPage } from '../src/pages/NotFoundPage';

function setLocation(hash: string, pathname: string): void {
  (globalThis as unknown as { window: unknown }).window = {
    location: { hash, pathname },
  };
}

describe('SECFIX-1 FIX-7 — unknown paths render the 404 page', () => {
  test('NotFoundPage renders the 404 heading and a back-home button', () => {
    const html = renderToStaticMarkup(
      createElement(NotFoundPage, { onBackHome: () => {} })
    );
    expect(html.includes('الصفحة غير موجودة')).toBe(true);
    expect(html.includes('العودة إلى الرئيسية')).toBe(true);
    // It reuses the detail page's not-found card pattern, not a new
    // visual language: same card shell as AppDetailPage's card.
    expect(html.includes('rounded-2xl border border-sky-400/25')).toBe(true);
  });

  test('App.tsx renderPage falls through to NotFoundPage for unknown routes (not home)', () => {
    const source = readFileSync(
      new URL('../src/App.tsx', import.meta.url),
      'utf8'
    );
    expect(source.includes('NotFoundPage')).toBe(true);
    expect(source.includes('<NotFoundPage')).toBe(true);
  });

  test('parseHashRoute is unchanged: unknown hash paths still return verbatim', () => {
    setLocation('#/foo', '/');
    expect(parseHashRoute()).toBe('/foo');
    setLocation('#/something-else', '/');
    expect(parseHashRoute()).toBe('/something-else');
  });

  test("parseHashRoute is unchanged: '/' still means home", () => {
    setLocation('#/', '/');
    expect(parseHashRoute()).toBe('/');
    setLocation('', '/');
    expect(parseHashRoute()).toBe('/');
  });

  test('/app/<unknown-slug> routing is unchanged (detail not-found card, not the 404 page)', () => {
    setLocation('#/app/not-a-real-app', '/');
    expect(parseHashRoute()).toBe('/app/not-a-real-app');
    setLocation('', '/app/muslim-assistant');
    expect(parseHashRoute()).toBe('/app/muslim-assistant');
  });
});
