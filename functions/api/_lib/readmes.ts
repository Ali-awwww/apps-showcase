// Server-side README fetching, shared by GET /api/readmes and the
// chat assistant (hardening, Konan): the assistant's app context is
// built from these server-fetched READMEs, never from client-sent
// text, so a visitor cannot inject forged app facts/instructions
// into the system prompt via `appsContext`.
// Fetch pattern: authenticated GitHub API + 5-minute KV/D1 cache,
// raw.githubusercontent.com fallbacks. One cache entry holds all
// apps; a single-repo request filters after the fact and never
// writes a partial entry.

import { APPS, GITHUB_OWNER } from './latest.ts';
import { resolveKv } from './kv-d1.ts';

// Bump the cache key when the fetch logic changes: v1 entries were
// poisoned by the missing-User-Agent bug (all 'error'); v4 entries
// could pin an all-'error' result for the full freshness window and
// expired before they could serve as a stale fallback (Konan,
// 2026-12-12).
const READMES_CACHE_KEY = 'readmes:v5';
// Freshness window: a clean entry younger than this is served as-is.
const READMES_CACHE_TTL_SECONDS = 5 * 60;
// Storage lifetime: the entry outlives the freshness window (same
// pattern as /api/latest, fresh 10m / stored 7d) so a transient
// GitHub failure can fall back to the last good READMEs instead of
// serving 'error' for every app.
const READMES_STORE_TTL_SECONDS = 7 * 24 * 60 * 60;
const FETCH_TIMEOUT_MS = 10000;

export interface ServerReadmeItem {
  repo: string;
  status: 'ready' | 'not_found' | 'error';
  markdown: string | null;
  htmlUrl: string | null;
}

function blobUrl(repo: string, branch = 'HEAD'): string {
  return `https://github.com/${GITHUB_OWNER}/${encodeURIComponent(repo)}/blob/${branch}/README.md`;
}

async function fetchRawText(
  url: string,
  token: string
): Promise<{ status: number; text: string | null }> {
  try {
    const headers: Record<string, string> = {
      // GitHub rejects API requests without a User-Agent header (403).
      'User-Agent': 'apps-showcase',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (response.status === 404) {
      return { status: 404, text: null };
    }
    if (!response.ok) {
      return { status: response.status, text: null };
    }
    return { status: 200, text: await response.text() };
  } catch {
    return { status: 0, text: null };
  }
}

async function fetchOneReadme(
  repo: string,
  token: string
): Promise<ServerReadmeItem> {
  const notFound: ServerReadmeItem = {
    repo,
    status: 'not_found',
    markdown: null,
    htmlUrl: null,
  };

  // Primary: GitHub API /readme with raw accept (authenticated when the
  // GITHUB_TOKEN secret is set, so it does not burn the visitor's 60/hr).
  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github.raw',
      // GitHub rejects API requests without a User-Agent header (403).
      'User-Agent': 'apps-showcase',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await fetch(
      `https://api.github.com/repos/${GITHUB_OWNER}/${encodeURIComponent(repo)}/readme`,
      { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }
    );
    if (response.status === 404) {
      return notFound;
    }
    if (response.ok) {
      const markdown = await response.text();
      if (markdown.trim()) {
        return { repo, status: 'ready', markdown, htmlUrl: blobUrl(repo) };
      }
      return notFound;
    }
    // Any other API failure (403/429 rate limit, 5xx): fall through to
    // the raw.githubusercontent.com mirrors below instead of giving up.
  } catch {
    // Fall through to the raw.githubusercontent.com mirrors below.
  }

  // Fallbacks: raw.githubusercontent.com, main then master.
  let saw404 = 0;
  for (const branch of ['main', 'master'] as const) {
    const raw = await fetchRawText(
      `https://raw.githubusercontent.com/${GITHUB_OWNER}/${encodeURIComponent(repo)}/${branch}/README.md`,
      ''
    );
    if (raw.status === 404) {
      saw404 += 1;
      continue;
    }
    if (raw.status === 200 && raw.text && raw.text.trim()) {
      return {
        repo,
        status: 'ready',
        markdown: raw.text,
        htmlUrl: blobUrl(repo, branch),
      };
    }
  }
  if (saw404 === 2) {
    return notFound;
  }
  return { repo, status: 'error', markdown: null, htmlUrl: null };
}

