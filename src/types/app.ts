export type AppCategory = 'إسلامي' | 'أدوات' | 'تسوق' | 'تطوير';

export type FilterCategory = 'الكل' | AppCategory;

export type AppIconId =
  | 'muslim-assistant'
  | 'phone-agent'
  | 'abu-jrin-market'
  | '-Vibe-coding'
  | '-AW'
  | 'adhan-reminder'
  | 'sadiq-al-muslim'
  | 'sibaq-al-maalumat'
  | 'crash-diagnoser';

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
  /** Real screenshots of the app, as site paths under
   * public/screenshots/<repo>/ (e.g. "/screenshots/muslim-assistant/1.png").
   * The detail page renders the screenshots section ONLY when this list
   * is non-empty (cycle 6, backlog 257): with zero screenshots the
   * section stays hidden instead of showing a permanent empty box, per
   * the cycle-3 hide-empty-sections rule. Real screenshots come from
   * Ali's phone — never invent or generate placeholder images here. */
  screenshots?: string[];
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
