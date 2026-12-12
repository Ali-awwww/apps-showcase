// Chat-width cycle (Ali, 2026-12-12, corrected): NOT the bubbles —
// the chat screen itself was small/inset with empty space around it.
// Phone: truly full-screen (no outer margins, no rounded frame,
// header edge-to-edge, messages fill height, composer pinned
// bottom edge-to-edge). Bubbles keep 75% width + alignment.
// Tablet/laptop (sm:) keep the framed look.
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const ROOM = read('../src/pages/RoomPage.tsx');
const CSS = read('../src/index.css');

describe('phone chat full-screen', () => {
  test('bubbles keep current 75% width + alignment + tones', () => {
    expect(ROOM.includes('w-fit max-w-[88%] sm:max-w-[75%]')).toBe(true);
    expect(ROOM.includes('max-w-[92%]')).toBe(false);
    expect(ROOM.includes("${isOwn ? 'ml-auto' : 'mr-auto'}")).toBe(true);
    expect(ROOM.includes("'bg-sky-500/25'")).toBe(true);
    expect(ROOM.includes("'bg-slate-700/40'")).toBe(true);
  });

  test('no outer margins / frame padding on phone, framed at sm+', () => {
    expect(
      ROOM.includes('w-full max-w-none flex flex-col px-0 sm:px-6 lg:px-8')
    ).toBe(true);
    expect(
      ROOM.includes('cyber-card chat-panel-frame p-0 sm:p-7')
    ).toBe(true);
    expect(CSS.includes('.chat-panel-frame {')).toBe(true);
    expect(CSS.includes('border-radius: 0;')).toBe(true);
    expect(
      CSS.includes('html:not(.layout-phone) .chat-panel-frame')
    ).toBe(true);
    expect(CSS.includes('html.layout-tablet .chat-panel-frame')).toBe(true);
  });

  test('header + composer edge-to-edge on phone', () => {
    expect(
      ROOM.includes(
        '<header className="flex items-center gap-3 px-2 sm:px-0 py-2 sm:py-3 shrink-0">'
      )
    ).toBe(true);
    expect(
      ROOM.includes(
        '<form onSubmit={handleSendSubmit} noValidate className="px-2 pb-2 sm:px-0 sm:pb-0">'
      )
    ).toBe(true);
  });

  test('messages area fills remaining height', () => {
    expect(
      ROOM.includes(
        'chat-panel-dots overflow-y-auto px-2 sm:px-4 pt-2 sm:pt-4 pb-2 sm:pb-4 flex-1 min-h-0'
      )
    ).toBe(true);
  });
});
