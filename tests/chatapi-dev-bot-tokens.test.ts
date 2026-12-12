// SPEC-DEVTOKENS-1.0.0 §8 — developer-issued bot tokens: POST/GET/DELETE
// /api/dev/bot-tokens. Fake Firestore REST; no real credentials, no token
// values ever asserted beyond their shape (raw text is never logged).
import { sha256Hex } from '../functions/api/_lib/notify-guard';
import {
  handleDeleteMessage,
  handleEditMessage,
  handleSendMessage,
} from '../functions/api/_lib/room-messages';
import { fetchRoomMessagesPage } from '../functions/api/_lib/room-messages';
import { createBotToken, revokeBotToken } from '../functions/api/bot-tokens';
import {
  createDevBotToken,
  listDevBotTokens,
  resolveTargetByUsername,
  revokeDevBotToken,
  validateDevUsername,
  verifyDeveloperUid,
} from '../functions/api/_lib/dev-bot-tokens';
import {
  TEST_ENV as ENV,
  guardDepsFor,
  makeFakeFetch,
  makeFakeKv,
  newFakeDb,
  type FakeDb,
} from './helpers/chatapi-fake';

const NOW = 1780000000000;
const T0 = new Date(NOW - 60000);
const DEV_UID = 'uid1';
const TARGET_UID = 'uid2';
const OTHER_UID = 'uid9';

async function seedWorld(opts: {
  readApiEnabled?: boolean;
  writeApiEnabled?: boolean;
  webhooksEnabled?: boolean;
  noDeveloperDoc?: boolean;
  devUidInDoc?: string;
  devIsDeveloper?: boolean;
  devStatus?: string;
  targetStatus?: string;
} = {}) {
  const db = newFakeDb();
  db.docs.set('platformConfig/chatapi', {
    readApiEnabled: opts.readApiEnabled ?? true,
    writeApiEnabled: opts.writeApiEnabled ?? true,
    webhooksEnabled: opts.webhooksEnabled ?? true,
  });
  if (!opts.noDeveloperDoc) {
    db.docs.set('platformConfig/developer', { uid: opts.devUidInDoc ?? DEV_UID });
  }
  db.docs.set(`users/${DEV_UID}`, {
    username: 'ali',
    usernameLower: 'ali',
    displayName: 'علي',
    isDeveloper: opts.devIsDeveloper ?? true,
    status: opts.devStatus ?? 'active',
  });
  db.docs.set(`users/${TARGET_UID}`, {
    username: 'frame',
    usernameLower: 'frame',
    displayName: 'فريم',
    status: opts.targetStatus ?? 'active',
  });
  db.docs.set(`users/${OTHER_UID}`, {
    username: 'khalid',
    usernameLower: 'khalid',
    displayName: 'خالد',
    isDeveloper: false,
    status: 'active',
  });
  db.docs.set(`usernames/${await sha256Hex('frame')}`, { uid: TARGET_UID });
  db.docs.set(`usernames/${await sha256Hex('khalid')}`, { uid: OTHER_UID });
  // room1: the target IS the creator (membership leg 1).
  db.docs.set('rooms/room1', {
    name: 'غرفة فريم',
    code: 'CODE1',
    creatorUid: TARGET_UID,
    createdAt: T0,
  });
  db.docs.set('rooms/room1/members/mem-target', {
    name: 'فريم',
    status: 'approved',
    roomCode: 'CODE1',
    isCreator: true,
    userId: TARGET_UID,
    createdAt: T0,
    updatedAt: T0,
  });
  db.docs.set('rooms/room1/messages/m1', {
    senderName: 'فريم',
    memberId: 'mem-target',
    senderUid: TARGET_UID,
    text: 'مرحباً',
    roomCode: 'CODE1',
    ts: T0,
  });
  // room2: the target is a plain approved member (membership leg 3 —
  // no users/{uid}/rooms pointer seeded on purpose).
  db.docs.set('rooms/room2', {
    name: 'غرفة ثانية',
    code: 'CODE2',
    creatorUid: DEV_UID,
    createdAt: T0,
  });
  db.docs.set('rooms/room2/members/mem2', {
    name: 'فريم',
    status: 'approved',
    roomCode: 'CODE2',
    userId: TARGET_UID,
    createdAt: T0,
    updatedAt: T0,
  });
  // room3: the developer is the creator; the target is NOT a member.
  db.docs.set('rooms/room3', {
    name: 'غرفة المطور',
    code: 'CODE3',
    creatorUid: DEV_UID,
    createdAt: T0,
  });
  const { kv, store } = makeFakeKv();
  return { db, kv, store };
}

