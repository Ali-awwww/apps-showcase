// Minimal typings for the globals the `bun test` runner injects
// (test/describe/expect/afterEach/afterAll). This is NOT a test framework
// dependency — `bun test` provides these at runtime with no install;
// this file only exists so `tsc --noEmit` can check the test files.
// Keep it to the matchers the tests actually use.
declare function test(
  name: string,
  fn: () => void | Promise<void>,
  timeout?: number
): void;
declare function describe(name: string, fn: () => void): void;
declare function afterEach(fn: () => void | Promise<void>): void;
declare function afterAll(fn: () => void | Promise<void>): void;

// `mock` is NOT a Bun test global — it comes from 'bun:test', which has
// no types in this repo (tsconfig "types": ["vite/client"]). This minimal
// ambient declaration lets `tsc --noEmit` check the import; the runtime
// uses Bun's real implementation.
// NOTE: importing anything from 'bun:test' disables Bun's auto-injected
// test globals in that file, so a file that imports `mock` must also
// import test/describe/expect/beforeEach/afterEach explicitly — hence
// the full list below, mirroring the global declarations above.
declare module 'bun:test' {
  export const mock: {
    module(specifier: string, factory: () => Record<string, unknown>): void;
  };
  export function test(
    name: string,
    fn: () => void | Promise<void>,
    timeout?: number
  ): void;
  export function describe(name: string, fn: () => void): void;
  export function beforeEach(fn: () => void | Promise<void>): void;
  export function afterEach(fn: () => void | Promise<void>): void;
  export function afterAll(fn: () => void | Promise<void>): void;
  export function expect(actual: unknown): ExpectMatchers & {
    not: ExpectMatchers;
    rejects: ExpectMatchers;
  };
}

interface ExpectMatchers {
  toBe(expected: unknown): void;
  toEqual(expected: unknown): void;
  toContain(item: unknown): void;
  toBeNull(): void;
  toBeDefined(): void;
  toBeUndefined(): void;
  toBeTruthy(): void;
  toBeFalsy(): void;
  toBeGreaterThan(n: number): void;
  toBeGreaterThanOrEqual(n: number): void;
  toBeLessThan(n: number): void;
  toBeLessThanOrEqual(n: number): void;
  toMatch(pattern: string | RegExp): void;
  toHaveLength(n: number): void;
  toThrow(expected?: string | RegExp): void;
}

declare function expect(actual: unknown): ExpectMatchers & {
  not: ExpectMatchers;
  rejects: ExpectMatchers;
};

// SPEC-D1 D17 — the bun:sqlite D1 shim (functions/api/_lib/
// d1-sqlite-shim.ts) is dev/test-only. Bun provides the runtime; this
// minimal ambient declaration lets `tsc --noEmit` check the import,
// same pattern as 'bun:test' above.
declare module 'bun:sqlite' {
  export class Database {
    constructor(path?: string);
    exec(sql: string): void;
    query(sql: string): {
      all(...params: unknown[]): unknown[];
      get(...params: unknown[]): unknown;
      run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
    };
    close(): void;
  }
}

// Query-suffixed RoomPage import used by tests/room-page-layout.test.ts
// (Bun-only cache-busting so that file gets its own RoomPage instance;
// see the comment at that import). tsc cannot resolve a specifier with
// a query string, so this wildcard re-exports the real page module's
// types for it. Runtime behaviour is unchanged — Bun resolves the
// query-suffixed specifier to the same file as a distinct instance.
declare module '*?room-layout-mock' {
  const RoomPage: import('../src/pages/RoomPage').RoomPage;
  export { RoomPage };
}

// Same pattern for tests/chat-screen-comfort.test.ts
// ('?chat-screen-comfort-mock').
declare module '*?chat-screen-comfort-mock' {
  const RoomPage: import('../src/pages/RoomPage').RoomPage;
  export { RoomPage };
}

// Same pattern for tests/room-fullscreen.test.ts
// ('?room-fullscreen-mock').
declare module '*?room-fullscreen-mock' {
  const RoomPage: import('../src/pages/RoomPage').RoomPage;
  export { RoomPage };
}
