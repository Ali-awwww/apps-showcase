// Cycle 7 — «ما الجديد» truncates full changelogs to 3 bullets
// (backlog 263). Tests the pure truncation; the toggle itself is a
// one-line state flip in the component.
import {
  COMPACT_BULLET_LIMIT,
  truncateCompactBlocks,
  type NoteBlock,
} from '../src/components/ReleaseNotes';

describe('truncateCompactBlocks', () => {
  test('the limit is 3 bullets', () => {
    expect(COMPACT_BULLET_LIMIT).toBe(3);
  });

  test('five bullets across two lists → first 3 visible, 2 hidden', () => {
    const blocks: NoteBlock[] = [
      { kind: 'heading', text: 'ما الجديد' },
      { kind: 'list', items: ['أ', 'ب', 'ج'] },
      { kind: 'list', items: ['د', 'هـ'] },
    ];
    const result = truncateCompactBlocks(blocks);
    expect(result.totalBullets).toBe(5);
    expect(result.hiddenBullets).toBe(2);
    expect(result.visible).toEqual([
      { kind: 'heading', text: 'ما الجديد' },
      { kind: 'list', items: ['أ', 'ب', 'ج'] },
    ]);
  });

  test('three or fewer bullets → nothing hidden', () => {
    const blocks: NoteBlock[] = [
      { kind: 'list', items: ['أ', 'ب'] },
      { kind: 'paragraph', text: 'ملاحظة قصيرة' },
    ];
    const result = truncateCompactBlocks(blocks);
    expect(result.hiddenBullets).toBe(0);
    expect(result.visible).toEqual(blocks);
  });

  test('headings and paragraphs survive truncation untouched', () => {
    const blocks: NoteBlock[] = [
      { kind: 'paragraph', text: 'مقدمة' },
      { kind: 'list', items: ['أ', 'ب', 'ج', 'د'] },
      { kind: 'heading', text: 'التفاصيل' },
      { kind: 'paragraph', text: 'خاتمة' },
    ];
    const result = truncateCompactBlocks(blocks);
    expect(result.hiddenBullets).toBe(1);
    expect(result.visible).toEqual([
      { kind: 'paragraph', text: 'مقدمة' },
      { kind: 'list', items: ['أ', 'ب', 'ج'] },
      { kind: 'heading', text: 'التفاصيل' },
      { kind: 'paragraph', text: 'خاتمة' },
    ]);
  });

  test('no lists → unchanged', () => {
    const blocks: NoteBlock[] = [
      { kind: 'paragraph', text: 'نص بلا نقاط' },
    ];
    const result = truncateCompactBlocks(blocks);
    expect(result.totalBullets).toBe(0);
    expect(result.hiddenBullets).toBe(0);
    expect(result.visible).toEqual(blocks);
  });
});
