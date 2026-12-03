// GET /api/releases?repo=<repo> — all recent releases of ONE app,
// newest first (cycle 7, backlog 258). Powers the collapsed
// «إصدارات سابقة» section on the detail page. Same GitHub-fetch +
// 5-minute KV-cache pattern as /api/latest (see
// functions/api/_lib/latest.ts), so it never hammers the GitHub API:
// at most one live GitHub call per repo per 5 minutes.
//
// Response: { ok, repo, source, fetchedAt, ageText, fetchError,
//   releases: [...] } — each release in the same LatestReleaseItem
// shape as /api/latest. Unknown repos are rejected (400): only the
// nine showcase apps are served. If GitHub cannot be reached at all
// it still answers 200 with an empty list and fetchError:true, so the
// page can show a retry instead of an empty section.

import { ALLOWED_REPOS, getRepoReleases } from './_lib/latest';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': 'https://apps-showcase.pages.dev',
    },
  });
}

export async function onRequestGet(context: any): Promise<Response> {
  try {
    const url = new URL(context.request.url);
    const repo = (url.searchParams.get('repo') ?? '').trim();
    if (!repo || !ALLOWED_REPOS.has(repo)) {
      return jsonResponse(
        { ok: false, error: 'يرجى تحديد تطبيق صحيح من تطبيقات المنصة.' },
        400
      );
    }
    const result = await getRepoReleases(context?.env, repo, 10);
    return jsonResponse(
      {
        ok: true,
        repo: result.repo,
        source: result.source,
        fetchedAt: result.fetchedAt,
        ageText: result.ageText,
        fetchError: result.fetchError,
        releases: result.items,
      },
      200
    );
  } catch (err) {
    console.error('[Releases] Unexpected error:', err);
    return jsonResponse(
      { ok: false, error: 'تعذّر جلب الإصدارات السابقة حالياً.' },
      502
    );
  }
}
