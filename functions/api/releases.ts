// GET /api/releases?repo=<repo> — all recent releases of ONE app,
// newest first (cycle 7, backlog 258). Powers the collapsed
// «إصدارات سابقة» section on the detail page. Same GitHub-fetch +
// 5-minute KV-cache pattern as /api/latest (see
// functions/api/_lib/latest.ts), so it never hammers the GitHub API:
// at most one live GitHub call per repo per 5 minutes.
//
// Response: { ok, repo, source, fetchedAt, ageText, fetchError,
//   limit, page, totalReleases, hasMore, releases: [...] } — each release in the same
//   LatestReleaseItem shape as /api/latest. Unknown repos are rejected
//   (400): only the eight showcase apps are served. If GitHub cannot be
//   reached at all it still answers 200 with an empty list and
//   fetchError:true, so the page can show a retry instead of an empty
//   section.
//
// Cycle 8, (ح4) 329: `?limit=` (1–30, default 10) — the list used to
// be silently capped at 10 fetched / 9 shown, and the visitor saw 9
// rows and assumed that was the whole history. `hasMore` used to be
// true when GitHub returned a FULL page (items.length >= limit): there
// may be older releases beyond it — a pagination heuristic, not a
// count, because the list endpoint reports no total. Cycle 10, R6:
// since cycle 9 the exact total IS known (408, Link header), so
// `hasMore` is derived from it when available (see below); the
// full-page heuristic survives only as the fallback when the total
// could not be determined.
// Cycle 9, (ح5) 398: `?page=` (1-based, default 1) — real pagination.
// The cycle-8 «عرض المزيد» re-fetched limit 30 and REPLACED the list,
// so for a repo with > 30 releases (Muslim Assistant) the button looped
// forever with hasMore=true and no older release ever appeared. The
// client now appends page 2, 3… (see AppDetailPage). `totalReleases`
// (cycle 9, (ح5) 408) is the exact count from GitHub's Link header,
// or null when it could not be determined.
// Cycle 11, 454: `?excludeTag=<current tag>` — the latest release is
// excluded SERVER-side, so page 1 returns `limit` previous releases
// (the cycle-10 client-side exclusion showed 9). The response carries
// `excludedCurrentTag` (true when the tag was actually excluded from
// this page's items); `totalReleases` still counts ALL releases, and
// `hasMore` is computed against total − 1 when the flag is set.
export const RELEASES_DEFAULT_LIMIT = 10;
export const RELEASES_MAX_LIMIT = 30;
export const RELEASES_DEFAULT_PAGE = 1;
// Hardening (Konan): page/excludeTag feed the cache key, so both are
// bounded here (and again in getRepoReleases) — see latest.ts.
export { RELEASES_MAX_PAGE } from './_lib/latest.ts';

import {
  getRepoReleases,
  normalizeExcludeTag,
  RELEASES_MAX_PAGE,
  resolveRepoParam,
} from './_lib/latest.ts';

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
    // Cycle 18, 535: `?repo=` is normalised the way the router does
    // (clean slug + any casing → raw repo name) before the existing
    // ALLOWED_REPOS check — CONTRACT CHANGE (SPEC-18 §3): cycle-17
    // QA O1 pinned ?repo=AW → 400, now revised. Retired/unknown
    // repos still 400 here, before any fetch. The raw repo name is
    // what reaches getRepoReleases, exactly as before.
    const repoParam = (url.searchParams.get('repo') ?? '').trim();
    // Bounded input: no showcase repo name/slug exceeds 64 chars.
    const repo =
      repoParam.length <= 64 ? resolveRepoParam(repoParam) : null;
    if (!repo) {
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
    // Same missing/empty → default rule as `limit` above (Number('')
    // is 0, not NaN): a missing/empty/garbage ?page= is page 1, and
    // pages are 1-based — 0 or negative clamps to 1, never to 0.
    const pageParam = url.searchParams.get('page');
    const pageRaw =
      pageParam === null || pageParam.trim() === ''
        ? NaN
        : Number(pageParam);
    // Hardening (Konan): page is also capped from above — it is
    // part of the cache key, so an unbounded page minted unbounded
    // cache entries and GitHub fetches.
    const page = Number.isFinite(pageRaw)
      ? Math.min(RELEASES_MAX_PAGE, Math.max(1, Math.floor(pageRaw)))
      : RELEASES_DEFAULT_PAGE;
    // Cycle 11, 454: `?excludeTag=` — the current (latest) tag to
    // exclude server-side, so page 1 returns `limit` PREVIOUS
    // releases. Empty/missing = no exclusion (old behaviour).
    // Hardening (Konan): a present-but-implausible tag (overlong or
    // outside the git-tag charset) is rejected, never interpolated
    // into a cache key.
    const excludeTagParam = url.searchParams.get('excludeTag');
    let excludeTag: string | undefined;
    if (excludeTagParam !== null && excludeTagParam.trim() !== '') {
      const normalized = normalizeExcludeTag(excludeTagParam);
      if (!normalized) {
        return jsonResponse(
          { ok: false, error: 'يرجى تحديد إصدار صحيح.' },
          400
        );
      }
      excludeTag = normalized;
    }
    const result = await getRepoReleases(
      context?.env,
      repo,
      limit,
      page,
      excludeTag
    );
    // Cycle 10, R6: `hasMore` is derived from the exact total when
    // GitHub's Link header supplied it — (page − 1) × limit + this
    // page's items < total means older releases really exist. The
    // cycle-8 heuristic (`items.length >= limit`) lied exactly when
    // the total was a multiple of the limit (30 releases, limit 10:
    // page 3 came back full, so `hasMore` was true and the visitor
    // needed one extra empty «عرض المزيد» click before the button
    // hid itself). With no total (null) the heuristic stays as the
    // fallback — a full page may still hide one empty click.
    // Cycle 11, 454: the total counts ALL releases, but this page's
    // items exclude the latest when excludedCurrentTag is set — so
    // `hasMore` is computed against total − 1, or the last page
    // would claim one phantom release remains (227 shown of 227,
    // yet hasMore true).
    const filteredTotal =
      result.totalReleases != null && result.excludedCurrentTag
        ? result.totalReleases - 1
        : result.totalReleases;
    const hasMore =
      filteredTotal != null
        ? (page - 1) * limit + result.items.length < filteredTotal
        : result.items.length >= limit;
    return jsonResponse(
      {
        ok: true,
        repo: result.repo,
        source: result.source,
        fetchedAt: result.fetchedAt,
        ageText: result.ageText,
        fetchError: result.fetchError,
        limit,
        page,
        totalReleases: result.totalReleases,
        // Cycle 11, 454: whether the latest tag was excluded from
        // this page's items (the client ORs it across pages and
        // shows totalReleases − 1 when set).
        excludedCurrentTag: result.excludedCurrentTag,
        // Full page returned — older releases may exist beyond it.
        hasMore,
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
