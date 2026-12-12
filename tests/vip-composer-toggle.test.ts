// VIP composer toggle (Ali circled the spot above the send button):
// creator-only switch beside/above the composer, one tap flips
// normal/VIP; enabling VIP with no speakers opens the inline speaker
// picker; room-info settings section stays; non-creator sees badge only.
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const ROOM = read('../src/pages/RoomPage.tsx');

describe('VIP toggle in composer', () => {
  test('creator-only switch above composer with aria state', () => {
    const toggle = ROOM.indexOf('role="switch"');
    const composer = ROOM.indexOf('id="chat-message-text"');
    expect(toggle).toBeGreaterThan(-1);
    expect(toggle).toBeLessThan(composer);
    expect(ROOM.includes("aria-checked={chatMode === 'vip'}")).toBe(true);
    expect(ROOM.includes('aria-label="وضع VIP"')).toBe(true);
    // guarded by creator check immediately before the toggle block
    const guard = ROOM.lastIndexOf('{isCreatorActive && (', toggle);
    expect(guard).toBeGreaterThan(-1);
    expect(toggle - guard).toBeLessThan(200);
  });

  test('one tap toggles; VIP with no speakers opens inline picker', () => {
    expect(ROOM.includes('const handleVipToggle = async () => {')).toBe(true);
    expect(ROOM.includes("await handleChatModeChange('normal', vipSpeakers)")).toBe(true);
    expect(ROOM.includes('if (ok && vipSpeakers.length === 0) setVipPickerOpen(true);')).toBe(true);
    expect(ROOM.includes('من يحق له الكلام؟ (أنت دائماً)')).toBe(true);
    expect(ROOM.includes('المتكلمون ({vipSpeakers.length})')).toBe(true);
  });

  test('room-info settings section kept; non-creator badge kept', () => {
    expect(ROOM.includes('aria-label="وضع المحادثة"')).toBe(true);
    expect(ROOM.includes('>وضع VIP</span>')).toBe(true);
    expect(ROOM.includes('الغرفة في وضع VIP: الكلام لمن اختاره المنشئ فقط')).toBe(true);
  });
});
