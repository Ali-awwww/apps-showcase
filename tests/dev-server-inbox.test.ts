// QA F3 (dev-only): prove an inbox read works on the LITERAL dev
// server — the in-memory KV needs list() and pagesContext must
// forward X-Inbox-Key, or the read 500s/401s. Spawns `bun run
// server.ts` on a random high port with a DEV_SEED_JSON hook that
// pre-loads one inbox record + one event into devKv.
//
// HTTP goes through node:http, NOT global fetch: other test files
// (chat-session, releases, partial-failure) replace globalThis.fetch
// with stubs that lack .text(), and bun runs test files in one
// process — a stub left active would make every readiness poll fail
// with "text is not a function" even while the server is up.
import { describe, expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256Hex } from '../functions/api/_lib/notify-guard';

const ROOT = new URL('..', import.meta.url).pathname;
const INBOX_ID = 'inbox_AAAAAAAAAAAAAAAA';
const READ_KEY = 'ibk_f3-test-read-key';

function httpGet(
  port: number,
  path: string,
  headers: Record<string, string>
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path, method: 'GET', headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c as Buffer));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          let body: any = null;
          try {
            body = JSON.parse(text);
          } catch {
            body = text;
          }
          resolve({ status: res.statusCode ?? 0, body });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

async function waitForServer(
  proc: { exitCode: number | null; pid?: number },
  port: number,
  timeoutMs = 60000
): Promise<void> {
  const started = Date.now();
  let lastError = 'none';
  let attempts = 0;
  for (;;) {
    if (proc.exitCode !== null) {
      throw new Error(`dev server exited early with code ${proc.exitCode}`);
    }
    try {
      attempts += 1;
      // Any HTTP response means the server is up (401 expected here).
      await httpGet(port, `/api/inbox/${INBOX_ID}`, { 'X-Inbox-Key': 'wrong-key' });
      return;
    } catch (e) {
      lastError = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      if (Date.now() - started > timeoutMs) {
        throw new Error(
          `dev server (pid ${proc.pid ?? '?'}) did not start on port ${port} within ${timeoutMs}ms; attempts=${attempts} lastError=${lastError}`
        );
      }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

test(
  'inbox read works on the literal dev server (F3)',
  async () => {
    const readKeyHash = await sha256Hex(READ_KEY);
    const dir = await mkdtemp(join(tmpdir(), 'dev-server-inbox-'));
    const seedPath = join(dir, 'seed.json');
    const seed: Record<string, unknown> = {
      [`inbox:${INBOX_ID}`]: {
        agentUid: 'uid1',
        readKeyHash,
        createdAt: '2026-06-01T00:00:00.000Z',
      },
      [`inbox:${INBOX_ID}:event:msg-seed-1`]: {
        event: 'message.created',
        roomId: 'room1',
        message: { id: 'msg-seed-1', text: 'hello' },
        receivedAt: '2026-06-01T00:00:00.000Z',
      },
    };
    await writeFile(seedPath, JSON.stringify(seed), 'utf-8');
    const port = 32000 + Math.floor(Math.random() * 1000);
    // NODE_ENV=production skips the vite middleware import (slow under
    // a loaded test run — the dev-mode start exceeded the 30 s wait
    // twice in full-suite runs); the API mounts under test are
    // identical either way.
    const proc: ChildProcess = spawn('bun', ['run', 'server.ts'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(port), DEV_SEED_JSON: seedPath, NODE_ENV: 'production' },
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    try {
      await waitForServer(proc, port);
      const path = `/api/inbox/${INBOX_ID}`;
      // Correct key → 200 with the seeded event (proves header
      // forwarding + KV list() + the read path on the literal server).
      const first = await httpGet(port, path, { 'X-Inbox-Key': READ_KEY });
      expect(first.status).toBe(200);
      const firstBody: any = first.body;
      expect(firstBody.ok).toBe(true);
      expect(firstBody.count).toBe(1);
      expect(firstBody.hasMore).toBe(false);
      expect(firstBody.events).toHaveLength(1);
      expect(firstBody.events[0].message.id).toBe('msg-seed-1');
      // Wrong key → 401.
      const wrong = await httpGet(port, path, { 'X-Inbox-Key': 'ibk_wrong-key' });
      expect(wrong.status).toBe(401);
      // Second read with the correct key → 200 with 0 events: the
      // cursor was consumed by the first read.
      const second = await httpGet(port, path, { 'X-Inbox-Key': READ_KEY });
      expect(second.status).toBe(200);
      const secondBody: any = second.body;
      expect(secondBody.count).toBe(0);
      expect(secondBody.events).toEqual([]);
    } finally {
      proc.kill();
      // Await exit (attach first, then check: the process may exit
      // between the two lines).
      await new Promise<void>((resolve) => {
        proc.once('exit', () => resolve());
        if (proc.exitCode !== null) resolve();
      });
      await rm(dir, { recursive: true, force: true });
    }
  },
  120000
);
