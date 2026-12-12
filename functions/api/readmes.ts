// GET /api/readmes — README.md of each of the 6 apps, fetched server-side
// (authenticated GitHub token + 5-minute KV cache) so the browser no longer
// spends up to 16+ unauthenticated GitHub API calls per visit.
// Response: { ok, source, apps: [{ repo, status, markdown, htmlUrl }] }
// where status is 'ready' | 'not_found' | 'error'.
// The frontend parses the markdown with the same parser it used client-side;
// on any failure it falls back to the direct GitHub fetch.

import { resolveRepoParam } from './_lib/latest.ts';
import {
  getServerReadmes,
  type ServerReadmeItem,
} from './_lib/readmes.ts';

export type { ServerReadmeItem };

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
  // Cycle 17, 494: optional `?repo=` filter, mirroring /api/releases.
  // No param (or an empty/whitespace-only one) → all seven READMEs,
  // exactly as before — the client (fetchServerReadmes) calls this
  // endpoint with no param. A known repo → that one README only; an
  // unknown repo → 400, rejected BEFORE any fetch (same Arabic error
  // wording as /api/releases). The KV cache still stores all seven;
  // a single-repo request never writes a partial cache entry.
  let requestedRepo: string | undefined;
  try {
    const url = new URL(context?.request?.url ?? '');
    const param = (url.searchParams.get('repo') ?? '').trim();
    if (param) {
      // Cycle 18, 535: `?repo=` is normalised the way the router
      // does (clean slug + any casing → raw repo name) before the
      // existing ALLOWED_REPOS check — CONTRACT CHANGE (SPEC-18 §3).
      // Retired/unknown repos still 400 here, before any fetch;
      // the raw repo name is what the filter below compares, exactly
      // as before.
      const resolved = resolveRepoParam(param);
      if (!resolved) {
        return jsonResponse(
          { ok: false, error: 'يرجى تحديد تطبيق صحيح من تطبيقات المنصة.' },
          400
        );
      }
      requestedRepo = resolved;
    }
  } catch {
    // An unparsable request URL falls through to the no-param path
    // (the old behaviour — the handler never looked at the URL).
  }
  const selectApps = (apps: ServerReadmeItem[]): ServerReadmeItem[] =>
    requestedRepo ? apps.filter((a) => a.repo === requestedRepo) : apps;

  const { source, apps } = await getServerReadmes(context?.env);
  return jsonResponse({ ok: true, source, apps: selectApps(apps) });
}
