import { ReactNode, useState } from 'react';
import { renderInlineMarkdown } from './MarkdownContent';

interface ReleaseNotesProps {
  body: string;
  compact?: boolean;
  // Cycle 14, 479 (variant V5): ALL earlier versions' bodies, newest
  // first, when the caller has them. Bullets repeating any of them
  // are dropped (see dropRepeatedFromPreviousVersion). Optional —
  // without it the notes render exactly as before. The caller that
  // has the list is the detail page's older-rows list; the latest
  // notes section and «ما الجديد» have no earlier bodies by design,
  // so the rule does not reach them (honest limit, BUILD-14 §11).
  previousBodies?: string[];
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
// (not observed in the five apps' releases). Exported for tests.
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
// Cycle 12, 464 (authoring convention, NOT a keyword pattern): raw
// crash vocabulary — «tombstone», «SIGSEGV», «ANR» — is written in
// Arabic in release notes («الأعطال الأصلية للنظام»، «تجمّد
// التطبيق»). A pattern would false-positive: the only live
// occurrences (Vibe v1.0.12/v1.0.11, RESEARCH-11 §أ-4) describe a
// diagnostic FEATURE's coverage — what crashes the app can diagnose
// — which is user-facing text, not an instruction. So no pattern
// here, by design; the convention lives in this comment for the
// authoring workflow.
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
// Cycle 10, R3: the FIRST alternative used to be bare (`/للمطور(ين)?/`)
// — it matched inside longer words («وللمطورين», «للمطورون»). It now
// carries the same Unicode-aware boundaries as the standalone
// alternative. NOTE (proved by test, not assumed): boundaries alone do
// NOT save «شكراً للمطورين» — «للمطورين» IS a whole word there, so
// the pattern still matches. A thanks heading is user-facing gratitude,
// not a dev section, so it is carved out separately (see
// THANKS_HEADING_PATTERN in filterDevBlocks below).
// Cycle 10, 453: two more headings open dev sections. «إصلاحات
// داخلية» as a PREFIX — it covers «إصلاحات داخلية (لا تغيير ظاهري
// مباشر)» (Vibe v1.0.13) and a bare «إصلاحات داخلية» alike. Plain
// «إصلاحات» is deliberately NOT here: the live survey (RESEARCH-10
// §أ-2/2) found it MIXED — user-visible fixes sit under it («بطاقة
// المراقبة تُمسح…»). And «اختبارات» opens one only as the EXACT
// heading (anchored ^…$): an «اختبارات جديدة…» BULLET is user text
// and is filtered on its own, and «ملاحظات» stays user-facing.
const DEV_HEADING_PATTERN =
  /(?<![\p{L}\p{N}])للمطور(ين)?(?![\p{L}\p{N}])|\bdevelopers?\b|(?<![\p{L}\p{N}])المطور(ين|ون)?(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])إصلاحات داخلية|^اختبارات$/iu;

// Cycle 10, R3: a heading that THANKS the developers («شكراً
// للمطورين», «Thanks to the developers») is user-facing gratitude, not
// a developer section — it must never open a dev section, even though
// it contains «للمطورين» / «developers» as whole words.
const THANKS_HEADING_PATTERN = /^\s*(شكر|thanks?\b)/iu;

// Cycle 10, 452: the Muslim Assistant release workflow prefixes every
// body with a machine-generated preamble (28/30 live MA releases,
// incl. the latest v1.4.1+326): a «📝 رسالة commit…» label + the raw
// commit line, a «🚀 Automated build from commit …» line, a «📦 APK
// Details:» label + its 4 build bullets (Build Number / Built at /
// Branch / Workflow Run), a «👇 xdelta updates…» line, and a literal
// «---» paragraph. No authoring convention can fix it — the workflow
// generates it. Strip it here, BEFORE filtering/truncation, so the
// build bullets never consume the 3-bullet compact budget (in «ما
// الجديد» they used to eat it whole: 0 user bullets visible). The
// labels are fixed strings the workflow emits, so literal matching is
// safe; the raw commit line is dropped as «the paragraph right after
// the 📝 label», whatever it says, and the build list as «the list
// right after the 📦 label». The xdelta SECTION itself («⚡ تحديث فائق
// السرعة عبر xdelta3…» — data saving, compatibility) is user-facing
// and stays. A standalone «---» paragraph is a leaked Markdown rule,
// never user content, and is dropped wherever it sits.
const MACHINE_PREAMBLE_LABELS = [
  '📝 رسالة commit التي بُني منها هذا التحديث:',
  '📦 APK Details:',
  '👇 xdelta updates are generated from this release.',
];
const MACHINE_BUILD_LINE_PREFIX = '🚀 Automated build from commit';

export function stripMachinePreamble(blocks: NoteBlock[]): NoteBlock[] {
  const out: NoteBlock[] = [];
  let dropNextParagraph = false;
  let dropNextList = false;
  for (const block of blocks) {
    if (block.kind === 'paragraph') {
      const text = block.text.trim();
      if (text === '---') {
        dropNextParagraph = false;
        dropNextList = false;
        continue;
      }
      if (dropNextParagraph) {
        // The raw commit line right after the 📝 label.
        dropNextParagraph = false;
        dropNextList = false;
        continue;
      }
      dropNextList = false;
      if (MACHINE_PREAMBLE_LABELS.includes(text)) {
        if (text.startsWith('📝')) {
          dropNextParagraph = true;
        } else if (text.startsWith('📦')) {
          dropNextList = true;
        }
        continue;
      }
      if (text.startsWith(MACHINE_BUILD_LINE_PREFIX)) {
        continue;
      }
      out.push(block);
      continue;
    }
    if (block.kind === 'list' && dropNextList) {
      // The build-details list right after the 📦 label.
      dropNextList = false;
      dropNextParagraph = false;
      continue;
    }
    dropNextParagraph = false;
    dropNextList = false;
    out.push(block);
  }
  return out;
}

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
  // Cycle 10, R4/O2: the English word «database» is a token too (next
  // to a marker verb — «Run / Apply / Deploy the migration» and
  // «Deploy the database migration» drop, a bare «our database» does
  // not). Without it, English dev text had no database token at all.
  /\bdatabase\b/i,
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
// Cycle 10, R1/R2: three noun/present forms CONTAIN a verb without
// being an instruction — «مشغل» (player/operator), «تنفذ» (it/you
// execute, present tense), «منفذ» (port/outlet) — so «مشغل الموسيقى
// عبر Supabase» and «تنفذ الخطة عبر Supabase» used to drop user text.
// They are scrubbed out before the verb test (only those exact words;
// a «و»/«س»-prefixed true verb such as «ونفّذ» is NOT scrubbed).
const DEV_VERB_EXCEPTION_PATTERN = /مشغل|تنفذ|منفذ/g;
// Cycle 13, 6d: «حذف» is NOT a bare dev verb — it joins the
// marker test only as the direct object «حذف قاعدة البيانات»
// (see DEV_DELETE_DATABASE_PATTERN below). Decided, not
// overlooked: deleting a database is a destructive dev/ops action,
// not a user-visible change. But a bare «حذف» next to a database
// token over-fires: Sibaq v1.5.2's «استبعاد وحذف اسم «مؤيد عبدو»
// من الصدارة… مع إضافة سكريبت الحذف المباشر لقاعدة البيانات»
// is a USER-visible change (a name removed from the leaderboard)
// whose database mention is the mechanism, not the object of the
// deletion — it must stay. So «حذف» alone never drops:
// «حذف الإعلانات من التطبيق» / «حذف صورك» have no dev token, and
// «حذف … لقاعدة البيانات» (script for the database) has no direct
// object. Only «حذف قاعدة البيانات» — the database itself deleted
// — drops.
const DEV_VERB_PATTERN = /نفذ|شغل|طبق|انقل/i;
// Cycle 13, 6d: deletion with the database as its DIRECT object —
// «قام بحذف قاعدة البيانات», «يحذف قاعدة البيانات». The exact
// phrase «قاعدة البيانات» (WITH the «ال», as in the token list)
// must follow «حذف» directly: «حذف قاعدة بياناتك» (no «ال») and
// «الحذف المباشر لقاعدة البيانات» (an adjective intervenes) do
// not match.
const DEV_DELETE_DATABASE_PATTERN = /حذف\s+قاعدة\s+البيانات/;
// «رحل» (bare + past suffixes) is a GENERAL marker: its
// lexical meaning IS migration, so «رحلت قاعدة البيانات» is a dev
// action. Bare imperative «قم» is a GENERAL marker too (cycle 9):
// «قم بترحيل الملفات» drops, «قم بنقل الملفات» stays (marker
// alone). «قم» PAST forms are NOT in this pattern — see
// QAM_PAST_PATTERN below (cycle 11 fix round).
const DEV_SHORT_VERB_PATTERN =
  /(?<![\p{L}\p{N}])قم(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])رحل(ت|نا|وا|تم|تن|تما|ا|تا)?(?![\p{L}\p{N}])/u;
