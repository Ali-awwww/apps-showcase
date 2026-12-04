// Cycle 15, item 481 (MEDIUM) — SPA stale state on detail navigation.
//
// Root cause (RESEARCH-15 §1): App.tsx rendered <AppDetailPage> with
// NO key, so hash navigation reused the same instance; prevState
// (AppDetailPage.tsx:52) and expandedPrev (:77) are useState
// initialised once, with no useEffect on repo anywhere in the file,
// and loadPreviousReleases (:178) returns early unless state is
// idle/error — so a stale 'ready' Sadiq list could never re-fetch.
// Same-family staleness the same fix covers: the child ReleaseNotes
// compact `expanded` toggle, tag-keyed expandedPrev (same tag across
// apps auto-expands the wrong row), and the uncontrolled <details>
// open state (:843).
//
// Fix: one line — key={repo} on <AppDetailPage>. A remount resets all
// four stale states. REJECTED: a useEffect reset on repo inside
// AppDetailPage — more code, and it does NOT reset the <details> open
// state or the child ReleaseNotes state.
//
// These tests pin the key at source level (as other tests pin source
// facts). The real browser click-through (Sadiq → phone-agent) is the
// parent's job after publish — no live browser runs in this worktree.
import { readFileSync } from 'node:fs';

const APP_SOURCE = readFileSync(
  new URL('../src/App.tsx', import.meta.url),
  'utf8'
);
const DETAIL_SOURCE = readFileSync(
  new URL('../src/pages/AppDetailPage.tsx', import.meta.url),
  'utf8'
);

describe('481 — detail navigation remounts the page (key={repo})', () => {
  test('App.tsx renders <AppDetailPage> keyed by the resolved repo', () => {
    // The exact expression: the matched catalog repo when the hash
    // names a known app, the decoded hash segment otherwise — so an
    // unknown repo also remounts (and lands on the «not found» card
    // fresh, not on a previous app's list).
    expect(
      APP_SOURCE.includes(
        'key={matchedApp ? matchedApp.repo : decodedRepo}'
      )
    ).toBe(true);
    // The key sits on the AppDetailPage element itself, not on a
    // wrapper — only a key on this element remounts its state.
    const idx = APP_SOURCE.indexOf('<AppDetailPage');
    expect(idx).toBeGreaterThan(-1);
    const el = APP_SOURCE.slice(idx, idx + 400);
    expect(el.includes('key={matchedApp ? matchedApp.repo : decodedRepo}')).toBe(
      true
    );
  });

  test('the remount is the ONLY reset mechanism (no useEffect on repo)', () => {
    // The rejected alternative (a useEffect reset inside
    // AppDetailPage) must not creep back in: the file imports only
    // useState, and the stale states are plain useState with no
    // effect resetting them — so without the key there is no reset
    // at all, and with it the remount resets everything, including
    // the uncontrolled <details> and the child ReleaseNotes state.
    expect(DETAIL_SOURCE.includes("import { useState } from 'react'")).toBe(
      true
    );
    expect(DETAIL_SOURCE.includes('useEffect')).toBe(false);
  });
});
