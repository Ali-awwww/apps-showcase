import { ReactNode, useState } from 'react';
import { renderInlineMarkdown } from './MarkdownContent';

interface ReleaseNotesProps {
  body: string;
  compact?: boolean;
}

export type NoteBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'paragraph'; text: string };

// Compact truncation (cycle 7, backlog 263): «ما الجديد» used to show
// full changelogs. In compact mode only the first `limit` bullets
// (across all lists) are shown, with a «عرض الكامل» toggle for the
// rest. Headings and paragraphs pass through untouched — they are short
// structural text in practice; a paragraph-heavy body is not truncated
// (not observed in the nine apps' releases). Exported for tests.
export const COMPACT_BULLET_LIMIT = 3;

export function truncateCompactBlocks(
  blocks: NoteBlock[],
  limit: number = COMPACT_BULLET_LIMIT
): { visible: NoteBlock[]; totalBullets: number; hiddenBullets: number } {
  let totalBullets = 0;
  let keptBullets = 0;
  const visible: NoteBlock[] = [];
  for (const block of blocks) {
    if (block.kind !== 'list') {
      visible.push(block);
      continue;
    }
    totalBullets += block.items.length;
    const remaining = limit - keptBullets;
    const kept = block.items.slice(0, Math.max(0, remaining));
    keptBullets += kept.length;
    if (kept.length > 0) {
      visible.push({ kind: 'list', items: kept });
    }
  }
  return {
    visible,
    totalBullets,
    hiddenBullets: totalBullets - keptBullets,
  };
}

function serializeBlock(block: NoteBlock): string {
  if (block.kind === 'list') {
    return `list:\n${block.items.join('\n')}`;
  }
  return `${block.kind}:${block.text}`;
}

/**
 * Parse a release body into blocks, dropping exact-duplicate content.
 *
 * Some release bodies contain the whole changelog twice (e.g. Vibe v1.0.9
 * literally repeats "What's Changed" + its bullets + the Full Changelog
 * line). A section = a heading plus the blocks that follow it up to the
 * next heading; a section identical to the one right before it is dropped.
 * Individual blocks identical to the block right before them are dropped
 * too, so a duplicated paragraph without a heading cannot show twice.
 */
function parseBlocks(body: string): NoteBlock[] {
  const lines = body.trim().split(/\r?\n/);
  const blocks: NoteBlock[] = [];
  let listItems: string[] = [];

  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push({ kind: 'list', items: listItems });
    listItems = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) {
      flushList();
      continue;
    }

    const bulletMatch = line.match(/^[-*•]\s+(.*)$/);
    const numberedMatch = line.match(/^\d+[.)]\s+(.*)$/);
    if (bulletMatch || numberedMatch) {
      listItems.push((bulletMatch?.[1] || numberedMatch?.[1] || '').trim());
      continue;
    }

    flushList();

    const headingMatch = line.match(/^#{1,4}\s+(.*)$/);
    if (headingMatch) {
      blocks.push({ kind: 'heading', text: headingMatch[1] });
      continue;
    }

    blocks.push({ kind: 'paragraph', text: line });
  }
  flushList();

  // 1. Drop a block identical to the block right before it.
  const dedupedBlocks: NoteBlock[] = [];
  for (const block of blocks) {
    const prev = dedupedBlocks[dedupedBlocks.length - 1];
    if (prev && serializeBlock(prev) === serializeBlock(block)) {
      continue;
    }
    dedupedBlocks.push(block);
  }

  // 2. Drop a whole section identical to the section right before it.
  // A section starts at a heading; leading blocks before the first
  // heading form the opening section.
  const sections: NoteBlock[][] = [];
  let current: NoteBlock[] = [];
  for (const block of dedupedBlocks) {
    if (block.kind === 'heading' && current.length > 0) {
      sections.push(current);
      current = [];
    }
    current.push(block);
  }
  if (current.length > 0) {
    sections.push(current);
  }

  const kept: NoteBlock[] = [];
  const keptSections: NoteBlock[][] = [];
  for (const section of sections) {
    const lastKept = keptSections[keptSections.length - 1];
    if (
      lastKept &&
      lastKept.map(serializeBlock).join('\n') ===
        section.map(serializeBlock).join('\n')
    ) {
      continue;
    }
    keptSections.push(section);
    kept.push(...section);
  }

  return kept;
}

export function ReleaseNotes({ body, compact = false }: ReleaseNotesProps) {
  const trimmed = body.trim();
  // Compact toggle (cycle 7, backlog 263): collapsed to the first 3
  // bullets until the visitor asks for the full notes.
  const [expanded, setExpanded] = useState(false);

  if (!trimmed) {
    return (
      <p className="text-sm text-slate-400">
        لا توجد ملاحظات تغيير مرفقة لهذا الإصدار.
      </p>
    );
  }

  const blocks = parseBlocks(trimmed);
  const truncation = compact ? truncateCompactBlocks(blocks) : null;
  const shownBlocks =
    truncation && !expanded ? truncation.visible : blocks;
  const hiddenBullets = truncation ? truncation.hiddenBullets : 0;

  return (
    <div className={compact ? 'space-y-2' : 'space-y-2.5'} dir="auto">
      {shownBlocks.map((block, index) => {
        if (block.kind === 'list') {
          return (
            <ul
              key={`list-${index}`}
              className="space-y-1.5 pr-4 list-disc text-slate-300 text-sm sm:text-[15px] leading-relaxed"
            >
              {block.items.map((item, idx) => (
                <li key={idx} className="break-words">
                  {renderInlineMarkdown(item, `rn-li-${index}-${idx}`)}
                </li>
              ))}
            </ul>
          );
        }
        if (block.kind === 'heading') {
          return (
            <h4
              key={`h-${index}`}
              className="font-display text-sm sm:text-base font-bold text-sky-300 pt-1"
            >
              {renderInlineMarkdown(block.text, `rn-h-${index}`)}
            </h4>
          );
        }
        return (
          <p
            key={`p-${index}`}
            className="text-sm sm:text-[15px] text-slate-300 leading-relaxed break-words"
          >
            {renderInlineMarkdown(block.text, `rn-p-${index}`)}
          </p>
        );
      })}
      {compact && hiddenBullets > 0 && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="min-h-[40px] px-3 py-1.5 rounded-lg text-sky-300 hover:text-white hover:bg-sky-400/10 text-xs sm:text-[13px] font-semibold transition-colors"
        >
          {expanded ? 'عرض أقل' : `عرض الكامل (+${hiddenBullets})`}
        </button>
      )}
    </div>
  );
}