// Cycle 13, 6c: the dual forms join the suffix group — «رحلا»
// (رحل + ا) and «رحلتا» (رحل + تا). The lookahead still blocks
// «رحلات» (a letter follows the suffix) and «رحلتنا».
// Cycle 10, O1: the «رحل» alternative used to require a word boundary
// right after «رحل», so the suffixed past forms escaped — «رحّلت»
// (→ «رحلت» after tashkeel stripping) carried the ت suffix and
// leaked. The optional suffix group covers «رحّلت» / «رحّلتُ» /
// «رحّلنا» / «رحّلوا» / «رحلتم» / «رحلتن» / «رحلتما» while the
// lookarounds still block «المرحلة» / «مرحّل» (letter before «رحل»)
// and «رحلتنا» (a letter after the suffix).
// Cycle 11, N1 (first build): «قم» carried the SAME suffix group as
// «رحل», so past first-person «قمت/قمنا/قمتم/قمتن/قمتما» forms
// dropped next to ANY token. That broke the filter in both
// directions at once (QA-11 F1/F2): «قمنا بـ» is narrative past —
// the standard Arabic changelog voice («قمنا بإضافة…»، «قمنا
// بتحسين…») — not an imperative, so it dropped user text next to
// Supabase / «قاعدة البيانات», and the suffix group on the «قم»
// stem missed the 3rd-person «قام» paradigm entirely.
// Cycle 11, fix round (QA-11 §1.4): the marker test is SPLIT.
// «قم» past forms count as a marker ONLY next to a ترحيل/migration
// token (the N1 target itself) — «قمت بترحيل الملفات» drops, but
// «قمنا بتحديث قاعدة البيانات» and «قمنا بإضافة أوضاع عبر Supabase»
// stay. The past paradigm is modelled with BOTH stems: «قم» for
// 1st/2nd person (قمت/قمنا/قمتم/قمتن/قمتما/قموا) and «قام» for 3rd
// person (قام/قامت/قاموا/قاما). Cycle 13, 6c closed the documented
// dual gap: «قمتا» and «قامتا» now join (as do «رحلا»/«رحلتا» in
// DEV_SHORT_VERB_PATTERN above).
const QAM_PAST_PATTERN =
  /(?<![\p{L}\p{N}])(قم(ت|نا|وا|تم|تن|تما|تا)|قام(ت|وا|ا|تا)?)(?![\p{L}\p{N}])/u;
// The tokens a «قم» past form may sit next to and still count as a
// marker: «ترحيل» / «migration» only (QA-11 §1.4 step 1). Supabase /
// SQL / database / «قاعدة البيانات» are NOT here — next to those, a
// «قم» past form is narration.
const MIGRATION_TOKEN_PATTERN = /ترحيل|migration/i;
// Cycle 11 fix round, O3-first (QA-11 §1.4 step 2): a user-count /
// user-thing migration NEVER drops, whatever the marker — «قمنا
// بترحيل 22 صورة من هاتفك القديم», «قمت بترحيل 22 صورة», «قمنا
// بترحيل 5 صور», «قمنا بترحيل صورك القديمة», «قمنا بترحيل مكتبة
// الموسيقى». Checked in isDevFacingText BEFORE the marker test (and
// before the ترحيل-only context branch). The classes are: (a) a
// number + a user-content unit («22 صورة», «5 صور», «22 ملفاً»);
// (b) a second-person possessive user thing («صورك», «ملفاتك»,
// «مكتبتك» — the ـك marks the thing as the USER's own); (c) the
// music library by name («مكتبة الموسيقى»). A bare definite
// «الملفات» is NOT in the carve-out — «قمت بترحيل الملفات» still
// drops (the N1 target).
// Cycle 11, fix round 2 (QA-11-FIXROUND D1/D2): class (b) was a
// CLOSED 8-noun wordlist, so any other user-content noun with a
// 2nd-person possessive dropped — «بياناتك», «إعداداتك», «جهات
// اتصالك», «رسائلك», «سجلاتك» all dropped although all five STAYED
// in cycle 10 (open regressions). The rule is now the SUFFIX, as
// BUILD-11 stated it: any word ending in a 2nd-person possessive
// suffix (ـك/ـكم/ـكما/ـكن) in the migrated-thing noun phrase after
// «ترحيل» — with 0–3 words allowed before it for multi-word nouns
// («جهات اتصالك», «بيانات جهات اتصالك»). Cycle 12: the suffix rule
// lives in hasUserPossessiveThing below, not in a regex — a fused
// preposition+pronoun («إليك/منك/لك…») is a destination, not the
// thing, partitive «من» («نسخة من ملفاتك») does not block the
// rescue, and «بك» after «الخاص/الخاصة» is "your own".
const USER_MIGRATION_CARVE_OUT_PATTERNS: RegExp[] = [
  // Cycle 13, 6b: English units too — «ترحيل 22 photos» is user
  // text exactly like «ترحيل 22 صورة».
  /ترحيل\s+[\d٠-٩]+\s*(صورة|صور|ملف|ملفات|أغنية|أغاني|أغان|photo|photos|file|files|image|images|video|videos|song|songs|contact|contacts|message|messages|note|notes|app|apps)/i,
  /ترحيل\s+مكتبة\s+الموسيقى/,
  // Cycle 13, 6b: the count in words — «ترحيل عشرين صورة».
  /ترحيل\s+(واحد|اثنان|اثنين|ثلاثة|ثلاث|أربعة|أربع|خمسة|خمس|ستة|ست|سبعة|سبع|ثمانية|ثمان|تسعة|تسع|عشرة|عشر|عشرون|عشرين|ثلاثون|ثلاثين|أربعون|أربعين|خمسون|خمسين|ستون|ستين|سبعون|سبعين|ثمانون|ثمانين|تسعون|تسعين|مئة|مائة|ألف|مليون)\s*(صورة|صور|ملف|ملفات|أغنية|أغاني|أغان)/,
];

