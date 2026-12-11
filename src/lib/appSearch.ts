// Home-page search (cycle 7, backlog 261): the search used to match
// name / repo / category / README only, so a version number («1.5.10»)
// or a word from the changelog («إصلاح») found nothing. It now also
// matches the release tag and the release body. The full README body
// (rawMarkdown) is still never matched — it contains words that would
// wrongly match unrelated apps (see HomePage).
import type { ParsedRelease, ParsedReadme } from '../types/app';
import type { AppDefinition } from '../types/app';

// Cycle 20, 540: Arabic orthography normalisation for search.
// A user typing on a phone keyboard writes the plain forms — «ابو
// جرين», «مشخص», «قريه» — while the indexed names carry hamza-alefs,
// shadda and teh marbuta («أبو جرين», «مشخّص», «قرية»), so the plain
// query ranked −1. Collapse the standard orthographic variants on
// BOTH sides (query and indexed text) before comparing:
//   أ إ آ ٱ → ا (plain alef)
//   ة → ه (teh marbuta → heh)
//   ى → ي (alef maksura → yeh)
//   ؤ → و, ئ → ي (hamza on a seat → the bare letter)
//   tashkeel U+064B–U+0655 (incl. shadda U+0651 and the combining
//   maddah / hamza-above / hamza-below U+0653–U+0655, cycle 21 N4),
//   superscript alef U+0670 and tatweel U+0640 are stripped.
// Latin text is untouched apart from toLowerCase(), so English
// queries behave exactly as before.
export function normaliseArabicSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[\u064B-\u0655\u0670\u0640]/g, '');
}

export function matchesAppSearch(
  app: AppDefinition,
  readme: ParsedReadme | null,
  release: ParsedRelease | null,
  query: string
): boolean {
  return rankAppSearch(app, readme, release, query) >= 0;
}

// Search relevance (cycle 9, (ح5) 406 — F-Droid 2017: «Could we sort
// the apps in search first by relevance? Maybe show the ones that
// have the keyword in their name first»): a name match used to be
// buried among description matches, because the home page showed
// matches in sort order only. Rank: 0 = name/repo, 1 = curated tag
// (launch item 8) or release tag or changelog body, 2 = category or
// README description/features; -1 = no match at all. An empty query ranks 0 (no ranking). The full
// README body (rawMarkdown) is still never matched — it contains
// words that would wrongly match unrelated apps (see HomePage).
// HomePage sorts by rank first (stable), then by the chosen sort mode
// within each rank, so «وكيل» puts وكيل الهاتف first.
export function rankAppSearch(
  app: AppDefinition,
  readme: ParsedReadme | null,
  release: ParsedRelease | null,
  query: string
): number {
  // Cycle 20, 540: the query AND every haystack are normalised
  // (see normaliseArabicSearchText above), so «ابو جرين» matches
  // «أبو جرين» and «مشخص» matches «مشخّص». The raw README body
  // (rawMarkdown) is still never matched (cycle 7 rule).
  const q = normaliseArabicSearchText(query.trim());
  if (!q) {
    return 0;
  }
  if (
    normaliseArabicSearchText(app.name).includes(q) ||
    normaliseArabicSearchText(app.repo).includes(q)
  ) {
    return 0;
  }
  // Launch item 8: a curated tag match ranks 1 — below the name/repo
  // (0), above the README description/category (2). A tag is a
  // deliberate keyword for what the app does, so it outranks a word
  // that merely appears in the description, but never outranks the
  // name. Tags are normalised exactly like the query (cycle 20).
  if (
    (app.tags ?? []).some((tag) =>
      normaliseArabicSearchText(tag).includes(q)
    )
  ) {
    return 1;
  }
  const releaseText = release
    ? normaliseArabicSearchText(
        `${release.tagName || ''} ${release.body || ''}`
      )
    : '';
  if (releaseText.includes(q)) {
    return 1;
  }
  const readmeText = readme
    ? normaliseArabicSearchText(
        `${readme.description || ''} ${readme.features.join(' ')}`
      )
    : '';
  if (
    readmeText.includes(q) ||
    normaliseArabicSearchText(app.category).includes(q)
  ) {
    return 2;
  }
  return -1;
}

// «N نتيجة» line, with correct Arabic plurals.
export function formatSearchResultCount(count: number): string {
  if (count === 0) {
    return 'لا توجد نتائج مطابقة';
  }
  if (count === 1) {
    return 'نتيجة واحدة';
  }
  if (count === 2) {
    return 'نتيجتان';
  }
  if (count <= 10) {
    return `${count} نتائج`;
  }
  return `${count} نتيجة`;
}
