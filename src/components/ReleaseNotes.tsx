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
// are only a safety net for instructions that slip outside that heading.
// They deliberately match narrow dev vocabulary (migration/SQL/
// Supabase), not ordinary words — and since cycle 9 (backlog 394/395)
// a bare token NEVER drops on its own: every token only counts next to
// a dev-instruction marker in the same bullet/paragraph, exactly as
// «ترحيل» was narrowed in the cycle-8 fix round (B1). The old bare
// tokens dropped real user text in the live archive (8 confirmed false
// positives in 158 releases: Sibaq v1.5.2 login fix, 6× «أوضاع أونلاين
// عبر Supabase Realtime», Vibe v1.0.3 «إزالة Supabase نهائياً…» —
// RESEARCH-9 §أ-2). If a body filters down to nothing, the component
// says so («ملاحظات هذا الإصدار موجّهة للمطوّرين») instead of showing
// an empty section or pretending there are no notes.
// ---------------------------------------------------------------------------

// Tashkeel normalization (cycle 9, backlog 395, D8): diacritics between
// letters break literal matches — «طُبِّقت» (damma between ط and ب)
// never matched /طبّق/, so Sibaq v1.5.17/v1.5.16 leaked. Strip the
// Arabic diacritics (U+064B–U+0652, incl. shadda, plus U+0670) from the
// tested text AND write every pattern below diacritic-free, so «طُبِّقت»
// → «طبقت» matches /طبق/ and «نَفِّذْ» → «نفذ» matches /نفذ/. Existing
// tests use «نفّذ» with shadda — normalization handles both sides.
export function stripTashkeel(text: string): string {
  return text.replace(/[\u064B-\u0652\u0670]/g, '');
}

// A heading that opens a developer-only section: everything under it,
// up to the next heading, is dropped from display.
// Fix round (QA D1, cycle 8): the old pattern ended the singular forms
// with `\b` — but in JavaScript `\b` is an ASCII-only word boundary
// ([A-Za-z0-9_]), Arabic letters are not `\w`, so there is never a
// boundary after an Arabic letter and `للمطوّر\b` / `للمطور\b` were
// dead: a singular «للمطوّر» heading never opened a dev section. The
// `(ين)?` suffix covers singular and plural with one alternative.
// Cycle 9 (backlog 396, D6): «المطوّر»/«المطور» as a STANDALONE word
// (no «لِـ» prefix) also opens a dev section — «ملاحظات المطوّر»,
// «دليل المطور». Arabic has no `\b`, so the standalone alternative
// uses Unicode-aware lookarounds: the word must be preceded/followed
// by a non-letter, non-digit. «للمطوّرين» still matches via the first
// alternative (its «ل» prefix fails the lookbehind, by design).
// «مطوّر التطبيق يرحب بكم» does NOT match — it has «مطوّر» without
// the «ال» — and neither do «تطوير التطبيق مستمر» / «خطة تطوير
// الميزات». Residual risk (documented): a user heading that really is
// «دليل المطور» for users is conceivable; zero live occurrences in the
// 158 swept releases (RESEARCH-9 §أ-3). «المطورون» (nominative plural)
// is covered via the `(ون)?` suffix.
const DEV_HEADING_PATTERN =
  /للمطور(ين)?|developers?|(?<![\p{L}\p{N}])المطور(ين|ون)?(?![\p{L}\p{N}])/iu;

// Dev-facing vocabulary (the safety net). Since cycle 9 NONE of these
// matches on its own — each only counts next to a dev-instruction
// marker (DEV_INSTRUCTION_MARKERS below) in the same bullet/paragraph:
// a bare «Supabase» is a user-visible feature name («أوضاع أونلاين عبر
// Supabase Realtime»), a bare «.sql» is a filename in a user lesson,
// and a bare «ترحيل» is a user promise («ترحيل يحفظ مكتبتك», AW v1.0.9).
const DEV_TOKEN_PATTERNS: RegExp[] = [
  /ترحيل/i,
  /migration/i,
  /supabase/i,
  /\.sql/i,
  /\bsql\b/i,
  // The exact phrase «قاعدة البيانات» (WITH the «ال») is a token too —
  // but ONLY next to a marker verb below. That is what catches «رحِّل
  // قاعدة البيانات» (no «ترحيل» word in it at all) while keeping
  // «حدّثنا قاعدة البيانات» / «إصلاح في قاعدة البيانات» (no verb) and
  // «قاعدة بيانات المكتبة» / «ترحيل قاعدة بياناتك» (no «ال»). The
  // phrase also stays a «ترحيل»-context marker (see below).
  /قاعدة البيانات/,
];

// A dev-instruction marker that must sit next to a dev token for the
// text to count as dev-facing (cycle 8 B1 for «ترحيل», cycle 9 D2/D5
// for the rest). Imperative verbs (diacritic-free — normalization
// strips the shadda, so «نفّذ» → «نفذ» matches) and dev-context
// tokens. The verbs are substring-matched on purpose: «نفّذها» /
// «طبّقها» (verb + pronoun suffix) are still instructions. The two
// SHORT verbs need word boundaries instead — bare /قم/ and /رحل/
// would match inside unrelated words («قمت», «المرحلة» has ر-ا-ح-ل
// so it does NOT contain «رحل», but «رحّلت»/«مرحّل» would) — so they
// use the same Unicode-aware lookarounds as the heading pattern.
const DEV_VERB_PATTERN = /نفذ|شغل|طبق|انقل/i;
const DEV_SHORT_VERB_PATTERN =
  /(?<![\p{L}\p{N}])قم(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])رحل(?![\p{L}\p{N}])/u;