// Cycle 12 (QA-11-FIXROUND2 §1.4/§2.2/§5): class (b) above used to be
// a single regex — any word ending in a 2nd-person possessive suffix
// (ـك/ـكم/ـكما/ـكن) after «ترحيل» rescued the bullet. It had three
// holes, all fixed by the tokenised scan in hasUserPossessiveThing
// below (a regex cannot express "stop at a preposition, unless
// partitive" readably):
// (1) FUSED preposition+pronoun («إليك/منك/لك/معك/بك/فيك/عليك/عنك»
//     + plurals) ends in the same suffix but is a DESTINATION/SOURCE
//     phrase, not the migrated thing — «قمت بترحيل الملفات إليك»
//     and «قام بترحيل قاعدة البيانات إليك» were rescued although the
//     thing migrated is «الملفات» / «قاعدة البيانات» (dev text).
//     A fused form never rescues — EXCEPT «بـ+pronoun» after
//     «الخاص/الخاصة» («بيانات المستخدم الخاصة بك» = "your own data",
//     the standard «your own» construction, not a destination).
// (2) PARTITIVE «من» («نسخة/جزء/بعض من ملفاتك» = a copy OF your
//     files): the preposition guard treated it as source-«من» and
//     dropped user text. «من» after a partitive noun (with at most
//     one adjective between, «نسخة احتياطية من بياناتك») does not
//     block the rescue.
// (3) The 0–2-word gap: «بيانات المستخدم الخاصة بك» has THREE words
//     before the possessive, so it dropped. The gap is now 0–3 words
//     (the possessive is the 1st–4th token after «ترحيل»).
// The guards that must NOT regress: «قمت بترحيل الملفات إلى هاتفك»
// and «قمت بترحيل files من هاتفك» still drop (a preposition before
// the possessive blocks the rescue), and «قمت بترحيل الصور من
// ألبومك» still drops (source-«من», no partitive noun before it).
const SECOND_PERSON_SUFFIX = /(?:كم|كما|كن|ك)$/u;
const FUSED_PREPOSITION_FORMS = new Set<string>(
  ['إلي', 'من', 'ل', 'مع', 'ب', 'في', 'علي', 'عن'].flatMap((stem) =>
    ['ك', 'كم', 'كما', 'كن'].map((suffix) => stem + suffix)
  )
);
// Cycle 13, 6a: first-person possessive suffixes (ـي «my», ـنا
// «our») — «ملفاتي/ملفاتنا/صورنا» are user text exactly like
// «ملفاتك». Two guards, because ـي is also the nisba (adjective)
// suffix: (1) a fused 1st-person preposition+pronoun («إليّ/مني/
// لي/معي/بي/عليّ/عني» + plurals) is a destination/source phrase,
// not the thing — it never rescues (same rule as 2nd person);
// (2) a token ending in ـي/ـنا rescues only when it does NOT
// start with «ال» — a noun with a possessive suffix never carries
// the definite article, while nisba adjectives in this position
// almost always do («النسخ الاحتياطي», «التخزين السحابي»).
// Notes: «فيّ» strips to «في», so the preposition branch above
// catches it before this branch; «إليّ» strips to «إلي», so that
// collapsed form is listed explicitly.
const FIRST_PERSON_SUFFIX = /(?:نا|ي)$/u;
const FUSED_FIRST_PERSON_FORMS = new Set<string>([
  'إلي',
  'مني',
  'لي',
  'معي',
  'بي',
  'علي',
  'عني',
  'إلينا',
  'منا',
  'لنا',
  'معنا',
  'بنا',
  'فينا',
  'علينا',
  'عنا',
]);
const B_PRONOUN_FORMS = new Set(['بك', 'بكم', 'بكما', 'بكن', 'بي', 'بنا']);
const KHASS_WORDS = new Set(['الخاص', 'الخاصة', 'خاص', 'خاصة']);
const PARTITIVE_NOUNS = new Set(['نسخة', 'نسخ', 'جزء', 'أجزاء', 'بعض']);
const CARVE_OUT_PREPOSITIONS = new Set([
  'من',
  'إلى',
  'الى',
  'في',
  'على',
  'مع',
  'عن',
  'لدى',
  'عند',
  'نحو',
  'عبر',
  'قبل',
  'بعد',
  'تحت',
  'فوق',
  'بين',
  'حول',
  'ضد',
  'داخل',
  'خارج',
  'منذ',
  'حتى',
]);