type World = Awaited<ReturnType<typeof seedWorld>>;

function writeDepsFor(world: World, nowMs: number) {
  return {
    ...guardDepsFor(world.db, world.kv, nowMs),
    deliverFetch: (async () => ({ status: 200 })) as unknown as typeof fetch,
    sleep: async () => {},
  } as any;
}

function botTokenDocKeys(db: FakeDb): string[] {
  return [...db.docs.keys()].filter(
    (k) => k.startsWith('botTokens/') || k.startsWith(`users/${TARGET_UID}/botTokens/`)
  );
}

// Fake fetch that fails selected requests with HTTP 500, so a backend
// failure (not a missing doc) can be simulated without touching the
// shared fake helper.
function failPaths(
  db: FakeDb,
  match: (url: string, method: string) => boolean
) {
  const base = makeFakeFetch(db);
  const fn = async (url: string, init?: RequestInit): Promise<any> => {
    const method = (init?.method ?? 'GET').toUpperCase();
    if (match(url, method)) {
      return {
        ok: false,
        status: 500,
        json: async () => ({ error: { status: 'INTERNAL', message: 'boom' } }),
      };
    }
    return base(url, init);
  };
  return fn as unknown as typeof fetch;
}

async function createForTarget(
  world: World,
  body: Record<string, unknown>,
  auth: string | null = 'Bearer id-uid1',
  nowMs = NOW
) {
  return createDevBotToken(
    ENV,
    body,
    auth,
    guardDepsFor(world.db, world.kv, nowMs)
  );
}

describe('§8 cases 1–2 — username resolution + developer check (unit)', () => {
  test('1. frame / Frame / " FRAME " resolve to the same uid; unknown -> null', async () => {
    const world = await seedWorld();
    const { kv } = world;
    const d = guardDepsFor(world.db, kv);
    const { resolveRestDeps } = await import('../functions/api/_lib/notify-guard');
    const rest = await resolveRestDeps(ENV, d);
    expect(rest).not.toBe(null);
    for (const input of ['frame', 'Frame', ' FRAME ']) {
      const target = await resolveTargetByUsername(rest!, input);
      expect(target).not.toBe(null);
      expect(target!.uid).toBe(TARGET_UID);
      expect(target!.username).toBe('frame');
    }
    expect(await resolveTargetByUsername(rest!, 'ghost')).toBe(null);
    // Invalid shape never reaches the claim lookup.
    expect(await resolveTargetByUsername(rest!, 'x')).toBe(null);
    expect(await resolveTargetByUsername(rest!, 'a b')).toBe(null);
  });

  test('1b. validateDevUsername mirrors auth.ts constraints (2–32, pattern)', () => {
    expect(validateDevUsername('frame').valid).toBe(true);
    expect(validateDevUsername('Frame').usernameLower).toBe('frame');
    expect(validateDevUsername('  frame  ').usernameLower).toBe('frame');
    expect(validateDevUsername('x').valid).toBe(false);
    expect(validateDevUsername('x'.repeat(33)).valid).toBe(false);
    expect(validateDevUsername('a b').valid).toBe(false);
    expect(validateDevUsername('').valid).toBe(false);
  });

  test('2. developer check: real dev true; ordinary false; isDeveloper:false false; suspended false; doc missing false', async () => {
    const world = await seedWorld();
    const { kv } = world;
    const { resolveRestDeps } = await import('../functions/api/_lib/notify-guard');
    const rest = (await resolveRestDeps(ENV, guardDepsFor(world.db, kv)))!;
    expect((await verifyDeveloperUid(rest, DEV_UID)).ok).toBe(true);
    expect((await verifyDeveloperUid(rest, OTHER_UID)).ok).toBe(false);

    const notDevFlag = await seedWorld({ devUidInDoc: OTHER_UID });
    const rest2 = (await resolveRestDeps(
      ENV,
      guardDepsFor(notDevFlag.db, notDevFlag.kv)
    ))!;
    // platformConfig/developer points at uid9, but users/uid9 is not a developer.
    expect((await verifyDeveloperUid(rest2, OTHER_UID)).ok).toBe(false);

    const suspended = await seedWorld({ devStatus: 'suspended' });
    const rest3 = (await resolveRestDeps(
      ENV,
      guardDepsFor(suspended.db, suspended.kv)
    ))!;
    expect((await verifyDeveloperUid(rest3, DEV_UID)).ok).toBe(false);

    const noDoc = await seedWorld({ noDeveloperDoc: true });
    const rest4 = (await resolveRestDeps(ENV, guardDepsFor(noDoc.db, noDoc.kv)))!;
    expect((await verifyDeveloperUid(rest4, DEV_UID)).ok).toBe(false);
  });
});

