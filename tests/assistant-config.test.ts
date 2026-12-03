// Cycle 7 — server.ts drift (backlog 262): the Functions endpoint and
// the local dev server share one repo list and one model chain. The dev
// server itself cannot be imported in a test (it starts listening on
// import), so this asserts the shared sources both files import —
// verified by grep in BUILD-7.md that both files import them and carry
// no local copies.
import { ALLOWED_REPOS } from '../functions/api/_lib/latest';
import { MODEL_FALLBACK_CHAIN } from '../functions/api/_lib/assistant-config';
import { APPS_CATALOG } from '../src/data/apps';

describe('shared assistant config (262)', () => {
  test('ALLOWED_REPOS is exactly the nine catalog repos', () => {
    expect(ALLOWED_REPOS.size).toBe(9);
    expect(APPS_CATALOG.length).toBe(9);
    for (const app of APPS_CATALOG) {
      expect(ALLOWED_REPOS.has(app.repo)).toBe(true);
    }
    // The three repos the dev server used to miss.
    expect(ALLOWED_REPOS.has('sadiq-al-muslim')).toBe(true);
    expect(ALLOWED_REPOS.has('sibaq-al-maalumat')).toBe(true);
    expect(ALLOWED_REPOS.has('crash-diagnoser')).toBe(true);
  });

  test('the shared model chain is the short production chain (2 models)', () => {
    expect([...MODEL_FALLBACK_CHAIN]).toEqual([
      'gemini-3.5-flash-lite',
      'gemini-3.8-flash',
    ]);
  });
});
