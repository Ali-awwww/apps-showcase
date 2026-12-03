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
  const q = query.trim().toLowerCase();
  if (!q) {
    return true;
  }
  const readmeText = readme
    ? `${readme.description || ''} ${readme.features.join(' ')}`.toLowerCase()
    : '';
  const releaseText = release
    ? `${release.tagName || ''} ${release.body || ''}`.toLowerCase()
    : '';
  return (
    app.name.toLowerCase().includes(q) ||
    app.repo.toLowerCase().includes(q) ||
    app.category.toLowerCase().includes(q) ||
    readmeText.includes(q) ||
    releaseText.includes(q)
  );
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
