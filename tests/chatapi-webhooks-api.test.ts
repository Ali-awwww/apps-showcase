// SPEC-CHATAPI-1.0.0 §9 F4 — webhook registration endpoint tests.
import { readFileSync } from 'node:fs';
import {
  generateWebhookSecret,
  handleCreateWebhook,
  handleDeleteWebhook,
} from '../functions/api/webhooks';
import {
  TEST_ENV,
  guardDepsFor,
  makeFakeKv,
  newFakeDb,
} from './helpers/chatapi-fake';

function seed(db: ReturnType<typeof newFakeDb>) {
  // SPEC-FIX2: the membership helper fetches the room doc first (room
  // missing -> not a member), so the seed needs the room itself.
  db.docs.set('rooms/room1', { creatorUid: 'uid1', code: 'CODE1', name: 'غرفة الاختبار' });
  db.docs.set('rooms/room1/members/mem1', { userId: 'uid1', status: 'approved' });
  db.docs.set('platformConfig/chatapi', { webhooksEnabled: true });
}

describe('handleCreateWebhook', () => {
  test('401 without an ID token; bot tokens cannot register', async () => {
    const db = newFakeDb();
    seed(db);
    const { kv } = makeFakeKv();
    const deps = guardDepsFor(db, kv);
    const noAuth = await handleCreateWebhook(
      TEST_ENV,
      { url: 'https://example.com/hook', rooms: ['room1'] },
      null,
      deps
    );
    expect(noAuth.status).toBe(401);
    const bot = await handleCreateWebhook(
      TEST_ENV,
      { url: 'https://example.com/hook', rooms: ['room1'] },
      'Bearer chat_abc',
      deps
    );
    expect(bot.status).toBe(401);
  });

  test('503 when the webhooks kill-switch is off', async () => {
    const db = newFakeDb();
    db.docs.set('rooms/room1/members/mem1', { userId: 'uid1', status: 'approved' });
    const { kv } = makeFakeKv();
    const res = await handleCreateWebhook(
      TEST_ENV,
      { url: 'https://example.com/hook', rooms: ['room1'] },
      'Bearer id-uid1',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(503);
  });

  test('400 for an SSRF-unsafe URL; 403 for a room the caller is not a member of', async () => {
    const db = newFakeDb();
    seed(db);
    const { kv } = makeFakeKv();
    const deps = guardDepsFor(db, kv);
    const badUrl = await handleCreateWebhook(
      TEST_ENV,
      { url: 'http://localhost:3000/hook', rooms: ['room1'] },
      'Bearer id-uid1',
      deps
    );
    expect(badUrl.status).toBe(400);
    const notMember = await handleCreateWebhook(
      TEST_ENV,
      { url: 'https://example.com/hook', rooms: ['room1', 'room2'] },
      'Bearer id-uid1',
      deps
    );
    expect(notMember.status).toBe(403);
  });

  test('creates the webhook + the server-only secret and returns the secret once', async () => {
    const db = newFakeDb();
    seed(db);
    const { kv } = makeFakeKv();
    const res = await handleCreateWebhook(
      TEST_ENV,
      { url: 'https://example.com/hook', rooms: ['room1'], name: 'خادمي' },
      'Bearer id-uid1',
      {
        ...guardDepsFor(db, kv),
        generateId: () => 'wh_test1',
        generateSecret: () => 'whsec_test-secret',
      }
    );
    expect(res.status).toBe(201);
    expect(res.payload.webhookId).toBe('wh_test1');
    expect(res.payload.secret).toBe('whsec_test-secret');
    const hook = db.docs.get('users/uid1/webhooks/wh_test1') as any;
    expect(hook.url).toBe('https://example.com/hook');
    expect(hook.rooms).toEqual(['room1']);
    expect(hook.status).toBe('active');
    expect(hook.enabled).toBe(true);
    // The server-side secret doc holds the raw secret (signing needs
    // it) plus its hash; it is never readable by clients (rules).
    const secretDoc = db.docs.get('webhookSecrets/wh_test1') as any;
    expect(secretDoc.secret).toBe('whsec_test-secret');
    expect(secretDoc.secretHash).not.toBe(undefined);
    expect(secretDoc.secretHash).not.toBe('whsec_test-secret');
    // The user doc must NOT contain the secret.
    expect(hook.secret).toBe(undefined);
  });
});

describe('handleDeleteWebhook', () => {
  test('deletes both docs; a second delete is 404; delete is not gated on the kill-switch', async () => {
    const db = newFakeDb();
    seed(db);
    db.docs.set('users/uid1/webhooks/wh_test1', { url: 'https://example.com/hook', rooms: ['room1'] });
    db.docs.set('webhookSecrets/wh_test1', { secret: 'whsec_x' });
    // Kill-switch OFF — delete must still work.
    db.docs.set('platformConfig/chatapi', { webhooksEnabled: false });
    const { kv } = makeFakeKv();
    const deps = guardDepsFor(db, kv);
    const res = await handleDeleteWebhook(TEST_ENV, { webhookId: 'wh_test1' }, 'Bearer id-uid1', deps);
    expect(res.status).toBe(200);
    expect(db.docs.has('users/uid1/webhooks/wh_test1')).toBe(false);
    expect(db.docs.has('webhookSecrets/wh_test1')).toBe(false);
    const again = await handleDeleteWebhook(TEST_ENV, { webhookId: 'wh_test1' }, 'Bearer id-uid1', deps);
    expect(again.status).toBe(404);
    // Another user's webhook cannot be deleted by uid1.
    db.docs.set('users/uid2/webhooks/wh_other', { url: 'https://example.com/hook', rooms: ['room1'] });
    const other = await handleDeleteWebhook(TEST_ENV, { webhookId: 'wh_other' }, 'Bearer id-uid1', deps);
    expect(other.status).toBe(404);
  });
});

// REV-B2: webhooks.ts must not depend on node:crypto — Cloudflare Pages
// Functions run without nodejs_compat, so a node: import would 500 in
// production while every Bun test stays green. WebCrypto only.
describe('webhooks.ts uses WebCrypto only (REV-B2)', () => {
  test('no node: import remains in functions/api/webhooks.ts', () => {
    const src = readFileSync(
      new URL('../functions/api/webhooks.ts', import.meta.url),
      'utf8'
    );
    expect(src).not.toContain('node:');
    expect(src).not.toContain('randomBytes');
    expect(src).not.toContain('createHash');
  });

  test('generateWebhookSecret is whsec_ + 43 base64url chars, unique per call', () => {
    const a = generateWebhookSecret();
    const b = generateWebhookSecret();
    expect(a).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(b).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
  });

  test('create without injected secret/id exercises the real WebCrypto path', async () => {
    const db = newFakeDb();
    seed(db);
    const { kv } = makeFakeKv();
    const res = await handleCreateWebhook(
      TEST_ENV,
      { url: 'https://example.com/hook', rooms: ['room1'] },
      'Bearer id-uid1',
      guardDepsFor(db, kv)
    );
    expect(res.status).toBe(201);
    const secret = res.payload.secret as string;
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    const webhookId = res.payload.webhookId as string;
    expect(webhookId).toMatch(/^wh_[A-Za-z0-9_-]+$/);
    const secretDoc = db.docs.get(`webhookSecrets/${webhookId}`) as any;
    expect(secretDoc.secret).toBe(secret);
    // SHA-256 hex of the secret (WebCrypto subtle digest).
    expect(secretDoc.secretHash).toMatch(/^[0-9a-f]{64}$/);
  });
});
