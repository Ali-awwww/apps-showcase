// Minimal typings for the globals the `bun test` runner injects
// (test/describe/expect/afterEach/afterAll). This is NOT a test framework
// dependency — `bun test` provides these at runtime with no install;
// this file only exists so `tsc --noEmit` can check the test files.
// Keep it to the matchers the tests actually use.
declare function test(
  name: string,
  fn: () => void | Promise<void>
): void;
declare function describe(name: string, fn: () => void): void;
declare function afterEach(fn: () => void | Promise<void>): void;
declare function afterAll(fn: () => void | Promise<void>): void;

interface ExpectMatchers {
  toBe(expected: unknown): void;
  toEqual(expected: unknown): void;
  toContain(item: unknown): void;
  toBeNull(): void;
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