// Dev-context tokens (cycle 9, N5/D2/D5): a «SQL Editor» instruction, a
// GitHub PR/issue reference («…/pull/5» — the Vibe v1.0.9 «What's
// Changed» line), secrets handling («أسرار GitHub», «secrets/
// migration»), an env-var name («VITE_*» — market v1.5.4), a raw
// conventional-commit prefix («feat: …» — MA v1.3.7+313), and English
// dev verbs («ship …», «harden …», «remove deprecated …» — Vibe
// v1.0.9). A migration file PATH («supabase/migration-v1515-*.sql»)
// is a marker too, via the migration + .sql co-occurrence check in
// isDevFacingText — a lone «.sql» filename («database.sql») is not.
const DEV_CONTEXT_PATTERNS: RegExp[] = [
  /sql\s*editor/i,
  /\/pull\/\d+|\/issues\/\d+/i,
  /secrets|أسرار/i,
  /vite_/i,
  /^\s*(feat|fix|chore|refactor|perf|build|ci|docs|test|style)(\([^)]*\))?:/i,
  /\b(ship|harden|deprecat\w*)\b/i,
];

// Context markers scoped to «ترحيل» only (cycle 9, N5): the exact
// phrase «قاعدة البيانات» (WITH the «ال» — «ترحيل قاعدة بياناتك»,
// no «ال», stays) and a numbered schema migration («ترحيل 22←23» —
// the digit is the schema version, dev vocabulary). Together they
// catch the two Vibe v1.0.12 leaks, which carry no imperative verb.
const DEV_MIGRATION_CONTEXT_PATTERNS: RegExp[] = [
  /قاعدة البيانات/,
  /ترحيل\s*\d/,
];

function hasDevInstructionMarker(normalized: string): boolean {
  if (DEV_VERB_PATTERN.test(normalized)) return true;
  if (DEV_SHORT_VERB_PATTERN.test(normalized)) return true;
  if (DEV_CONTEXT_PATTERNS.some((re) => re.test(normalized))) return true;
  // A migration file path: «migration» AND «.sql» in the same
  // bullet/paragraph (Sibaq v1.5.15/v1.5.12 «supabase/migration-*.sql
  // من SQL Editor»). Either word alone is not a marker.
  if (/migration/i.test(normalized) && /\.sql/i.test(normalized)) {
    return true;
  }
  return false;
}

export function isDevFacingText(text: string): boolean {
  const normalized = stripTashkeel(text);
  if (!DEV_TOKEN_PATTERNS.some((re) => re.test(normalized))) {
    return false;
  }
  if (hasDevInstructionMarker(normalized)) {
    return true;
  }
  // «ترحيل»-only context: «ترحيل قاعدة البيانات 22←23» has no verb,
  // but the exact phrase / the schema number mark it as dev-facing.
  if (/ترحيل/i.test(normalized)) {
    return DEV_MIGRATION_CONTEXT_PATTERNS.some((re) =>
      re.test(normalized)
    );
  }
  return false;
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
      // Cycle 9, D6/D8: the heading is tashkeel-normalized before
      // matching («المطوّر» → «المطور»), so a vowelled heading still
      // opens a dev section.
      inDevSection =
        DEV_HEADING_PATTERN.test(stripTashkeel(block.text)) ||
        isDevFacingText(block.text);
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
  // Cycle 9, D7: an indented continuation line directly after a bullet
  // (no blank line between) belongs to that bullet — a dev instruction
  // wrapped over two lines («- نفّذ» + «  ترحيلات قاعدة البيانات») used
  // to parse as two harmless-looking blocks and leak past the filter.
  // Track whether the previous raw line was a bullet/continuation, so
  // a blank line (which flushes the list) breaks the join, and an
  // indented SUB-BULLET («  - …») still parses as its own bullet.
  let prevWasListLine = false;

  const flushList = () => {
    if (listItems.length === 0) return;
    blocks.push({ kind: 'list', items: listItems });
    listItems = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line) {
      flushList();
      prevWasListLine = false;
      continue;
    }

    const bulletMatch = line.match(/^[-*•]\s+(.*)$/);
    const numberedMatch = line.match(/^\d+[.)]\s+(.*)$/);
    if (bulletMatch || numberedMatch) {
      listItems.push((bulletMatch?.[1] || numberedMatch?.[1] || '').trim());
      prevWasListLine = true;
      continue;
    }

    // Indented continuation of the preceding bullet: join it (with a
    // space) instead of starting a new paragraph. Only while a list is
    // open and the previous line was a list line — never after a blank
    // line, a heading, or a paragraph. A line that looks like a heading
    // («  ## …») is not a continuation.
    if (
      prevWasListLine &&
      listItems.length > 0 &&
      /^[\t ]/.test(rawLine) &&
      !/^#{1,4}\s/.test(line)
    ) {
      listItems[listItems.length - 1] += ` ${line}`;
      continue;
    }
    prevWasListLine = false;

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