function stripTokenPunctuation(token: string): string {
  return token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

// Cycle 14, 6a (RESEARCH-14 §3): the first-person rescue above
// has one hole — the nisba (adjective) suffix ـي is the same
// letter as the possessive suffix, so a BARE nisba adjective with
// no «ال» («احتياطي», «تلقائي», «يدوي») rescued wrongly: «قام
// بترحيل احتياطي لقاعدة البيانات» stayed. The rescue now
// requires the token's STEM (token minus the possessive suffix,
// with the ة/ت spelling variant normalized) to be a known
// user-thing stem. «ملفاتي» → «ملفات» ✓, «نسختي» → «نسخت» →
// «نسخة» ✓, «احتياطي» → «احتياط» ✗. Second-person branch
// untouched — nisba is «ي» only, so it cannot collide there.
// Trade-off (documented): a user thing outside this list will not
// be rescued until its stem is added — safer than rescuing every
// bare nisba.
const USER_THING_STEMS = new Set([
  'ملف',
  'ملفات',
  'صورة',
  'صور',
  'بيانات',
  'إعدادات',
  'اعدادات',
  'محادثة',
  'محادثات',
  'نسخة',
  'نسخ',
  'نسخت',
  'قائمة',
  'قوائم',
  'قائمت',
  'رسالة',
  'رسائل',
  'جهة',
  'جهات',
  'موسيقى',
  'موسيقا',
  'سجل',
  'نغمة',
  'نغمات',
  'حساب',
  'حسابات',
  'تطبيق',
  'تطبيقات',
  'مفضلة',
  'مفضلات',
  'إشارة',
  'إشارات',
  'خطة',
  'خطط',
  // Cycle 15, 484 (follow-up of 6a): 31 more user-thing stems a
  // «ترحيل X» bullet could carry in the five remaining apps — media
  // (AW Player) + personal data (phone-agent). Islamic-content stems
  // (آية/سورة/دعاء/حديث/درس) are NOT added: their apps left the
  // showcase in item 482; re-add them only if Rafeeq is ever listed.
  // Noted trade-off (accepted): «صوت»/«مكتبة» have nisba-adjective
  // readings — same class as existing stems, and in a «قمنا
  // بترحيل…» bullet the possessive reading dominates.
  'أغنية',
  'أغنيات',
  'أغاني',
  'دردشة',
  'دردشات',
  'فيديو',
  'فيديوهات',
  'مقطع',
  'مقاطع',
  'تسجيل',
  'تسجيلات',
  'صوت',
  'أصوات',
  'تنزيل',
  'تنزيلات',
  'مكتبة',
  'مكتبات',
  'مجلد',
  'مجلدات',
  'ملاحظة',
  'ملاحظات',
  'تذكير',
  'تذكيرات',
  'مهمة',
  'مهام',
  'إشعار',
  'إشعارات',
  'خلفية',
  'خلفيات',
  'كتاب',
  'كتب',
  // Cycle 16, 486: 4 more user-thing stems — «فيلم»/«أفلام» (AW
  // Player) + «مشروع»/«مشاريع» (Vibe Coding). 65 → 69 stems.
  'فيلم',
  'أفلام',
  'مشروع',
  'مشاريع',
  // Cycle 17, 492 (RESEARCH-16 §5, follow-up of 484/486): 31 more
  // user-thing stems a «ترحيل X» bullet could carry in the five
  // remaining apps — market + crash-diagnoser + phone-agent + Vibe +
  // AW Player. 69 → 100 stems. Deliberately NOT added: «عطل»/
  // «أعطال» (a fault is not a user possession; crash-log migration
  // is already rescued by «سجل») and «مرور»/«اتصال» as bare stems
  // (item 493 — far too broad). Noted trade-off (accepted, same
  // class as «صوت»/«مكتبة» in 484): «تقويم»/«نموذج»/«منتج» have
  // nisba-adjective readings — in a «قمنا بترحيل…» bullet the
  // possessive reading dominates.
  'منتج',
  'منتجات',
  'طلب',
  'طلبات',
  'متجر',
  'متاجر',
  'دكان',
  'دكاكين',
  'عنوان',
  'عناوين',
  'سلة',
  'تقرير',
  'تقارير',
  'مكالمة',
  'مكالمات',
  'منبه',
  'منبهات',
  'تقويم',
  'تقاويم',
  'اختصار',
  'اختصارات',
  'كود',
  'أكواد',
  'صفحة',
  'صفحات',
  'نموذج',
  'نماذج',
  'بودكاست',
  'بودكاستات',
  'قناة',
  'قنوات',
]);

// Cycle 34, 493 (RESEARCH-16 §5): two-word user things — «كلمة
// مرور» and «جهة اتصال». The possessive falls on the SECOND word
// («مروري»/«اتصالي»), so the single-token stem allowlist above
// never matches them, and the bare stems «مرور»/«اتصال» must NOT
// be added (492: «اتصالي» alone is a connectivity adjective, not
// a possession). Rescue only as a PHRASE: the possessive second
// word immediately preceded by its first word (singular + plural
// first words). Second-person forms need nothing here: «كلمة
// مرورك» already rescues via the suffix branch in
// hasUserPossessiveThing (any token ending in ـك rescues), so the
// table lists first-person forms only («مروري»/«مرورنا»,
// «اتصالي»/«اتصالنا»).
const TWO_WORD_USER_THINGS = new Map<string, Set<string>>([
  ['كلمة', new Set(['مروري', 'مرورنا'])],
  ['كلمات', new Set(['مروري', 'مرورنا'])],
  ['جهة', new Set(['اتصالي', 'اتصالنا'])],
  ['جهات', new Set(['اتصالي', 'اتصالنا'])],
]);

function stemIsUserThing(token: string): boolean {
  // The caller guarantees a possessive ـي or ـنا suffix; strip it,
  // then allow the ة/ت spelling variant («نسختي» → «نسخت»).
  let stem = token;
  if (stem.endsWith('نا')) stem = stem.slice(0, -2);
  else if (stem.endsWith('ي')) stem = stem.slice(0, -1);
  if (USER_THING_STEMS.has(stem)) return true;
  if (stem.endsWith('ت') && USER_THING_STEMS.has(stem.slice(0, -1) + 'ة')) {
    return true;
  }
  return false;
}

// Class (b) of the user-migration carve-out, as a scan: is the
// migrated thing (within 0–3 words after «ترحيل») a user thing
// marked by a 2nd-person possessive suffix (cycle 11/12) or a
// 1st-person one (cycle 13, 6a: ـي/ـنا)? See the comment above.
export function hasUserPossessiveThing(normalized: string): boolean {
  const start = normalized.indexOf('ترحيل');
  if (start === -1) return false;
  const tokens = normalized
    .slice(start + 'ترحيل'.length)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4)
    .map(stripTokenPunctuation);
  let sawPartitive = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (PARTITIVE_NOUNS.has(token)) {
      sawPartitive = true;
      continue;
    }
    if (CARVE_OUT_PREPOSITIONS.has(token)) {
      // Partitive «من» («نسخة من ملفاتك») lets the scan continue;
      // any other preposition — or source-«من» — ends it: the
      // possessive after it is a destination/source, not the thing.
      if (token === 'من' && sawPartitive) {
        sawPartitive = false;
        continue;
      }
      return false;
    }
    if (!SECOND_PERSON_SUFFIX.test(token)) {
      // Cycle 13, 6a: first-person possessive (ـي/ـنا) — «ملفاتي»,
      // «ملفاتنا», «صورنا». Same destination rule as 2nd person
      // (a fused preposition never rescues), plus the no-«ال»
      // guard against nisba adjectives («الاحتياطي»). A token that
      // fails the guard is skipped, not fatal — the scan continues.
      // Cycle 14, 6a: the no-«ال» guard alone is not enough — a
      // BARE nisba («احتياطي», «تلقائي») has no «ال» either. The
      // rescue additionally requires a known user-thing stem
      // (see stemIsUserThing above).
      if (
        FIRST_PERSON_SUFFIX.test(token) &&
        !token.startsWith('ال')
      ) {
        if (FUSED_FIRST_PERSON_FORMS.has(token)) {
          // «بـ+pronoun» after «الخاص/الخاصة» is "your own", not a
          // destination — the same exception as 2nd person. This
          // check runs BEFORE the stem allowlist: a fused pronoun
          // («بي») is not a user thing, so the stem test would
          // wrongly reject the «الخاصة بي» construction.
          if (
            B_PRONOUN_FORMS.has(token) &&
            i > 0 &&
            KHASS_WORDS.has(tokens[i - 1])
          ) {
            return true;
          }
          return false;
        }
        // Cycle 34, 493: two-word user things («كلمة مرور»,
        // «جهة اتصال») — the possessive falls on the SECOND word,
        // so the stem allowlist below never matches («مروري» →
        // «مرور», not a stem, by design — 492). Rescue only as a
        // PHRASE: the possessive second word immediately preceded
        // by its first word. Checked BEFORE the stem allowlist,
        // which would wrongly reject the second word.
        if (i > 0 && TWO_WORD_USER_THINGS.get(tokens[i - 1])?.has(token)) {
          return true;
        }
        // Cycle 14, 6a: the stem allowlist (see stemIsUserThing
        // above) — a bare nisba («احتياطي») has no «ال» either, so
        // the no-«ال» guard alone cannot tell it from a possessive.
        if (!stemIsUserThing(token)) {
          continue;
        }
        return true;
      }
      continue;
    }
    if (FUSED_PREPOSITION_FORMS.has(token)) {
      // «بك» after «الخاص/الخاصة» is "your own", not a destination.
      if (B_PRONOUN_FORMS.has(token) && i > 0 && KHASS_WORDS.has(tokens[i - 1])) {
        return true;
      }
      return false;
    }
    return true;
  }
  return false;
}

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
  // Cycle 10, O2/R4: the English migration verbs — «Run / Apply /
  // Deploy / Execute the migration» used to leak (only ship/harden/
  // deprecat… were listed). «Update» is deliberately NOT here: it
  // would also match user text such as «the migration update is
  // ready», so «Update the database schema before release» remains a
  // documented leak with zero live occurrences (see BUILD-10).
  /\b(run|apply|deploy|execute)\b/i,
  // Cycle 12, 465: sentence-initial imperative «update» — «Update
  // the database schema before release» leaked by design (O2/R4 kept
  // «update» out because it would also match «the migration update
  // is ready»). Anchored to the START of the bullet/paragraph, it
  // matches the imperative only, never the noun mid-sentence — so
  // «the migration update is ready» still stays. Zero live
  // occurrences in the 166 swept releases (RESEARCH-11 B6); the
  // marker is narrow by construction, not by luck.
  /^\s*update\b/i,
];

// Context markers scoped to «ترحيل» only (cycle 9, N5): the exact
// phrase «قاعدة البيانات» (WITH the «ال» — «ترحيل قاعدة بياناتك»,
// no «ال», stays) and a numbered schema migration («ترحيل 22←23» —
// the digit is the schema version, dev vocabulary). Together they
// catch the two Vibe v1.0.12 leaks, which carry no imperative verb.
// Cycle 10, O3: the number rule used to be bare (`/ترحيل\s*\d/`) and
// dropped ordinary user counts — «ترحيل 22 صورة من هاتفك القديم»,
// «ترحيل 5 صور». A number now counts only as a SCHEMA range: an
// arrow right after it («ترحيل 22←23», «ترحيل 22 → 23», «ترحيل 22
// -> 23»), «الإصدار» after it, or «إلى» + a version / «الإصدار»
// («ترحيل 23 إلى 24», «ترحيل 22 إلى الإصدار الجديد»). A count of
// user things («ترحيل 22 صورة», «ترحيل 5 صور», «ترحيل 22 صورة إلى
// هاتفك») stays.
const DEV_MIGRATION_CONTEXT_PATTERNS: RegExp[] = [
  /قاعدة البيانات/,
  // Fix round 2 (QA-11-FIXROUND D2): the digit class takes
  // Arabic-Indic digits too (`[\d٠-٩]`) — «ترحيل ٢٢←٢٣» is a schema
  // range just like «ترحيل 22←23» and still drops.
  /ترحيل\s*[\d٠-٩]+\s*(←|→|->|الإصدار|إلى\s*(الإصدار|[\d٠-٩]))/,
];

