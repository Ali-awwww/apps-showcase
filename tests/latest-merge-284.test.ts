// Cycle 36, item 284 (LOW) — `mergeServerLatestIntoReleases` was an
// exported function in src/services/latest.ts that no caller ever used:
// the only grep hit in the whole repo was its own definition, and
// src/App.tsx loads releases through `fetchServerLatest` +
// `buildReleasesFromServer` only. The backlog offered two options —
// delete it, or employ it as a fallback on partial server failure.
// Deletion is the correct one, and these tests pin it:
//  - The client-side `ServerLatestApp` carries no per-repo fetch-error
//    flag (the server's `fetchError` IS on the wire — buildSnapshot
//    keeps it on every item and /api/latest returns `apps:
//    snapshot.items` verbatim — but the client type omits it), so
//    the merge cannot tell a failed repo from an app that
//    legitimately has no release — employing it would need a
//    client-type change, not a one-line wiring.
//  - Employing it would also mean fetching every repo's release from
//    the visitor's browser on any partial failure, reintroducing the
//    unauthenticated GitHub calls (60/hour, shared behind NAT) that
//    the server path exists to avoid. The readmes fallback in App.tsx
//    works only because the server DOES report per-repo readme errors.
//  - `buildReleasesFromServer` already marks a server-absent app
//    'not_found', so deleting the merge changes no user-visible
//    behaviour: nothing calls it, nothing can observe its absence.
// Written RED-first: every assertion below fails on the cycle-35 base
// (the export still exists there) and passes only after the deletion.
import { readFileSync } from 'node:fs';
import * as latest from '../src/services/latest';

const LATEST_SOURCE = readFileSync(
  new URL('../src/services/latest.ts', import.meta.url),
  'utf8'
);
const APP_SOURCE = readFileSync(
  new URL('../src/App.tsx', import.meta.url),
  'utf8'
);

describe('item 284 — mergeServerLatestIntoReleases is deleted', () => {
  test('the identifier is gone from src/services/latest.ts', () => {
    expect(LATEST_SOURCE).not.toContain('mergeServerLatestIntoReleases');
  });

  test('no caller references it from src/App.tsx', () => {
    expect(APP_SOURCE).not.toContain('mergeServerLatestIntoReleases');
  });

  test('the module no longer exports it at runtime', () => {
    expect(
      'mergeServerLatestIntoReleases' in latest
    ).toBe(false);
  });

  test('the live releases API is intact after the deletion', () => {
    expect(typeof latest.buildReleasesFromServer).toBe('function');
    expect(typeof latest.fetchServerLatest).toBe('function');
  });
});
