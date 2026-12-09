export type AppCategory = 'أدوات' | 'تسوق' | 'تطوير' | 'ألعاب';

export type FilterCategory = 'الكل' | AppCategory;

export type AppIconId =
  | 'phone-agent'
  | 'abu-jrin-market'
  | '-Vibe-coding'
  | '-AW'
  | 'crash-diagnoser'
  | 'family-games'
  | 'sadiq-al-muslim'
  | 'sibaq-al-maalumat';

export interface AppScreenshot {
  /** Site path under public/screenshots/<repo>/. */
  src: string;
  /** Usefulness-first order: 1 = setup, 2 = action, 3 = result, … */
  order: number;
  /** One short Arabic caption, shown under the image. */
  caption: string;
  /** Descriptive alt text for screen readers. */
  alt: string;
}

export interface AppDefinition {
  repo: string;
  name: string;
  category: AppCategory;
  iconId: AppIconId;
  /** Live web version URL, when the app is also published as a web app/game.
   * Verified live before setting (see the app's README / Pages deploy
   * workflow). Renders an "العب على الويب" button next to the APK download. */
  webUrl?: string;
  /** Button label for the web version; defaults to «العب على الويب».
   * Set it only when the web version is not a game (e.g. the market). */
  webLabel?: string;
  /** Android applicationId, when the app ships as an Android app. Used by the "Open the app" button (intent URL). Absent for web-only apps. */
  androidPackage?: string;
  /** Custom URL scheme the Android app declares (intent-filter). Required for the "Open the app" button to launch it. */
  androidScheme?: string;
  /** Real screenshots of the app, as structured entries (cycle 11,
   * backlog 405 — the ordering/caption mechanism, built before any
   * real image exists so the first screenshots render correctly):
   * - `src`: site path under public/screenshots/<repo>/ (e.g.
   *   "/screenshots/phone-agent/1.png").
   * - `order`: usefulness-first order — 1 = setup, 2 = action,
   *   3 = result, … (the detail page sorts by it; ties keep catalog
   *   order). The FIRST THREE are what ~90% of visitors ever see
   *   (Play/ASO evidence in backlog 405), so they must be the most
   *   useful three, in that order.
   * - `caption`: one short Arabic caption per screenshot, shown
   *   under the image (captions are indexed, like Play's).
   * - `alt`: descriptive alt text for screen readers — never the
   *   generic «لقطة شاشة من <app>».
   * The detail page renders the screenshots section ONLY when this
   * list is non-empty (cycle 6, backlog 257): with zero screenshots
   * the section stays hidden instead of showing a permanent empty
   * box, per the cycle-3 hide-empty-sections rule. Real screenshots
   * come from Ali's phone — never invent or generate placeholder
   * images here. */
  screenshots?: AppScreenshot[];
}

export interface GitHubReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
  // Cycle 8, (ح4) 335: GitHub's per-asset download_count.
  download_count?: number;
}

export interface GitHubReleaseRaw {
  tag_name: string;
  published_at: string;
  body: string | null;
  html_url: string;
  assets: GitHubReleaseAsset[];
}

export interface ParsedRelease {
  tagName: string;
  publishedAt: string;
  formattedDate: string;
  body: string;
  htmlUrl: string;
  apkUrl: string | null;
  apkName: string | null;
  apkSizeBytes: number | null;
  // Cycle 8, (ح4) 335: GitHub download count for the APK asset (null
  // when the release has no APK or the count is unavailable).
  apkDownloadCount: number | null;
  // SECFIX-1 FIX-5: real SHA-256 of the picked APK (64 hex), from
  // /api/latest. Null when the release has no APK or the hash is not
  // available yet (old KV cache, oversize APK, hash failure) — the
  // detail page hides the line instead of showing a placeholder.
  // Optional so existing fixtures without the field keep compiling.
  apkSha256?: string | null;
  // Differential-update file (xdelta), when the release attaches one.
  // Null when there is none — the detail page renders the delta link
  // only when deltaUrl is present, so an absent field never shows a
  // dead link (e.g. old KV cache entries that predate the field).
  deltaUrl: string | null;
  deltaName: string | null;
  deltaSizeBytes: number | null;
  isNew: boolean;
}

export type ReleaseLoadStatus = 'loading' | 'ready' | 'not_found' | 'error';

export type ReleaseErrorReason = 'rate_limit' | 'network' | 'unknown';

export interface RepoReleaseState {
  status: ReleaseLoadStatus;
  release: ParsedRelease | null;
  errorReason: ReleaseErrorReason | null;
  errorMessage: string | null;
}

export type ReleasesMap = Record<string, RepoReleaseState>;

export interface ParsedReadme {
  exists: true;
  rawMarkdown: string;
  description: string | null;
  shortDescription: string | null;
  features: string[];
  installUsageMarkdown: string | null;
  htmlUrl: string;
}

export type ReadmeLoadStatus = 'loading' | 'ready' | 'not_found' | 'error';

export interface RepoReadmeState {
  status: ReadmeLoadStatus;
  exists: boolean;
  readme: ParsedReadme | null;
  errorReason: ReleaseErrorReason | null;
  errorMessage: string | null;
}

export type ReadmesMap = Record<string, RepoReadmeState>;
