import { APPS_CATALOG, getRepoGithubUrl } from '../data/apps';
import { ReadmesMap, ReleasesMap } from '../types/app';

export interface AppContextPayload {
  repo: string;
  name: string;
  category: string;
  githubUrl: string;
  readmeStatus: 'loading' | 'ready' | 'not_found' | 'error';
  readmeExists: boolean;
  readmeUrl: string | null;
  readmeDescription: string | null;
  readmeFeatures: string[];
  readmeInstallUsage: string | null;
  status: 'loading' | 'ready' | 'not_found' | 'error';
  tagName: string | null;
  publishedAt: string | null;
  formattedDate: string | null;
  releaseBody: string | null;
  apkUrl: string | null;
  // Cycle 6 (256/289/290): exact sizes, the delta file, and the web /
  // open-app facts — without these the assistant answered "لا أعرف" to
  // "كم حجم التطبيق؟" and knew nothing about delta links, web versions
  // or opening an app from the site. Null means "this release/app has
  // none", never a broken link.
  apkSizeBytes: number | null;
  // Cycle 8, (ح4) 335: GitHub download count for the APK asset.
  apkDownloadCount: number | null;
  deltaUrl: string | null;
  deltaName: string | null;
  deltaSizeBytes: number | null;
  webUrl: string | null;
  androidScheme: string | null;
  isNew: boolean;
}

export function buildAppsContextPayload(
  releases: ReleasesMap,
  readmes: ReadmesMap
): AppContextPayload[] {
  return APPS_CATALOG.map((app) => {
    const releaseState = releases[app.repo];
    const release = releaseState?.release ?? null;

    const readmeState = readmes[app.repo];
    const readme = readmeState?.readme ?? null;

    return {
      repo: app.repo,
      name: app.name,
      category: app.category,
      githubUrl: getRepoGithubUrl(app.repo),
      readmeStatus: readmeState?.status ?? 'loading',
      readmeExists: Boolean(readmeState?.exists && readme),
      readmeUrl: readme?.htmlUrl ?? null,
      readmeDescription: readme?.description ?? null,
      readmeFeatures: readme?.features ?? [],
      readmeInstallUsage: readme?.installUsageMarkdown ?? null,
      status: releaseState?.status ?? 'loading',
      tagName: release?.tagName ?? null,
      publishedAt: release?.publishedAt ?? null,
      formattedDate: release?.formattedDate ?? null,
      releaseBody: release?.body ?? null,
      apkUrl: release?.apkUrl ?? null,
      apkSizeBytes: release?.apkSizeBytes ?? null,
      apkDownloadCount: release?.apkDownloadCount ?? null,
      deltaUrl: release?.deltaUrl ?? null,
      deltaName: release?.deltaName ?? null,
      deltaSizeBytes: release?.deltaSizeBytes ?? null,
      webUrl: app.webUrl ?? null,
      androidScheme: app.androidScheme ?? null,
      isNew: release?.isNew ?? false,
    };
  });
}

// /api/chat reply shape (cycle 9, (ح5) 401 — the daily quota, backlog
// 278): the server answers 200 with `rateLimited: true` + `remaining`
// when the visitor hit 20 questions/day (functions/api/chat.ts), but
// nothing in src/ ever read `rateLimited` — the visitor saw a polite
// reply and kept typing into a dead chat. This is the one place the
// response is parsed (GeminiChatbot uses it): `rateLimited` and
// `remaining` are passed through here so the chatbot can disable the
// input with «بلغت حد 20 سؤالاً اليوم — عُد غداً». A malformed body
// parses to «no reply» (the caller's generic error), never to a
// fake rate-limit.
//
// Cycle 10, item 451: the daily allowance itself — 20 questions/day
// (must match DAILY_QUESTIONS_PER_VISITOR in functions/api/chat.ts;
// the server also reports it as `dailyLimit` on GET /api/chat).
// The chatbot shows «متبقٍّ X من 20 سؤالاً اليوم» from `remaining`.
export const DAILY_QUESTION_LIMIT = 20;
export interface ChatApiResponse {
  reply: string | null;
  error: string | null;
  rateLimited: boolean;
  remaining: number | null;
}

export function parseChatResponse(data: unknown): ChatApiResponse {
  if (!data || typeof data !== 'object') {
    return { reply: null, error: null, rateLimited: false, remaining: null };
  }
  const record = data as Record<string, unknown>;
  return {
    reply: typeof record.reply === 'string' ? record.reply : null,
    error: typeof record.error === 'string' ? record.error : null,
    rateLimited: record.rateLimited === true,
    remaining:
      typeof record.remaining === 'number' &&
      Number.isFinite(record.remaining)
        ? record.remaining
        : null,
  };
}