describe('§8 case 4 — happy-path create', () => {
  test('4. 200 + raw token once + both docs with audit fields + reads immediately', async () => {
    const world = await seedWorld();
    const res = await createForTarget(world, {
      username: 'frame',
      name: 'رمز فريم للقراءة',
      rooms: ['room1'],
    });
    expect(res.status).toBe(200);
    const p = res.payload as any;
    expect(typeof p.token).toBe('string');
    expect(p.token.startsWith('chat_')).toBe(true);
    expect(typeof p.tokenId).toBe('string');
    expect(p.ownerUid).toBe(TARGET_UID);
    expect(p.ownerUsername).toBe('frame');
    expect(p.createdBy).toBe(DEV_UID);
    // No hash key is ever exposed in the create response.
    expect('tokenHash' in p).toBe(false);

    const hash = await sha256Hex(p.token);
    const hashDoc = world.db.docs.get(`botTokens/${hash}`) as any;
    expect(hashDoc).not.toBe(undefined);
    expect(hashDoc.uid).toBe(TARGET_UID);
    expect(hashDoc.tokenId).toBe(p.tokenId);
    expect(hashDoc.rooms).toEqual(['room1']);
    expect(hashDoc.revoked).toBe(false);
    expect(hashDoc.createdBy).toBe(DEV_UID);
    expect(hashDoc.createdVia).toBe('developer');
    expect(JSON.stringify(hashDoc)).not.toContain(p.token);
    const userDoc = world.db.docs.get(
      `users/${TARGET_UID}/botTokens/${p.tokenId}`
    ) as any;
    expect(userDoc).not.toBe(undefined);
    expect(userDoc.name).toBe('رمز فريم للقراءة');
    expect(userDoc.createdBy).toBe(DEV_UID);
    expect(userDoc.createdVia).toBe('developer');
    expect(JSON.stringify(userDoc)).not.toContain(p.token);

    // Best-effort audit log: written, and carries no raw token.
    const audit = [...world.db.docs.entries()].find(([k]) =>
      k.startsWith('developerLogs/')
    );
    expect(audit).not.toBe(undefined);
    const auditData = audit![1] as any;
    expect(auditData.action).toBe('dev-bot-token-created');
    expect(auditData.developerUid).toBe(DEV_UID);
    expect(auditData.targetUid).toBe(TARGET_UID);
    expect(auditData.targetUsername).toBe('frame');
    expect(auditData.tokenId).toBe(p.tokenId);
    expect(JSON.stringify(auditData)).not.toContain(p.token);

    // The token reads its scoped room immediately via verifyCaller.
    const { kv: kv2 } = makeFakeKv();
    const read = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      `Bearer ${p.token}`,
      guardDepsFor(world.db, kv2)
    );
    expect(read.status).toBe(200);
    expect((read.payload as any).messages.map((m: any) => m.id)).toEqual(['m1']);
  });
});