function hasDevInstructionMarker(normalized: string): boolean {
  // Cycle 10, R1/R2: scrub the three noun/present forms that contain
  // a verb without being an instruction before testing the verbs.
  if (
    DEV_VERB_PATTERN.test(normalized.replace(DEV_VERB_EXCEPTION_PATTERN, ''))
  )
    return true;
  if (DEV_SHORT_VERB_PATTERN.test(normalized)) return true;
  // Cycle 13, 6d: deleting the database itself (direct object).
  if (DEV_DELETE_DATABASE_PATTERN.test(normalized)) return true;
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
  // Cycle 12, 467: a dependency/CI/workflow upgrade bullet drops
  // when it has BOTH an upgrade marker and an upgrade token — the
  // bare «ترقية» in the v1.0.14 boot-crash fix has no upgrade token
  // and stays (see isDependencyUpgradeText above). This runs BEFORE
  // the dev-token gate below: upgrade bullets carry none of the
  // migration/SQL/Supabase tokens, so the gate would return false
  // before ever reaching them.
  if (isDependencyUpgradeText(text)) {
    return true;
  }
  // Cycle 14, 477: AW cleanup bullets — same placement reason as
  // 467 above (no Arabic dev token, so the gate below would return
  // false before ever reaching them).
  if (isCleanupDevText(text)) {
    return true;
  }
  // Cycle 14, 478: a pure unit-test announcement («اختبارات وحدة
  // …» with no colon) is dev-facing by itself — no user-visible
  // change is announced. Start-anchored, and the no-colon guard is
  // load-bearing: AW v1.0.13 «اختبارات وحدة حقيقية تثبّت ثلاثة
  // مسارات كانت بلا تغطية: …» enumerates user-visible behaviours
  // after its colon and stays. Same placement reason as 467/477.
  if (UNIT_TEST_ANNOUNCEMENT_PATTERN.test(text)) {
    return true;
  }
  // Cycle 13, 472: English dev bullets carry no Arabic dev token,
  // so the gate below would return false before ever reaching
  // them — same placement reason as 467 above.
  if (isEnglishDevText(text)) {
    return true;
  }
  if (!DEV_TOKEN_PATTERNS.some((re) => re.test(normalized))) {
    return false;
  }
  // Cycle 11 fix round: the O3 user-count / user-thing carve-out runs
  // BEFORE the marker test — a user migration never drops, whatever
  // the marker («قمنا بترحيل 22 صورة…», «قمنا بترحيل صورك القديمة»,
  // «قمنا بترحيل مكتبة الموسيقى»).
  if (
    USER_MIGRATION_CARVE_OUT_PATTERNS.some((re) => re.test(normalized)) ||
    hasUserPossessiveThing(normalized)
  ) {
    return false;
  }
  if (hasDevInstructionMarker(normalized)) {
    return true;
  }
  // Cycle 11 fix round: «قم» past forms are a marker ONLY next to a
  // ترحيل/migration token — «قمت بترحيل الملفات» drops, «قاموا
  // بترحيل الملفات» drops, but «قمنا بتحديث قاعدة البيانات» and
  // «قمنا بإضافة أوضاع عبر Supabase» stay (no migration token).
  if (
    MIGRATION_TOKEN_PATTERN.test(normalized) &&
    QAM_PAST_PATTERN.test(normalized)
  ) {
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

// Cycle 12, 460 (HIGH — RESEARCH-11 §أ-2/B1): AW bodies are
// CUMULATIVE — v1.0.12 carries five sections («ما الجديد في v1.0.12»
// 11 bullets + «ما الجديد في v1.0.11» 8 + «جديد في v1.0.10» 12 +
// «جديد في v1.0.9» 4 + «جديد في v1.0.8» 7 = 42), and 31 of those
// bullets are verbatim repeats of older versions' notes. The detail
// page showed 42 bullets for one release and «عرض الكامل (+39)»
// counted repeats. A release body announces ONE release (Keep a
// Changelog: the cumulative record is CHANGELOG.md, not the release
// body), so only the NEWEST version section is displayed — every
// later version-headed section is dropped wholesale, before the dev
// filter and before truncation, so neither the list nor the «+N»
// counter ever sees the repeats. A heading counts as a version
// section only when it names a version («جديد» / «تغييرات» /
// «What's new» + vX.Y[.Z], cycle 14, 475); a generic «ما الجديد» /
// «الجديد في هذا الإصدار» (no version number) is kept. The newest section is picked by VERSION NUMBER, not by
// position, so the rule holds whether the body lists newest-first
// (all four live AW bodies) or oldest-first; on a tie the first
// section wins. Non-version sections are never dropped by this step.
// Proven by the sweep qa/sweep12-460.ts on the frozen corpus
// (qa/corpus/rel12-*.json, 170 releases): v1.0.12 42→11, v1.0.11
// 31→8, v1.0.10 23→12, v1.0.9 11→4, every other body unchanged.
const VERSION_NUMBER_IN_HEADING = /v?(\d+)\.(\d+)(?:\.(\d+))?/;

function versionFromHeading(text: string): number[] | null {
  // Cycle 14, 475 (RESEARCH-14 §4): the word gate grows from
  // «جديد» only to «جديد» / «تغييرات» / «What's new» — the two
  // heading wordings a cumulative body could use instead of «جديد».
  // Zero live occurrences of either in 171 releases, so this is
  // preventive, like cycle 13's reading of the item. Deliberately
  // NOT generalized to bare `## vX` or app-name headings: measured
  // −24 genuine bullets (crash-diagnoser v1.0.7/8/9 — the title
  // heading ties with «ما الجديد» and first-wins keeps the
  // title-only section). And the word gate itself is the guard
  // against the xdelta trap: `### ⚡ تحديث فائق السرعة عبر xdelta3`
  // carries a digit that is xdelta's version, not the app's — a
  // "any version number in any heading" rule would misread it.
  if (!/جديد|تغييرات|what's new/i.test(text)) return null;
  const m = text.match(VERSION_NUMBER_IN_HEADING);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}

function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

export function dropOlderVersionSections(blocks: NoteBlock[]): NoteBlock[] {
  // Split into sections: a heading opens one; leading blocks before
  // the first heading form the opening section.
  const sections: NoteBlock[][] = [];
  let current: NoteBlock[] = [];
  for (const block of blocks) {
    if (block.kind === 'heading' && current.length > 0) {
      sections.push(current);
      current = [];
    }
    current.push(block);
  }
  if (current.length > 0) {
    sections.push(current);
  }
  const versions = sections.map((section) =>
    section.length > 0 && section[0].kind === 'heading'
      ? versionFromHeading(stripTashkeel(section[0].text))
      : null
  );
  let newestIndex = -1;
  for (let i = 0; i < sections.length; i++) {
    const v = versions[i];
    if (v === null) continue;
    if (
      newestIndex === -1 ||
      compareVersions(v, versions[newestIndex] as number[]) > 0
    ) {
      newestIndex = i;
    }
  }
  if (newestIndex === -1) return blocks;
  const kept: NoteBlock[] = [];
  for (let i = 0; i < sections.length; i++) {
    if (versions[i] !== null && i !== newestIndex) continue;
    kept.push(...sections[i]);
  }
  return kept;
}

// Cycle 12, 466 + 468 (RESEARCH-12 B1/B3): STANDING BOILERPLATE —
// text that is identical in release after release, so it is not a
// change in any of them. A release body announces ONE release; the
// app's standing description, its install instructions, its
// permission notes and its status lines belong on the detail page
// once, not in every body. The filter sees one body at a time, so
// this is a literal list (same mechanism as the machine-preamble
// labels above): fixed strings the workflows emit, matched on
// distinctive prefixes so trailing wording may vary. Proven by the
// sweep qa/sweep12-diff.ts on the frozen corpus (170 releases):
// Sadiq v1.4.17 15→8, v1.4.15 →10, v1.4.14 →8; phone-agent standing
// paragraphs drop in every body that carries them; Sibaq's
// question-bank line drops in v1.0.10–16.
// 466 — Sadiq's fixed 7-bullet template (5 standing features +
// deep-link scheme + SHA-256 fingerprint; «تذكيرات محلية» ×21,
// fingerprint ×20, scheme ×20 across 22 releases). The fingerprint
// is a verification datum, not a change — it belongs on the detail
// page once (follow-up in BUILD-12), not repeated 20 times.
// 468 — phone-agent: the WorkManager permissions paragraph (×6
// consecutive releases), the «البصمة:» block («سيطبعها سجل البناء»
// ×15), the install paragraph (×12 new wording + ×9 old wording),
// and Sibaq's «بنك الأسئلة ما زال 1000 سؤال فريد» line (×7).
// Deliberately NOT here: Sadiq's Android-Auto / lock-screen notes
// (repeated in v1.4.15 + v1.4.17 only — a two-version repeat, not
// standing template) and Sibaq's «الحفاظ الكامل على كل مميزات…»
// bullets (each names a different previous version). Those need the
// general cross-version rule (previous body as input), which does
// not fit this single-body filter — see BUILD-12.
const STANDING_BOILERPLATE_PATTERNS: RegExp[] = [
  // 466 — Sadiq template. Cycle 13, 7b (QA-12 O1): the first three
  // prefixes used to be bare, so a genuine new feature starting
  // with the template's own opening words would drop. Each now
  // requires the template's full distinctive continuation, the way
  // «فحص التحديث» was tightened in cycle 12. The «مصحف» pattern
  // covers both live wordings («…، تفسير، حفظ، وتتبع الختمة.» ×16
  // and «…، تفسير، وتتبع الختمة.» ×5); the «مخطط» pattern requires
  // the «(يفتح التطبيق من زر …)» continuation (×20, one wording);
  // the «بصمة» pattern requires a colon-separated hex fingerprint
  // (×20, one value) — so «بصمة SHA-256 للشهادة: تحقق الآن من داخل
  // التطبيق» stays.
  /^مصحف متكامل على الويب: قراءة بالرسم العثماني، تلاوة القراء، تفسير، (حفظ، )?وتتبع الختمة\./,
  /^فحص التحديث داخل التطبيق: بطاقة عند فتح التطبيق عند وجود تحديث جديد/,
  /^تمييز أصفر شفاف للآية الحالية مباشرة على صفحة المصحف يواكب الصوت وانتقال الصفحات\.?$/,
  /^قائمة خيارات شبكية مدمجة ومنظمة لشاشات الهواتف\.?$/,
  /^تذكيرات محلية بإشعارات أندرويد\.?$/,
  /^مخطط الرابط المخصص: sadiqalmuslim \(يفتح التطبيق من زر «افتح التطبيق» في المعرض\)/,
  /^بصمة SHA-256 للشهادة: [0-9A-F]{2}(?::[0-9A-F]{2})+/,
  // 468 — phone-agent standing paragraphs (single lines in the
  // bodies; the fingerprint block is a «البصمة:» paragraph plus two
  // «SHA-…: سيطبعها سجل البناء» bullets).
  /^ملاحظة عن الأذونات: مكتبة WorkManager/,
  /^للتثبيت: حمل app-release\.apk/,
  /^البصمة:$/,
  /SHA-\d+: سيطبعها سجل البناء/,
  // 468 — Sibaq question-bank status line (a bullet, v1.5.10–16).
  /^بنك الأسئلة ما زال [\d٠-٩]+ سؤال فريد/,
  // Cycle 13 (found while verifying the CRLF check): the old/mid
  // install wordings are TWO lines — the filter dropped the first
  // («للتثبيت: حمل…») and left the tail «يفضل إزالة النسخة السابقة
  // أولا/أولاً ثم تثبيت هذه النسخة.» visible in 11 bodies
  // (v1.0.3–v1.0.13). After tashkeel stripping «أولاً» → «أولا»,
  // so one anchored pattern covers both wordings.
  /^يفضل إزالة النسخة السابقة أولا ثم تثبيت هذه النسخة\.?$/,
];

export function isStandingBoilerplate(text: string): boolean {
  const normalized = stripTashkeel(text).trim();
  return STANDING_BOILERPLATE_PATTERNS.some((re) => re.test(normalized));
}

// Cycle 12, 467 (RESEARCH-12 B2): dependency / CI / workflow upgrade
// bullets. The changelog rule is near-unanimous — "Only user-facing
// changes belong. Skip refactors, test updates, and dependency bumps
// unless someone notices them" — and the current filter misses this
// class because its vocabulary (migration/SQL/Supabase) does not
// cover it. Same marker+token architecture as the rest of the
// filter: a bare «ترقية» NEVER drops on its own — phone-agent
// v1.0.14 «قاعدة البيانات كانت ترفض الترقية من النسخ السابقة…
// فكان التطبيق يغلق فور فتحه» is a user-facing boot-crash fix and
// stays (it has the upgrade word but NO upgrade token). Every
// drop below has both halves:
// - «تحديث تقني: ترقية KSP إلى 2.3.14…» (phone-agent v1.0.28),
// - «رفع رقم الإصدار إلى 1.0.13» (AW v1.0.13),
// - «إصلاح سير عمل النشر: … RELEASE_NOTES.md» (phone-agent v1.0.24),
// - «سير العمل يشغّل الآن اختبارات الوحدة (testDebugUnitTest)»
//   (phone-agent v1.0.17),
// - «ترقية إجراءات GitHub إلى Node 24» (Sibaq v1.5.11),
// - «حارس في CI يفشل البناء إن اختلف رقم الإصدار بين package.json
//   … وbuild.gradle وسير العمل» (Sadiq v1.4.14),
// - «ترقية إجراءات سير العمل المهملة (setup-java v5 وNode 24)»
//   (Sadiq v1.4.13),
// - and the same family's eighth bullet, «إجراءات سير العمل على
//   Node 22 (لا 24)» (Sadiq v1.4.14).
// The borderline «تصليب: علم تحميل التوقيتات يُمسح دائماً
// (try/finally)…» (Sadiq v1.4.17) stays: a user-visible timing fix
// described with code terms, with no upgrade token.
// Cycle 13, 471 (RESEARCH-13 §ج-3/1): two more AW bullets of this
// class carry NO marker — «حذف اعتماديات ميتة…» (v1.0.9) and
// «تحديث أدوات البناء…» (v1.0.8). Two narrow markers cover them:
// «حذف (ال)?اعتماد» (deleting dependencies) and «تحديث أدوات»
// (updating build tools) — each still needs an upgrade token
// («النشر التلقائي» in both live bullets), so a bare «حذف» never
// drops on its own either.
const UPGRADE_MARKER_PATTERN =
  /ترقي|تحديث تقني|رفع رقم|حارس|إصلاح سير|يشغل الآن|إجراءات|حذف (ال)?اعتماد|تحديث أدوات/;
const UPGRADE_TOKEN_PATTERNS: RegExp[] = [
  /KSP/i,
  /testDebugUnitTest/,
  // Cycle 13, F1 (QA-12 F1): «ترقية Node إلى 24» escaped — the token
  // required a digit right after Node. «إلى» may sit between them.
  /Node\s*(إلى\s*)?[\d٠-٩]/,
  /setup-java/i,
  /actions\//i,
  /package\.json/i,
  /build\.gradle/i,
  /npm ci/i,
  /RELEASE_NOTES\.md/i,
  /\bCI\b/,
  // Cycle 13, F2/F3 (QA-12): the generic «سير العمل» token is gone.
  // It made «إصلاح سير العمل اليومي للمستخدمين» and «أضفنا حارس
  // تذكيرات ينظّم سير العمل اليومي» drop, and QA proved it
  // non-load-bearing: all 15 live 467 bullets also match a
  // dev-specific token (probe qa/probe13-467.ts, genericOnly=0).
  /إجراءات GitHub/,
  /النشر التلقائي/,
  /سجل البناء/,
];

export function isDependencyUpgradeText(text: string): boolean {
  const normalized = stripTashkeel(text);
  return (
    UPGRADE_MARKER_PATTERN.test(normalized) &&
    UPGRADE_TOKEN_PATTERNS.some((re) => re.test(normalized))
  );
}

// Cycle 14, 477 (RESEARCH-14 §ج-1): three AW cleanup bullets of
// the 467 class that carry none of 467's markers — deleting unused
// Firebase dependency entries, cleaning Firebase leftovers from
// build settings, pinning the library database schema file in the
// repo. Same marker+token architecture as 467, kept as a SEPARATE
// check so its tokens cannot combine with 467's markers (a bare
// «Firebase» next to «ترقية» must not drop on this rule's account).
// Each pair is marker AND token in the same bullet/paragraph:
// - «حذف (ال)?إدخال» + Firebase/Firestore/AppCheck (AW v1.0.11),
// - «تنظيف بقايا» + Firebase/Firestore/AppCheck/«إعدادات البناء»
//   (AW v1.0.10; token list as measured in qa/probe14-477-478.ts),
// - «تثبيت ملف مخطط» + Room/«المستودع» (AW v1.0.9 — «تثبيت ملف
//   APK» has no «مخطط» and stays).
// Guards: crash-diagnoser v1.0.6 «تنظيفات داخلية: أدوات البناء
// محدثة…» stays («تنظيفات داخلية» ≠ «تنظيف بقايا», no Firebase
// token). The other 12 live Firebase bullets stay — none carries
// any of these three markers.
const CLEANUP_MARKER_TOKEN_PAIRS: [RegExp, RegExp][] = [
  [/حذف (ال)?إدخال/, /Firebase|Firestore|AppCheck/i],
  [/تنظيف بقايا/, /Firebase|Firestore|AppCheck|إعدادات البناء/i],
  [/تثبيت ملف مخطط/, /Room|المستودع/],
];

export function isCleanupDevText(text: string): boolean {
  const normalized = stripTashkeel(text);
  return CLEANUP_MARKER_TOKEN_PAIRS.some(
    ([marker, token]) => marker.test(normalized) && token.test(normalized)
  );
}

// Cycle 14, 478 (RESEARCH-14 §ج-1): pure unit-test announcements.
// Four live bullets, all «we added unit tests» with no user-visible
// change. The pattern is start-anchored (`^…$`, no colon anywhere)
// so the AW v1.0.13 bullet — which opens a colon-led enumeration of
// user behaviours — stays. Not covered by design: phone-agent
// v1.0.24 «تقوية اختبارات سلة المهملات: …» does not start with
// «اختبارات», and the rule is not widened opportunistically.
const UNIT_TEST_ANNOUNCEMENT_PATTERN = /^\s*اختبارات? (ال)?وحدة[^:]*$/;

// Cycle 14, 472 (RESEARCH-14 §2, variant B — label + dev-token):
// the cycle-13 patterns overreached — `/^\s*CI\s*:/i` dropped ANY
// line starting with «CI:» and `/release pipeline/i` matched
// ANYWHERE. Both are now label-form + dev vocabulary after the
// colon (the same marker+token architecture as 467): a bare label
// never drops on its own. Variant A (label-only) is REJECTED — it
// still drops a label-form line in user wording («Release pipeline:
// your updates now arrive faster»). The token lists are derived
// from the three live Vibe v1.0.5 bullets + the two live `ci:`
// preamble paragraphs (`workflow` / `emulator`); a future English
// dev `CI:` line with none of these tokens will escape, and the
// list grows on the first live occurrence, not speculatively.
// `database schema vN` is unchanged — already narrow.
const ENGLISH_DEV_PATTERNS: RegExp[] = [
  /^\s*CI\s*:\s*(?=.*\b(robolectric|maven|gradle|emulator|unit test|workflow|android\.yml|firestore|firebase|cach\w+|\.kt\b))/i,
  /^\s*release pipeline\s*:\s*(?=.*\b(google-services|firebase|signed apk|gradle|workflow|keystore|artifact))/i,
  /\bdatabase schema\s+v?\.?\s*[\d٠-٩]+/i,
];

export function isEnglishDevText(text: string): boolean {
  return ENGLISH_DEV_PATTERNS.some((re) => re.test(text));
}

// Cycle 13 (reviewer item 2), widened in cycle 14, 479 (V5):
// cross-version drop — a bullet in this version that repeats an
// earlier version's bullet is not a change in this version.
// NARROWED to preservation statements (see the note below): the
// /الحفاظ (الكامل )?على/ («الحفاظ الكامل على كل مميزات v1.5.5…»)
// — AND its normalized form must match a previous bullet's, either
// exactly (stripTashkeel + trim + collapsed whitespace) or after
// deleting version references (vX.Y[.Z][+N]) from both sides —
// this catches Sibaq's «الحفاظ الكامل على كل مميزات v1.5.5…»
// against v1.5.4's «…v1.5.4…», which differ only in the version
// they name. Bullets only — paragraphs and headings are untouched.
// Compared FILTERED against FILTERED (both bodies through
// filterDevBlocks first): a bullet already dropped from vN-1 must
// not take its twin from vN, or the content would vanish from both
// rows. For a chain (v1.5.6–8) the content stays visible in the
// nearest earlier row that keeps it (v1.5.5, whose bullet differs in
// content from v1.5.4's and so stays).
// WHY NARROWED — the general rule (drop ANY bullet identical to
// the previous version's) was built first and measured on the
// frozen corpus: it dropped 105 bullets (visible 600 → 495),
// gutting Muslim Assistant's rows (its 3 delta bullets repeat in
// all 28 versions — the file name and size DO change per version,
// so they are that version's content) and Sibaq v1.1–v1.3's whole
// feature lists, and cascading identical bullets violate the
// "visible in vN-1's own row" contract down the chain. The
// preservation marker is the distinction the string match alone
// cannot make: «الحفاظ الكامل على…» says "we kept the previous
// version's features" — a backwards-looking statement, not a change
// — while a repeated feature announcement IS the version's content.
// (Cycle 14 correction: BUILD-13 §2أ printed "600 → 489" for the
// same 105 drops — 600 − 105 = 495, not 489.)
// Cycle 14, 479 (V5): the comparison is against ALL earlier
// bodies now, not just the immediate previous one — so the Sadiq
// limit above is closed for the two literal Sadiq notes (see
// SADIQ_NOTE_PATTERNS below): v1.4.17 repeats v1.4.15's two notes,
// and v1.4.15 is in the earlier-bodies list even though v1.4.16
// (between them) has neither. The preservation rule keeps the
// same all-earlier comparison (measured V3 = 0 extra drops).
const PRESERVATION_MARKER_PATTERN = /الحفاظ (الكامل )?على/;
function normalizeBulletText(text: string): string {
  return stripTashkeel(text).trim().replace(/\s+/g, ' ');
}

const VERSION_REFERENCE_PATTERN = /v?\d+\.\d+(?:\.\d+)?(?:\+\d+)?/g;

function normalizeBulletTextWithoutVersions(text: string): string {
  return normalizeBulletText(text)
    .replace(VERSION_REFERENCE_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Cycle 14, 479 (RESEARCH-14 §1, variant V5): the Sadiq notes —
// the two literal notes below repeat verbatim in v1.4.15 and
// v1.4.17, with v1.4.16 (no notes) between them, so the
// immediate-previous rule cannot catch them. A bullet drops under
// this rule ONLY if it matches one of these two literal patterns
// AND its normalized form appears in an earlier body. The
// pattern gate is the whole decision: the general rule (drop ANY
// bullet identical to an earlier one) was measured again on rel14
// (V1 −89, V2 −120 — Sibaq feature lists, MA delta rows emptied,
// phone-agent fixes, Vibe's CI note, SHA values) and is REJECTED,
// and the literal patterns WITHOUT the earlier-bodies check (V4)
// drop 4, erasing the content from v1.4.15 too. First occurrence
// always stays.
const SADIQ_NOTE_PATTERNS: RegExp[] = [
  /ملاحظة: دعم Android Auto غير ممكن من تطبيق Capacitor الويب/,
  /ملاحظة: أزرار شاشة القفل تعمل ما دام التطبيق يعمل في الخلفية فقط/,
];

export function dropRepeatedFromPreviousVersion(
  blocks: NoteBlock[],
  previousBodies: string[]
): NoteBlock[] {
  const prevBullets = previousBodies
    .filter((body) => body && body.trim())
    .flatMap((body) =>
      filterDevBlocks(parseBlocks(body))
        .filter(
          (b): b is { kind: 'list'; items: string[] } => b.kind === 'list'
        )
        .flatMap((b) => b.items)
    );
  if (prevBullets.length === 0) return blocks;
  const prevExact = new Set(prevBullets.map(normalizeBulletText));
  const prevNoVersion = new Set(
    prevBullets.map(normalizeBulletTextWithoutVersions)
  );
  const out: NoteBlock[] = [];
  for (const block of blocks) {
    if (block.kind !== 'list') {
      out.push(block);
      continue;
    }
    const items = block.items.filter((item) => {
      const normalized = normalizeBulletText(item);
      const matchesEarlier =
        prevExact.has(normalized) ||
        prevNoVersion.has(normalizeBulletTextWithoutVersions(item));
      if (!matchesEarlier) return true;
      // Preservation statements only (see the comment above): a
      // repeated feature announcement IS the version's content.
      if (PRESERVATION_MARKER_PATTERN.test(stripTashkeel(item))) {
        return false;
      }
      // Cycle 14, 479 (V5): a Sadiq note repeating an earlier body.
      if (
        SADIQ_NOTE_PATTERNS.some((re) => re.test(stripTashkeel(item)))
      ) {
        return false;
      }
      return true;
    });
    if (items.length > 0) {
      out.push({ kind: 'list', items });
    }
  }
  return out;
}

// Cycle 13 (reviewer item 3): the standing-info card — the same
// boilerplate lines isStandingBoilerplate matches, extracted from
// the NEWEST body at render time. The bodies stay the single source
// of truth: no per-app values are hardcoded anywhere (not in
// src/data/apps.ts, not here). Exact-duplicate lines collapse to
// one; order is the body's order.
export function extractStandingInfo(body: string): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const block of parseBlocks(body)) {
    const texts = block.kind === 'list' ? block.items : [block.text];
    for (const text of texts) {
      if (isStandingBoilerplate(text) && !seen.has(text)) {
        seen.add(text);
        lines.push(text);
      }
    }
  }
  return lines;
}

// Drop developer-facing blocks from parsed release notes, in both
// display modes. A dev heading drops its whole section; a dev paragraph
// or bullet is dropped on its own; a list left empty by the filter is
// dropped too. Exported for tests.
// Cycle 10, 452: the machine preamble goes first — its build bullets
// must never reach the compact budget (see stripMachinePreamble).
export function filterDevBlocks(blocks: NoteBlock[]): NoteBlock[] {
  const stripped = stripMachinePreamble(blocks);
  // Cycle 12, 460: older version sections go first — a cumulative
  // body must not carry its repeats into the dev filter or the
  // compact counter (see dropOlderVersionSections above).
  const dedupedVersions = dropOlderVersionSections(stripped);
  const out: NoteBlock[] = [];
  let inDevSection = false;
  for (const block of dedupedVersions) {
    if (block.kind === 'heading') {
      // Cycle 9, D6/D8: the heading is tashkeel-normalized before
      // matching («المطوّر» → «المطور»), so a vowelled heading still
      // opens a dev section.
      // Cycle 10, R11: ONLY DEV_HEADING_PATTERN opens a dev section.
      // A heading that merely IS dev-facing text («ترحيل قاعدة
      // البيانات») used to open one too, so a dev-worded heading
      // dropped its whole section — user bullets under it included.
      // Now such a heading is dropped on its own and its section
      // stays, its bullets filtered one by one like everywhere else.
      // Cycle 10, R3: a thanks heading never opens a dev section.
      const headingText = stripTashkeel(block.text);
      if (
        !THANKS_HEADING_PATTERN.test(headingText) &&
        DEV_HEADING_PATTERN.test(headingText)
      ) {
        inDevSection = true;
        continue;
      }
      inDevSection = false;
      if (isDevFacingText(block.text)) {
        continue;
      }
      out.push(block);
      continue;
    }
    if (inDevSection) {
      continue;
    }
    if (block.kind === 'paragraph') {
      // Cycle 12, 466/468: standing boilerplate is not a change in
      // this release — it drops here, before the dev-facing test.
      if (!isStandingBoilerplate(block.text) && !isDevFacingText(block.text)) {
        out.push(block);
      }
      continue;
    }
    const items = block.items.filter(
      (item) => !isStandingBoilerplate(item) && !isDevFacingText(item)
    );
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
  // Cycle 10, 455: drop ORPHAN headings — a heading whose section
  // contributes nothing visible (its list was truncated away entirely,
  // e.g. Vibe v1.0.13 showed «إصلاحات داخلية» + «اختبارات» +
  // «ملاحظات» in a row with no bullets, AW v1.0.9 «جديد في v1.0.8»
  // with none). A heading stays when a visible list or paragraph
  // follows it before the next heading. Counts are untouched — they
  // come from lists only, and expanding («عرض الكامل») still shows
  // the full blocks, heading included.
  const dedupedVisible: NoteBlock[] = visible.filter((block, index) => {
    if (block.kind !== 'heading') {
      return true;
    }
    // Kept iff the block right after it is visible content (a list or
    // a paragraph) — a heading followed by another heading, or by
    // nothing, heads an empty section.
    const next = visible[index + 1];
    return next !== undefined && next.kind !== 'heading';
  });
  return {
    visible: dedupedVisible,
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
    // («  ## …») is not a continuation. Cycle 10, R10: the heading
    // exception covers all six Markdown levels (#{1,6}), not just
    // #{1,4} — a «  ##### …» line after a bullet used to be glued
    // onto it («ميزة ##### عنوان»).
    if (
      prevWasListLine &&
      listItems.length > 0 &&
      /^[\t ]/.test(rawLine) &&
      !/^#{1,6}\s/.test(line)
    ) {
      listItems[listItems.length - 1] += ` ${line}`;
      continue;
    }
    prevWasListLine = false;

    flushList();

    const headingMatch = line.match(/^#{1,6}\s+(.*)$/);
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

// Cycle 14, 476: the visible-blocks pipeline as one shared
// function — the ReleaseNotes component AND the older-row preview
// (firstVisibleBullet below) both run it, so the preview line can
// never drift from what expanding the row shows. Same pipeline in
// both places: parseBlocks → filterDevBlocks →
// dropRepeatedFromPreviousVersion with the next-older bodies.
export function getVisibleBlocks(
  body: string,
  previousBodies: string[] = []
): NoteBlock[] {
  const trimmed = body.trim();
  if (!trimmed) return [];
  return dropRepeatedFromPreviousVersion(
    filterDevBlocks(parseBlocks(trimmed)),
    previousBodies
  );
}

// Cycle 14, 476: the first VISIBLE bullet of a body — the preview
// line for a collapsed older-release row. Null when nothing stays
// visible (a dev-only row shows no preview at all, not an empty
// line). Never the first RAW bullet: a dev bullet first in the body
// must not leak into the preview.
export function firstVisibleBullet(
  body: string,
  previousBodies: string[] = []
): string | null {
  for (const block of getVisibleBlocks(body, previousBodies)) {
    if (block.kind === 'list' && block.items.length > 0) {
      return block.items[0];
    }
  }
  return null;
}

export function ReleaseNotes({
  body,
  compact = false,
  previousBodies,
}: ReleaseNotesProps) {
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

  // Cycle 14, 476: shared pipeline — see getVisibleBlocks above.
  const blocks = getVisibleBlocks(trimmed, previousBodies ?? []);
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
  const truncation = compact ? truncateCompactBlocks(blocks) : null;  const shownBlocks =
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