export async function getServerReadmes(
  env: any
): Promise<{ source: 'cache' | 'live'; apps: ServerReadmeItem[] }> {
  const kv = resolveKv(env) as
    | {
        get(key: string): Promise<string | null>;
        put(key: string, value: string, opts?: any): Promise<void>;
      }
    | undefined;
  const token =
    typeof env?.GITHUB_TOKEN === 'string' ? env.GITHUB_TOKEN.trim() : '';

  // 1) Previous snapshot, fresh or stale. A fresh CLEAN one (no
  // 'error' items) is served as-is; a stale one is kept for per-app
  // merge so a transient GitHub failure can never erase known
  // READMEs. An entry containing errors is never served as fresh —
  // the next request retries GitHub instead of pinning the failure.
  let previous: ServerReadmeItem[] | null = null;
  if (kv && typeof kv.get === 'function') {
    try {
      const cachedRaw = await kv.get(READMES_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw) as {
          fetchedAt: number;
          apps: ServerReadmeItem[];
        };
        if (
          cached &&
          Array.isArray(cached.apps) &&
          typeof cached.fetchedAt === 'number'
        ) {
          previous = cached.apps;
          if (
            Date.now() - cached.fetchedAt < READMES_CACHE_TTL_SECONDS * 1000 &&
            cached.apps.every((app) => app.status !== 'error')
          ) {
            return { source: 'cache', apps: cached.apps };
          }
        }
      }
    } catch {
      // Ignore cache read errors and fetch live.
    }
  }

  // 2) Live fetch from GitHub (authenticated when GITHUB_TOKEN is set).
  const fetchedAtMs = Date.now();
  const settled = await Promise.allSettled(
    APPS.map((app) => fetchOneReadme(app.repo, token))
  );
  const liveApps = settled.map((r, idx) =>
    r.status === 'fulfilled'
      ? r.value
      : {
          repo: APPS[idx].repo,
          status: 'error' as const,
          markdown: null,
          htmlUrl: null,
        }
  );

  // Per-app stale merge: a live 'error' falls back to the previous
  // snapshot's item for that repo when it was usable, so one repo's
  // transient failure never blanks a README we already had.
  const previousByRepo = new Map(
    (previous ?? []).map((app) => [app.repo, app])
  );
  const apps = liveApps.map((app) => {
    if (app.status !== 'error') return app;
    const stale = previousByRepo.get(app.repo);
    return stale && stale.status !== 'error' ? stale : app;
  });

  // 3) Store only a clean LIVE result (no 'error' items before the
  // stale merge), kept for the storage lifetime so it can serve as
  // the stale fallback above. When the live fetch had errors the
  // previous entry stays untouched — storing the merged result
  // would refresh fetchedAt and pin stale data as 'fresh' — and
  // the next request retries GitHub instead of pinning the failure
  // (or the stale snapshot) for the freshness window.
  if (
    kv &&
    typeof kv.put === 'function' &&
    liveApps.every((app) => app.status !== 'error')
  ) {
    try {
      await kv.put(
        READMES_CACHE_KEY,
        JSON.stringify({ fetchedAt: fetchedAtMs, apps }),
        { expirationTtl: READMES_STORE_TTL_SECONDS }
      );
    } catch {
      // Ignore cache write errors.
    }
  }

  return { source: 'live', apps };
}

// Minimal, bounded README digest for the assistant: first real
// paragraph as the description, bullet lines under a features-ish
// heading, and the install/usage section text. Everything is
// length-capped; markdown syntax is stripped so the model reads
// facts, not markup. Deliberately simpler than the client's full
// parser (src/services/readme.ts) — the assistant only needs the
// same three facts the old client payload carried.
export interface ReadmeDigest {
  description: string | null;
  features: string[];
  installUsage: string | null;
}

function stripMarkdown(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>#]/g, '')
    .trim();
}

export function digestReadmeMarkdown(markdown: string): ReadmeDigest {
  const lines = markdown.slice(0, 60_000).split(/\r?\n/);
  let description: string | null = null;
  const features: string[] = [];
  const installLines: string[] = [];
  let section: 'features' | 'install' | null = null;
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (description === null && paragraph.length > 0) {
      const text = stripMarkdown(paragraph.join(' '));
      if (text.length >= 20) description = text.slice(0, 1200);
    }
    paragraph = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      flushParagraph();
      const title = stripMarkdown(heading[1]).toLowerCase();
      section =
        /مزايا|مميزات|features|خصائص/.test(title)
          ? 'features'
          : /تثبيت|استخدام|install|usage|تشغيل/.test(title)
            ? 'install'
            : null;
      continue;
    }
    if (!line) {
      flushParagraph();
      continue;
    }
    if (section === 'features' && /^[-*•]\s+/.test(line)) {
      const feature = stripMarkdown(line.replace(/^[-*•]\s+/, ''));
      if (feature) features.push(feature.slice(0, 300));
      if (features.length >= 20) section = null;
      continue;
    }
    if (section === 'install') {
      const text = stripMarkdown(line.replace(/^[-*•]\s+/, ''));
      if (text) installLines.push(text);
      continue;
    }
    if (description === null && !/^[-*•|]/.test(line) && !line.startsWith('!')) {
      paragraph.push(line);
    }
  }
  flushParagraph();

  const installUsage = installLines.join('\n').slice(0, 2500);
  return {
    description,
    features,
    installUsage: installUsage || null,
  };
}