describe('§8 cases 5–11 — create negatives', () => {
  test('5. non-developer -> 403, nothing written, even for an existing username', async () => {
    const world = await seedWorld();
    const before = botTokenDocKeys(world.db);
    const res = await createForTarget(
      world,
      { username: 'frame', name: 'رمز', rooms: ['room1'] },
      'Bearer id-uid9'
    );
    expect(res.status).toBe(403);
    expect((res.payload as any).error).toBe('هذه العملية للمطوّر فقط.');
    expect(botTokenDocKeys(world.db)).toEqual(before);
  });

  test('6. unknown username -> 400, nothing written', async () => {
    const world = await seedWorld();
    const before = botTokenDocKeys(world.db);
    const res = await createForTarget(world, {
      username: 'ghost',
      name: 'رمز',
      rooms: [],
    });
    expect(res.status).toBe(400);
    expect((res.payload as any).error).toBe('المستخدم غير موجود.');
    expect(botTokenDocKeys(world.db)).toEqual(before);
  });

  test('7. room the target is not a member of -> 403, nothing written; room he created -> 200', async () => {
    const world = await seedWorld();
    const before = botTokenDocKeys(world.db);
    const denied = await createForTarget(world, {
      username: 'frame',
      name: 'رمز',
      rooms: ['room3'],
    });
    expect(denied.status).toBe(403);
    expect((denied.payload as any).error).toBe(
      'إحدى الغرف غير موجودة أو المستخدم ليس عضواً فيها.'
    );
    expect(botTokenDocKeys(world.db)).toEqual(before);
    const missing = await createForTarget(world, {
      username: 'frame',
      name: 'رمز',
      rooms: ['room_nope'],
    });
    expect(missing.status).toBe(403);
    expect(botTokenDocKeys(world.db)).toEqual(before);
    // Target is the creator of room1 (leg 1) and a plain member of room2 (leg 3).
    const ok1 = await createForTarget(world, {
      username: 'frame',
      name: 'رمز 1',
      rooms: ['room1'],
    });
    expect(ok1.status).toBe(200);
    const ok2 = await createForTarget(world, {
      username: 'frame',
      name: 'رمز 2',
      rooms: ['room2'],
    });
    expect(ok2.status).toBe(200);
  });

  test('8. 5 active max -> 409 on the 6th; after revoking one, a new one -> 200', async () => {
    const world = await seedWorld();
    const d = guardDepsFor(world.db, world.kv);
    for (let i = 0; i < 5; i++) {
      const res = await createDevBotToken(
        ENV,
        { username: 'frame', name: `رمز ${i}`, rooms: [] },
        'Bearer id-uid1',
        guardDepsFor(world.db, world.kv, NOW + i * 1000)
      );
      expect(res.status).toBe(200);
    }
    const sixth = await createForTarget(world, {
      username: 'frame',
      name: 'رمز 6',
      rooms: [],
    });
    expect(sixth.status).toBe(409);
    expect((sixth.payload as any).error).toBe(
      'وصل هذا الحساب إلى الحد الأقصى (5 رموز نشطة). أبطل رمزاً قديماً أولاً.'
    );
    const firstId = [...world.db.docs.keys()]
      .find((k) => k.startsWith(`users/${TARGET_UID}/botTokens/`))!
      .split('/')
      .pop()!;
    const revoked = await revokeDevBotToken(
      ENV,
      { username: 'frame', tokenId: firstId },
      'Bearer id-uid1',
      d
    );
    expect(revoked.status).toBe(200);
    const after = await createForTarget(world, {
      username: 'frame',
      name: 'رمز جديد',
      rooms: [],
    });
    expect(after.status).toBe(200);
  });

  test('9. suspended target account -> 403', async () => {
    const world = await seedWorld({ targetStatus: 'suspended' });
    const res = await createForTarget(world, {
      username: 'frame',
      name: 'رمز',
      rooms: [],
    });
    expect(res.status).toBe(403);
    expect((res.payload as any).error).toBe('الحساب موقوف حالياً.');
    expect(botTokenDocKeys(world.db)).toEqual([]);
  });

  test('10. chat_ token as caller identity -> 401; no header -> 401', async () => {
    const world = await seedWorld();
    const created = await createForTarget(world, {
      username: 'frame',
      name: 'رمز',
      rooms: [],
    });
    const token = (created.payload as any).token as string;
    const viaBot = await createForTarget(
      world,
      { username: 'frame', name: 'رمز', rooms: [] },
      `Bearer ${token}`
    );
    expect(viaBot.status).toBe(401);
    const noHeader = await createForTarget(
      world,
      { username: 'frame', name: 'رمز', rooms: [] },
      null
    );
    expect(noHeader.status).toBe(401);
    expect((noHeader.payload as any).error).toBe('يلزم تسجيل الدخول أولاً.');
  });

  test('11. readApiEnabled:false -> 503 on create, but list + revoke still work', async () => {
    const world = await seedWorld();
    const created = await createForTarget(world, {
      username: 'frame',
      name: 'رمز',
      rooms: [],
    });
    expect(created.status).toBe(200);
    const tokenId = (created.payload as any).tokenId as string;
    world.db.docs.set('platformConfig/chatapi', {
      readApiEnabled: false,
      writeApiEnabled: true,
      webhooksEnabled: true,
    });
    const blocked = await createForTarget(world, {
      username: 'frame',
      name: 'رمز آخر',
      rooms: [],
    });
    expect(blocked.status).toBe(503);
    expect((blocked.payload as any).error).toBe('واجهة القراءة متوقفة حالياً.');
    const d = guardDepsFor(world.db, world.kv);
    const listed = await listDevBotTokens(ENV, 'frame', 'Bearer id-uid1', d);
    expect(listed.status).toBe(200);
    const revoked = await revokeDevBotToken(
      ENV,
      { username: 'frame', tokenId },
      'Bearer id-uid1',
      d
    );
    expect(revoked.status).toBe(200);
  });

  test('11b. malformed body -> 400 before any identity check (spec §3.1 order)', async () => {
    const world = await seedWorld();
    const badName = await createForTarget(world, {
      username: 'frame',
      name: '   ',
      rooms: [],
    });
    expect(badName.status).toBe(400);
    const badUsername = await createForTarget(world, {
      username: 'a b',
      name: 'رمز',
      rooms: [],
    });
    expect(badUsername.status).toBe(400);
    expect((badUsername.payload as any).error).toBe('اسم المستخدم غير صالح.');
    const badRooms = await createForTarget(world, {
      username: 'frame',
      name: 'رمز',
      rooms: ['bad room!'],
    });
    expect(badRooms.status).toBe(400);
  });
});

