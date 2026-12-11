// SPEC-D1-1.0.0 §5/§6 — Cloudflare D1 binding surface (Worker API).
// This module is the single place that knows the D1 API shape
// (prepare/bind/all/first/run/batch) and the fail-closed error type.
// It never imports bun:sqlite — the sqlite shim lives in
// d1-sqlite-shim.ts (dev/test only) and implements this same surface.
// Context7: /llmstxt/developers_cloudflare_d1_llms-full_txt —
// D1Database.prepare(sql), .bind(...params), .first(), .all(),
// .run(), .batch(statements); batch is one transaction: any failure
// rolls the whole batch back.

// D1 values: TEXT / INTEGER / REAL / BLOB / NULL. Timestamps are
// INTEGER epoch ms (SPEC D2); JSON is TEXT (D3); booleans INTEGER 0/1.
export type D1Value = string | number | null | Uint8Array | ArrayBuffer;

export interface D1Result {
  success: boolean;
  meta?: {
    duration?: number;
    changes?: number;
    last_row_id?: number | string;
    rows_read?: number;
    rows_written?: number;
    size_after?: number;
  };
}

export interface D1AllResult<T = Record<string, unknown>> extends D1Result {
  results: T[];
}

export interface D1PreparedStatement {
  bind(...params: D1Value[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1AllResult<T>>;
  run(): Promise<D1Result>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
  exec?(sql: string): Promise<D1Result>;
}

// SPEC-D1 D19 — mirrors FirestoreRestError (SPEC-FIX4 defect 6): a
// failed D1 read/write is a 500, never a silent empty list / wrong
// 404 / wrong 403. Callers catch this (and only this) and answer 500.
export class D1Error extends Error {
  readonly status: number;
  constructor(message: string, status = 500) {
    super(`D1 request failed: ${message}`);
    this.name = 'D1Error';
    this.status = status;
  }
}

// The Pages Functions binding name (SPEC D1). Production uses
// env.CHAT_DB; missing binding -> null -> the handler answers 503
// (same fail-closed pattern as resolveRestDeps).
export function getD1Binding(env: any): D1DatabaseLike | null {
  const db = env?.CHAT_DB;
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
    return null;
  }
  return db as D1DatabaseLike;
}

// --- Row mapping helpers (D2/D3) -------------------------------------------
// D1 rows carry INTEGER ms / TEXT JSON / INTEGER 0/1; the handlers work
// with Firestore-shaped docs (Date values, arrays, booleans), so the
// store maps at the boundary and nothing else in the codebase changes.

export function msToDate(ms: number | null | undefined): Date | null {
  return typeof ms === 'number' ? new Date(ms) : null;
}

export function dateToMs(d: unknown): number | null {
  return d instanceof Date ? d.getTime() : null;
}

export function jsonParseArray(value: unknown): string[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string')
      : [];
  } catch {
    return [];
  }
}

export function jsonStringify(value: unknown): string {
  return JSON.stringify(value ?? []);
}

// Copy a value into a Firestore-shaped doc `data` object only when it
// is present (not null/undefined) — Firestore docs omit absent fields,
// and handlers test presence ('mentions' in data, avatar fields).
export function putIfPresent(
  data: Record<string, unknown>,
  key: string,
  value: unknown
): void {
  if (value !== null && value !== undefined) data[key] = value;
}

export function bool01(value: unknown): number {
  return value === true || value === 1 ? 1 : 0;
}

export function intToBool(value: unknown): boolean | undefined {
  if (value === 1) return true;
  if (value === 0) return false;
  return undefined;
}
