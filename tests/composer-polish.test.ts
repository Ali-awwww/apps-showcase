// Composer polish (Ali screenshot): send button aligned exactly with
// the writing bar (stretch, same min-height and radius); VIP toggle
// elegant switch in a clean row with speakers button aligned.
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const ROOM = read('../src/pages/RoomPage.tsx');

describe('composer polish', () => {
  test('send button stretches to writing bar height, matching radius', () => {
    expect(ROOM.includes('flex gap-2.5 items-stretch')).toBe(true);
    expect(ROOM.includes('block h-full w-full min-h-[52px]')).toBe(true);
    expect(ROOM.includes('cyber-btn-primary self-stretch min-h-[52px] px-5 rounded-2xl')).toBe(true);
    expect(ROOM.includes('rounded-2xl bg-[#050d20] border border-sky-400/30')).toBe(true);
  });

  test('VIP switch elegant track/knob with label and speakers aligned', () => {
    expect(ROOM.includes('h-8 w-[54px] shrink-0 rounded-full')).toBe(true);
    expect(ROOM.includes('from-amber-400 to-amber-600')).toBe(true);
    expect(ROOM.includes("start-[25px] bg-white")).toBe(true);
    expect(ROOM.includes('ms-auto h-10 shrink-0 px-3.5 rounded-xl')).toBe(true);
    expect(ROOM.includes('min-h-[52px] rounded-2xl border px-3')).toBe(true);
  });
});
