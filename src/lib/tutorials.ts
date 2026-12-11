// Launch item 8 — tutorials page content (SPEC-LAUNCH-ITEM8.md).
// Pure derivation of one tutorial section per app from the already
// loaded READMEs (src/services/readme.ts): what the app does
// (description), what it offers (features) and how to start, step by
// step (installUsageMarkdown — developer-only commands are already
// filtered at parse time). Nothing is invented: a gap is reported
// honestly instead of filled with made-up steps.
import type { AppDefinition, ReadmesMap } from '../types/app';

export type TutorialGap = 'no-readme' | 'no-steps';

export interface TutorialSection {
  app: AppDefinition;
  /** First README paragraph — what the app does. Null when no README. */
  description: string | null;
  /** Feature bullets from the README. Empty when none / no README. */
  features: string[];
  /** User-facing start steps from the README (install/usage sections).
   * Null when the README has no such section — the page says so. */
  stepsMarkdown: string | null;
  /** Why this tutorial is incomplete (null when it has steps). */
  gap: TutorialGap | null;
}

export function buildTutorialSections(
  apps: AppDefinition[],
  readmes: ReadmesMap
): TutorialSection[] {
  return apps.map((app) => {
    const state = readmes[app.repo];
    const readme =
      state?.status === 'ready' && state.readme ? state.readme : null;
    if (!readme) {
      return {
        app,
        description: null,
        features: [],
        stepsMarkdown: null,
        gap: 'no-readme',
      };
    }
    const stepsMarkdown = readme.installUsageMarkdown;
    return {
      app,
      description: readme.description,
      features: readme.features,
      stepsMarkdown,
      gap: stepsMarkdown ? null : 'no-steps',
    };
  });
}
