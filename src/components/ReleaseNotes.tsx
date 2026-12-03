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

// ---------------------------------------------------------------------------
// Cycle 8, (ح4) 331 (backlog 319 NOT closed by 263): release notes are
// written for the VISITOR, but bodies keep leaking developer-facing
// instructions (e.g. Sibaq v1.5.15 bullet 5: «قبل النشر نفّذ ترحيلات
// قاعدة البيانات الأربعة supabase/migration-v1515-*.sql من SQL Editor…»).
// The 3-bullet truncation hid that bullet only by luck — it happened to
// be bullet 5 of 6, so compact mode cut it, while the detail page (full
// mode, no truncation) showed it verbatim, and «عرض الكامل» showed it
// in «ما الجديد» too; a dev paragraph (not a bullet) passed even in
// compact mode. So the filter runs HERE, on the parsed blocks, BEFORE
// truncation, in BOTH modes: a filtered bullet never counts towards the
// 3-bullet budget and never appears under «عرض الكامل» either.
//
// Authoring convention (the other half of the fix — keep it): write the
// user-facing changes FIRST, in plain language (features / fixes /
// improvements, Keep a Changelog style). Put publish/deploy instructions
// under a «للمطوّرين» heading of their own — everything under such a
// heading is dropped from display wholesale. The keyword patterns below
// are only a safety net for instructions that slip outside that heading;
// they deliberately match narrow dev vocabulary (migration/SQL/
// Supabase), not ordinary words, so a user bullet is very unlikely to
// trip them — but «very unlikely» was proven wrong once: bare «ترحيل»
// dropped a real user promise in AW Player v1.0.9 (cycle-8 fix round,
// B1), so «ترحيل» now counts only next to a dev-instruction marker.
// The residual risk is a user bullet that literally names SQL, which
// would still be dropped (QA D2 — the SQL half stays open for cycle 9). If a body filters down to nothing, the
// component says so («ملاحظات هذا الإصدار موجّهة للمطوّرين») instead of
// showing an empty section or pretending there are no notes.
// ---------------------------------------------------------------------------

// A heading that opens a developer-only section: everything under it,
// up to the next heading, is dropped from display.
// Fix round (QA D1): the old pattern ended the singular forms with
// `\b` — but in JavaScript `\b` is an ASCII-only word boundary
// ([A-Za-z0-9_]), Arabic letters are not `\w`, so there is never a
// boundary after an Arabic letter and `للمطوّر\b` / `للمطور\b` were
// dead: a singular «للمطوّر» heading never opened a dev section. The
// `(ين)?` suffix covers singular and plural with one alternative.
const DEV_HEADING_PATTERN = /للمطوّر(ين)?|للمطور(ين)?|developers?/i;

// Dev-facing vocabulary (the safety net). `migration` / `supabase` /
// `.sql` / a standalone `sql` still match on their own — they are dev
// vocabulary, not ordinary user words. But bare «ترحيل» does NOT:
// AW Player v1.0.9 promises the user «أي تغيير فيها مستقبلاً يأتي مع
// ترحيل يحفظ مكتبتك» — a user-facing guarantee, not an instruction —
// and the old bare `/ترحيل/i` dropped it (cycle-8 fix round, B1).
// So «ترحيل» only counts next to a dev-instruction marker: an
// imperative verb (نفّذ/شغّل/طبّق, with or without hamza/shadda) or
// one of the dev tokens above.
const DEV_TEXT_PATTERNS: RegExp[] = [
  /migration/i,
  /supabase/i,
  /\.sql/i,
  /\bsql\b/i,
];

// A dev-instruction marker that must sit next to «ترحيل» for it to
// count as dev-facing (see DEV_TEXT_PATTERNS).
const DEV_MIGRATION_MARKERS: RegExp =
  /نفّذ|نفذ|شغّل|شغل|طبّق|طبق|migration|supabase|\.sql|\bsql\b/i;

export function isDevFacingText(text: string): boolean {
  if (/ترحيل/i.test(text)) {
    return DEV_MIGRATION_MARKERS.test(text);
  }
  return DEV_TEXT_PATTERNS.some((re) => re.test(text));
}

// Drop developer-facing blocks from parsed release notes, in both
// display modes. A dev heading drops its whole section; a dev paragraph
// or bullet is dropped on its own; a list left empty by the filter is
// dropped too. Exported for tests.
export function filterDevBlocks(blocks: NoteBlock[]): NoteBlock[] {
  const out: NoteBlock[] = [];
  let inDevSection = false;
  for (const block of blocks) {
    if (block.kind === 'heading') {
      inDevSection =
        DEV_HEADING_PATTERN.test(block.text) || isDevFacingText(block.text);
      if (inDevSection) {
        continue;
      }
      out.push(block);
      continue;
    }
    if (inDevSection) {
      continue;
    }
    if (block.kind === 'paragraph') {
      if (!isDevFacingText(block.text)) {
        out.push(block);
      }
      continue;
    }
    const items = block.items.filter((item) => !isDevFacingText(item));
    if (items.length > 0) {
      out.push({ kind: 'list', items });
    }
  }
  return out;
}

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
export function parseBlocks(body: string): NoteBlock[] {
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

  const blocks = filterDevBlocks(parseBlocks(trimmed));
  // Cycle 8, (ح4) 331: a body that filters down to nothing is
  // developer-only — say so instead of an empty section.
  if (blocks.length === 0) {
    return (
      <p className="text-sm text-slate-400">
        ملاحظات هذا الإصدار موجّهة للمطوّرين، ولا تحمل تغييرات ظاهرة
        للمستخدم.
      </p>
    );
  }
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
