// SPEC-D1-1.0.0 D17 — bun:sqlite-backed D1 shim (DEV + TEST ONLY).
// Implements the D1DatabaseLike surface (prepare/bind/all/first/run/
// batch) over a local SQLite database running the real migration SQL,
// so `bun run dev` and `bun test` exercise the real D1 code path with
// zero Cloudflare auth. Must NEVER be imported by functions/ —
// production uses env.CHAT_DB. The shim runs each batch() inside a
// transaction, matching D1 semantics (any failure rolls all back).
import { Database } from 'bun:sqlite';
import { D1Error, type D1AllResult, type D1DatabaseLike, type D1PreparedStatement, type D1Result, type D1Value } from './d1.ts';

class SqliteStatement implements D1PreparedStatement {
  private params: D1Value[] = [];
  constructor(
    private db: Database,
    private sql: string
  ) {}

  bind(...params: D1Value[]): D1PreparedStatement {
    this.params = params;
    return this;
  }

  private runQuery<T>(mode: 'all' | 'get' | 'run'): T {
    try {
      const stmt = this.db.query(this.sql);
      const args = this.params.map((p) =>
        p instanceof ArrayBuffer ? new Uint8Array(p) : p
      );
      if (mode === 'all') return stmt.all(...(args as any[])) as T;
      if (mode === 'get') return stmt.get(...(args as any[])) as T;
      stmt.run(...(args as any[]));
      return undefined as T;
    } catch (e) {
      throw new D1Error(e instanceof Error ? e.message : String(e));
    }
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const row = this.runQuery<Record<string, unknown> | null | undefined>('get');
    if (row === null || row === undefined) return null;
    if (column !== undefined) return (row[column] as T) ?? null;
    return row as T;
  }

  async all<T = Record<string, unknown>>(): Promise<D1AllResult<T>> {
    const results = this.runQuery<T[]>('all') ?? [];
    return { success: true, results };
  }

  async run(): Promise<D1Result> {
    // bun:sqlite Statement.run returns { changes, lastInsertRowid }.
    try {
      const stmt = this.db.query(this.sql);
      const args = this.params.map((p) =>
        p instanceof ArrayBuffer ? new Uint8Array(p) : p
      );
      const info = stmt.run(...(args as any[])) as {
        changes: number;
        lastInsertRowid: number | bigint;
      };
      return {
        success: true,
        meta: {
          changes: info.changes,
          last_row_id: Number(info.lastInsertRowid),
        },
      };
    } catch (e) {
      throw new D1Error(e instanceof Error ? e.message : String(e));
    }
  }

  // Internal: execute without the D1Error wrap, for batch() so the
  // transaction rollback can distinguish failures.
  _execRaw(): { changes: number; lastInsertRowid: number | bigint } {
    const stmt = this.db.query(this.sql);
    const args = this.params.map((p) =>
      p instanceof ArrayBuffer ? new Uint8Array(p) : p
    );
    return stmt.run(...(args as any[])) as {
      changes: number;
      lastInsertRowid: number | bigint;
    };
  }
}

export interface SqliteD1 extends D1DatabaseLike {
  /** The underlying bun:sqlite database (tests may inspect it). */
  readonly db: Database;
  close(): void;
}

export function createSqliteD1(schemaSql = '', path = ':memory:'): SqliteD1 {
  const db = new Database(path);
  db.exec('PRAGMA foreign_keys = OFF');
  if (schemaSql.trim()) {
    try {
      db.exec(schemaSql);
    } catch (e) {
      db.close();
      throw new D1Error(
        e instanceof Error ? `schema apply failed: ${e.message}` : 'schema apply failed'
      );
    }
  }
  const d1: SqliteD1 = {
    db,
    close() {
      db.close();
    },
    prepare(sql: string): D1PreparedStatement {
      return new SqliteStatement(db, sql);
    },
    async batch(statements: D1PreparedStatement[]): Promise<D1Result[]> {
      const results: D1Result[] = [];
      try {
        db.exec('BEGIN');
        for (const stmt of statements) {
          if (stmt instanceof SqliteStatement) {
            const info = stmt._execRaw();
            results.push({
              success: true,
              meta: {
                changes: info.changes,
                last_row_id: Number(info.lastInsertRowid),
              },
            });
          } else {
            results.push(await stmt.run());
          }
        }
        db.exec('COMMIT');
        return results;
      } catch (e) {
        try {
          db.exec('ROLLBACK');
        } catch {
          // Already rolled back / no transaction — ignore.
        }
        throw new D1Error(e instanceof Error ? e.message : String(e));
      }
    },
  };
  return d1;
}
