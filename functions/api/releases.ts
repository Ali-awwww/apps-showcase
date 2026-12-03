// GET /api/releases?repo=<repo> — all recent releases of ONE app,
// newest first (cycle 7, backlog 258). Powers the collapsed
// «إصدارات سابقة» section on the detail page. Same GitHub-fetch +
// 5-minute KV-cache pattern as /api/latest (see
// functions/api/_lib/latest.ts), so it never hammers the GitHub API:
// at most one live GitHub call per repo per 5 minutes.
//
// Response: { ok, repo, source, fetchedAt, ageText, fetchError,
//   limit, hasMore, releases: [...] } — each release in the same
//   LatestReleaseItem shape as /api/latest. Unknown repos are rejected
//   (400): only the nine showcase apps are served. If GitHub cannot be
//   reached at all it still answers 200 with an empty list and
//   fetchError:true, so the page can show a retry instead of an empty
//   section.
//
// Cycle 8, (ح4) 329: `?limit=` (1–30, default 10) — the list used to
// be silently capped at 10 fetched / 9 shown, and the visitor saw 9
// rows and assumed that was the whole history. `hasMore` is true when
// GitHub returned a FULL page (items.length === limit): there may be
// older releases beyond it — a pagination heuristic, not a count,
// because the list endpoint reports no total. The client answers it
// with an «عرض المزيد» control (limit 30) and a link to the full
// releases page on GitHub.
export const RELEASES_DEFAULT_LIMIT = 10;
export const RELEASES_MAX_LIMIT = 30;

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
    // NB: Number('') is 0, not NaN — a missing/empty ?limit= must fall
    // through to the default, not clamp to 1.
    const limitParam = url.searchParams.get('limit');
    const limitRaw =
      limitParam === null || limitParam.trim() === ''
        ? NaN
        : Number(limitParam);
    const limit = Number.isFinite(limitRaw)
      ? Math.min(
          RELEASES_MAX_LIMIT,
          Math.max(1, Math.floor(limitRaw))
        )
      : RELEASES_DEFAULT_LIMIT;
    const result = await getRepoReleases(context?.env, repo, limit);
    return jsonResponse(
      {
        ok: true,
        repo: result.repo,
        source: result.source,
        fetchedAt: result.fetchedAt,
        ageText: result.ageText,
        fetchError: result.fetchError,
        limit,
        // Full page returned — older releases may exist beyond it.
        hasMore: result.items.length >= limit,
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
