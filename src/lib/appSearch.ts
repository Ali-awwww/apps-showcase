// Home-page search (cycle 7, backlog 261): the search used to match
// name / repo / category / README only, so a version number («1.5.10»)
// or a word from the changelog («إصلاح») found nothing. It now also
// matches the release tag and the release body. The full README body
// (rawMarkdown) is still never matched — it contains words that would
// wrongly match unrelated apps (see HomePage).
import type { ParsedRelease, ParsedReadme } from '../types/app';
import type { AppDefinition } from '../types/app';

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
// matches in sort order only. Rank: 0 = name/repo, 1 = release tag or
// changelog body, 2 = category or README description/features; -1 =
// no match at all. An empty query ranks 0 (no ranking). The full
// README body (rawMarkdown) is still never matched — it contains
// words that would wrongly match unrelated apps (see HomePage).
// HomePage sorts by rank first (stable), then by the chosen sort mode
// within each rank, so «سباق» puts سباق المعلومات first.
export function rankAppSearch(
  app: AppDefinition,
  readme: ParsedReadme | null,
  release: ParsedRelease | null,
  query: string
): number {
  const q = query.trim().toLowerCase();
  if (!q) {
    return 0;
  }
  if (
    app.name.toLowerCase().includes(q) ||
    app.repo.toLowerCase().includes(q)
  ) {
    return 0;
  }
  const releaseText = release
    ? `${release.tagName || ''} ${release.body || ''}`.toLowerCase()
    : '';
  if (releaseText.includes(q)) {
    return 1;
  }
  const readmeText = readme
    ? `${readme.description || ''} ${readme.features.join(' ')}`.toLowerCase()
    : '';
  if (readmeText.includes(q) || app.category.toLowerCase().includes(q)) {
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