describe('§8 cases 12–14 — list + revoke', () => {
  test('12. list returns metadata only, newest first, revoked shown; 400 unknown; 403 non-dev', async () => {
    const world = await seedWorld();
    const d = guardDepsFor(world.db, world.kv);
    // Dev-issued token (newest), owner token (middle), dev-issued (oldest, revoked).
    const first = await createDevBotToken(
      ENV,
      { username: 'frame', name: 'قديم', rooms: ['room1'] },
      'Bearer id-uid1',
      guardDepsFor(world.db, world.kv, NOW)
    );
    expect(first.status).toBe(200);
    const owner = await createBotToken(
      ENV,
      { name: 'رمز المالك', rooms: [] },
      'Bearer id-uid2',
      guardDepsFor(world.db, world.kv, NOW + 2500)
    );
    expect(owner.status).toBe(200);
    const second = await createDevBotToken(
      ENV,
      { username: 'frame', name: 'جديد', rooms: ['room2'] },
      'Bearer id-uid1',
      guardDepsFor(world.db, world.kv, NOW + 5000)
    );
    expect(second.status).toBe(200);
    const revoked = await revokeDevBotToken(
      ENV,
      { username: 'frame', tokenId: (first.payload as any).tokenId },
      'Bearer id-uid1',
      d
    );
    expect(revoked.status).toBe(200);

    const listed = await listDevBotTokens(ENV, 'frame', 'Bearer id-uid1', d);
    expect(listed.status).toBe(200);
    const p = listed.payload as any;
    expect(p.username).toBe('frame');
    expect(p.uid).toBe(TARGET_UID);
    expect(p.tokens).toHaveLength(3);
    // Newest first.
    expect(p.tokens[0].name).toBe('جديد');
    expect(p.tokens[1].name).toBe('رمز المالك');
    expect(p.tokens[2].name).toBe('قديم');
    expect(p.tokens[2].revoked).toBe(true);
    // Metadata only: no raw token text, no hash key anywhere.
    const serialized = JSON.stringify(p);
    expect(serialized).not.toContain('chat_');
    expect(serialized).not.toContain('tokenHash');
    // Dev-issued tokens carry the audit fields; owner tokens do not.
    expect(p.tokens[0].createdBy).toBe(DEV_UID);
    expect(p.tokens[0].createdVia).toBe('developer');
    expect('createdBy' in p.tokens[1]).toBe(false);
    expect('createdVia' in p.tokens[1]).toBe(false);
    expect(typeof p.tokens[0].createdAt).toBe('string');
    expect(p.tokens[0].lastUsedAt).toBe(null);

    const unknown = await listDevBotTokens(ENV, 'ghost', 'Bearer id-uid1', d);
    expect(unknown.status).toBe(400);
    expect((unknown.payload as any).error).toBe('المستخدم غير موجود.');
    const stranger = await listDevBotTokens(ENV, 'frame', 'Bearer id-uid9', d);
    expect(stranger.status).toBe(403);
  });

  test('13. dev revoke: 200 + both docs revoked + reads 401 after; cross-user 404; unknown 404', async () => {
    const world = await seedWorld();
    const d = guardDepsFor(world.db, world.kv);
    const created = await createForTarget(world, {
      username: 'frame',
      name: 'رمز',
      rooms: ['room1'],
    });
    const token = (created.payload as any).token as string;
    const tokenId = (created.payload as any).tokenId as string;

    // Cross-user: the same tokenId under a different username -> 404, nothing revoked.
    const cross = await revokeDevBotToken(
      ENV,
      { username: 'khalid', tokenId },
      'Bearer id-uid1',
      d
    );
    expect(cross.status).toBe(404);
    expect((cross.payload as any).error).toBe('الرمز غير موجود.');
    const { kv: kvBefore } = makeFakeKv();
    const stillReads = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      `Bearer ${token}`,
      guardDepsFor(world.db, kvBefore)
    );
    expect(stillReads.status).toBe(200);

    const unknown = await revokeDevBotToken(
      ENV,
      { username: 'frame', tokenId: 'nope' },
      'Bearer id-uid1',
      d
    );
    expect(unknown.status).toBe(404);

    const revoked = await revokeDevBotToken(
      ENV,
      { username: 'frame', tokenId },
      'Bearer id-uid1',
      d
    );
    expect(revoked.status).toBe(200);
    expect((revoked.payload as any).revoked).toBe(true);
    expect((revoked.payload as any).username).toBe('frame');
    const hash = await sha256Hex(token);
    expect((world.db.docs.get(`botTokens/${hash}`) as any).revoked).toBe(true);
    expect(
      (world.db.docs.get(`users/${TARGET_UID}/botTokens/${tokenId}`) as any)
        .revoked
    ).toBe(true);
    const { kv: kvAfter } = makeFakeKv();
    const readAfter = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      `Bearer ${token}`,
      guardDepsFor(world.db, kvAfter)
    );
    expect(readAfter.status).toBe(401);
  });

  test('14. owner revokes a developer-issued token via DELETE /api/bot-tokens', async () => {
    const world = await seedWorld();
    const created = await createForTarget(world, {
      username: 'frame',
      name: 'رمز',
      rooms: ['room1'],
    });
    const tokenId = (created.payload as any).tokenId as string;
    const d = guardDepsFor(world.db, world.kv);
    const revoked = await revokeBotToken(ENV, { tokenId }, 'Bearer id-uid2', d);
    expect(revoked.status).toBe(200);
  });
});

