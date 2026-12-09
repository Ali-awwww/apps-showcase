import { AppDefinition, FilterCategory } from '../types/app';

export const GITHUB_OWNER = 'Ali-awwww';
export const GITHUB_PROFILE_URL = `https://github.com/${GITHUB_OWNER}`;

export const FILTER_CATEGORIES: FilterCategory[] = [
  'الكل',
  'أدوات',
  'تسوق',
  'تطوير',
  'ألعاب',
];

export const APPS_CATALOG: AppDefinition[] = [
  {
    repo: 'phone-agent',
    name: 'وكيل الهاتف',
    category: 'أدوات',
    iconId: 'phone-agent',
    androidPackage: 'com.aistudio.phoneagent.wakeel',
    androidScheme: 'phoneagent',
  },
  {
    repo: 'abu-jrin-market',
    name: 'سوق قرية أبو جرين',
    category: 'تسوق',
    iconId: 'abu-jrin-market',
    // Live web version (verified 200, 2026-12-03): the repo deploys it via
    // the "نشر الموقع على GitHub Pages" workflow (deploy-pages.yml).
    webUrl: 'https://ali-awwww.github.io/abu-jrin-market/',
    // Not a game: the button reads "افتح نسخة الويب", not "العب على الويب".
    webLabel: 'افتح نسخة الويب',
    androidPackage: 'com.abujrin.market',
    // No androidScheme: the repo ships no AndroidManifest and its
    // capacitor.config.ts only sets server.androidScheme "https" (the
    // WebView serving scheme, not a deep link). No deep-link scheme is
    // declared anywhere, so there is no "Open the app" button for it.
  },
  {
    repo: '-Vibe-coding',
    name: 'فيب كودينغ',
    category: 'تطوير',
    iconId: '-Vibe-coding',
    androidPackage: 'com.aistudio.crashintelligence.vyfrip',
    // No androidScheme: the app declares no `vibecoding` scheme. Its only
    // custom scheme is its own package id, bound to host `auth` and the
    // fixed paths /recovery and /email-confirmation (OAuth callback) — a
    // generic open intent could never match it. No "Open the app" button.
  },
  {
    repo: '-AW',
    name: 'AW',
    category: 'أدوات',
    iconId: '-AW',
    androidPackage: 'com.aistudio.awplayer.kxmpzq',
    // No androidScheme: the manifest declares no custom URL scheme at
    // all (launcher + media session only). No "Open the app" button.
  },
  {
    // Present in the live deployed bundle but missing from this checkout —
    // restored here so a rebuild from this tree cannot silently drop it.
    // No custom URL scheme: the app declares none, so there is no
    // "Open the app" button for it (same as any app without androidScheme).
    repo: 'crash-diagnoser',
    name: 'مشخّص الكراش',
    category: 'أدوات',
    iconId: 'crash-diagnoser',
    androidPackage: 'com.aistudio.crashdiagnoser',
  },
  {
    // Cycle 40, backlog 564: the family 4-player mini-games app.
    // No androidScheme: the manifest at tag v1.0.0 declares no custom
    // URL scheme (launcher intent-filter only), so there is no
    // "Open the app" button for it. No webUrl: no web version exists.
    // No README.md at the tag either, so the card/detail description
    // sections stay hidden until the repo gains one.
    repo: 'family-games',
    name: 'تحدي العائلة',
    category: 'ألعاب',
    iconId: 'family-games',
    androidPackage: 'com.aistudio.familygames',
  },
  {
    // صديق المسلم — Mushaf app, restored to the showcase by Ali's
    // order 2026-12-09 (reverses the cycle-15 retirement). Lands in
    // «أدوات» — no new religious category, same reasoning as cycle 41.
    // No webUrl: no verified web version exists.
    repo: 'sadiq-al-muslim',
    name: 'صديق المسلم',
    category: 'أدوات',
    iconId: 'sadiq-al-muslim',
    androidPackage: 'com.sadiqalmuslim.app',
    androidScheme: 'sadiqalmuslim',
  },
  {
    // سباق المعلومات — quiz game, restored to the showcase by Ali's
    // order 2026-12-09 (reverses the cycle-15 retirement). Lands in
    // «ألعاب» — the old «إسلامي» category no longer exists
    // (AppCategory is أدوات/تسوق/تطوير/ألعاب). Web version verified
    // 200, 2026-12-09; the manifest declares the sibaqalmaalumat
    // deep-link scheme.
    repo: 'sibaq-al-maalumat',
    name: 'سباق المعلومات',
    category: 'ألعاب',
    iconId: 'sibaq-al-maalumat',
    webUrl: 'https://ali-awwww.github.io/sibaq-al-maalumat/',
    androidPackage: 'com.sibaqalmaalumat.app',
    androidScheme: 'sibaqalmaalumat',
  },
];

export function getRepoGithubUrl(repo: string): string {
  return `${GITHUB_PROFILE_URL}/${repo}`;
}

// Display/route slug for an app: the repo name without leading dashes.
// Repos such as "-AW" and "-Vibe-coding" start with a dash, which made
// detail links read "#/app/-AW". Links and share URLs use this clean slug;
// the router (App.tsx) still accepts the raw repo name too, so old
// "#/app/-AW" links keep working.
export function getAppRouteSlug(repo: string): string {
  return repo.replace(/^-+/, '');
}

/** Label of the web-version button: «العب على الويب» for games, or the
 * app's own webLabel when its web version is not a game (the market). */
export function getWebButtonLabel(app: AppDefinition): string {
  return app.webLabel ?? 'العب على الويب';
}

/** Short label of the web-version button, used ONLY in the card's button
 * row (AppCard). Measured with the real font (IBM Plex Sans Arabic 600
 * @14px, HarfBuzz-shaped): the full labels are 136.0px («العب على الويب»)
 * and 142.1px («افتح نسخة الويب») as natural button widths, but the row
 * grants the web button only 138px at 360 (two flex-1 buttons in a 286px
 * inner row) and 130px at viewport 484–537 on Android (three flex-1
 * buttons in a 410px inner row) — so the full text overflowed its
 * background by up to ~12px (cycle 6, backlog 293 + the QA-5 "web-button
 * zero margin at 360" note). The short label is 79.7px natural, so it
 * fits every grant with 50px+ of margin. The detail page keeps the full
 * labels — its buttons have room. */
export const WEB_BUTTON_SHORT_LABEL = 'الويب';