describe('§8 case 15 — write parity of a developer-issued token', () => {
  test('15. sends/edits/deletes as the target, same rate limits and kill-switch', async () => {
    const world = await seedWorld();
    const created = await createForTarget(world, {
      username: 'frame',
      name: 'رمز',
      rooms: ['room1'],
    });
    const token = (created.payload as any).token as string;
    const auth = `Bearer ${token}`;

    const sent = await handleSendMessage(
      ENV,
      { roomId: 'room1', text: 'مرحباً من فريم' },
      auth,
      writeDepsFor(world, NOW)
    );
    expect(sent.status).toBe(201);
    const msg = (sent.payload as any).message;
    // The response message carries the sender's display name; the uid
    // is proven on the stored doc below (the API payload omits it,
    // exactly as for owner tokens — SPEC §6 parity).
    expect(msg.senderName).toBe('فريم');
    expect(msg.text).toBe('مرحباً من فريم');
    const stored = world.db.docs.get(`rooms/room1/messages/${msg.id}`) as any;
    expect(stored).not.toBe(undefined);
    expect(stored.senderUid).toBe(TARGET_UID);

    // Second send under 2 s -> 429.
    const fast = await handleSendMessage(
      ENV,
      { roomId: 'room1', text: 'سريعة' },
      auth,
      writeDepsFor(world, NOW + 1000)
    );
    expect(fast.status).toBe(429);

    // Edit + delete as the target.
    const edited = await handleEditMessage(
      ENV,
      { roomId: 'room1', messageId: msg.id, text: 'نص معدل' },
      auth,
      writeDepsFor(world, NOW + 3000)
    );
    expect(edited.status).toBe(200);
    expect((world.db.docs.get(`rooms/room1/messages/${msg.id}`) as any).text).toBe(
      'نص معدل'
    );
    const deleted = await handleDeleteMessage(
      ENV,
      { roomId: 'room1', messageId: msg.id },
      auth,
      writeDepsFor(world, NOW + 6000)
    );
    expect(deleted.status).toBe(200);
    expect(world.db.docs.get(`rooms/room1/messages/${msg.id}`)).toBe(undefined);
  });

  test('15b. daily cap: 101st send -> 429', async () => {
    const world = await seedWorld();
    const created = await createForTarget(world, {
      username: 'frame',
      name: 'رمز',
      rooms: ['room1'],
    });
    const token = (created.payload as any).token as string;
    const hash = await sha256Hex(token);
    world.store.set(`writes:room:room1:2026-05-28`, '2000');
    const capped = await handleSendMessage(
      ENV,
      { roomId: 'room1', text: 'بعد الحد' },
      `Bearer ${token}`,
      writeDepsFor(world, NOW + 60000)
    );
    expect(capped.status).toBe(429);
  });

  test('15c. writeApiEnabled:false -> 503 on send (read still works)', async () => {
    const world = await seedWorld({ writeApiEnabled: false });
    const created = await createForTarget(world, {
      username: 'frame',
      name: 'رمز',
      rooms: ['room1'],
    });
    const token = (created.payload as any).token as string;
    const blocked = await handleSendMessage(
      ENV,
      { roomId: 'room1', text: 'محظور' },
      `Bearer ${token}`,
      writeDepsFor(world, NOW)
    );
    expect(blocked.status).toBe(503);
    const { kv } = makeFakeKv();
    const read = await fetchRoomMessagesPage(
      ENV,
      { roomId: 'room1' },
      `Bearer ${token}`,
      guardDepsFor(world.db, kv)
    );
    expect(read.status).toBe(200);
  });
});

describe('§8 case 16 — backend failures', () => {
  test('16a. Firestore read failure during create -> 500, no 200', async () => {
    const world = await seedWorld();
    const deps = {
      ...guardDepsFor(world.db, world.kv),
      fetchImpl: failPaths(
        world.db,
        (url, method) => method === 'GET' && url.includes('/usernames/')
      ),
    };
    const res = await createDevBotToken(
      ENV,
      { username: 'frame', name: 'رمز', rooms: [] },
      'Bearer id-uid1',
      deps
    );
    expect(res.status).toBe(500);
    expect(botTokenDocKeys(world.db)).toEqual([]);
  });

  test('16b. failed revoke patch -> 503, no false 200', async () => {
    const world = await seedWorld();
    const created = await createForTarget(world, {
      username: 'frame',
      name: 'رمز',
      rooms: [],
    });
    const tokenId = (created.payload as any).tokenId as string;
    const deps = {
      ...guardDepsFor(world.db, world.kv),
      fetchImpl: failPaths(
        world.db,
        (url, method) =>
          method === 'PATCH' && url.includes(`/users/${TARGET_UID}/botTokens/`)
      ),
    };
    const res = await revokeDevBotToken(
      ENV,
      { username: 'frame', tokenId },
      'Bearer id-uid1',
      deps
    );
    expect(res.status).toBe(503);
    expect(
      (world.db.docs.get(`users/${TARGET_UID}/botTokens/${tokenId}`) as any)
        .revoked
    ).toBe(false);
  });
});
