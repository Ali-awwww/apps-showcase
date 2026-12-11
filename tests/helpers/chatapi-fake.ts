// Shared fakes for the ChatAPI server-function tests: a Firestore REST
// backend backed by a Map, and an in-memory KV. No network, no secrets.
import {
  FIRESTORE_DATABASE_ID,
  plainToFirestoreFields,
  firestoreFieldsToPlain,
} from '../../functions/api/_lib/firestore-rest';

export const TEST_PROJECT = 'test-proj';

export const TEST_ENV = {
  // B3 (fix round D1-1.0.1): the Firestore fallback in
  // resolveChatStore is gated behind this flag (default OFF). The
  // fake-backend tests run with it ON so they can still drive the
  // Firestore reference store; production/preview must NEVER set it
  // (cutover checklist) — a missing CHAT_DB binding must 503 loudly.
  CHAT_ALLOW_FIRESTORE_FALLBACK: '1',
  FCM_SERVICE_ACCOUNT_JSON: JSON.stringify({
    project_id: TEST_PROJECT,
    client_email: 'sa@test.iam.gserviceaccount.com',
    private_key:
      '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBg==\n-----END PRIVATE KEY-----',
  }),
};

export interface FakeDb {
  docs: Map<string, Record<string, unknown>>;
  runQueryCalls: string[];
  // SPEC-FIX5 H3 — list calls, recorded like runQueryCalls so tests
  // can prove the read path uses list (and the KV fast path uses none).
  listCalls: string[];
  patches: Array<{ path: string; data: Record<string, unknown> }>;
  creates: Array<{ path: string; data: Record<string, unknown> }>;
  deletes: string[];
  // SPEC-FIX4 defect 6 — forced runQuery failure, per collectionId
  // (null = execute normally). Lets tests simulate a live backend
  // rejection (e.g. FAILED_PRECONDITION) for one collection only.
  runQueryErrorFor?: (
    collectionId: string
  ) => { status: number; body: any } | null;
  // SPEC-FIX5 H3 — forced runQuery emptiness, per collectionId
  // (true = return [] although docs exist). Simulates the proven live
  // systematic fault so H3 tests fail on runQuery-based code and pass
  // on list-based code.
  runQueryEmptyFor?: (collectionId: string) => boolean;
  // SPEC-FIX5 H3 — forced list failure, per collection path
  // (null = execute normally). Mirrors runQueryErrorFor for the
  // list-based read path (fail-closed: a failed list read is a 500).
  listErrorFor?: (collectionPath: string) => { status: number; body: any } | null;
}

export function wireDoc(path: string, data: Record<string, unknown>) {
  return {
    name: `projects/${TEST_PROJECT}/databases/${FIRESTORE_DATABASE_ID}/documents/${path}`,
    fields: plainToFirestoreFields(data),
  };
}

export function newFakeDb(): FakeDb {
  return { docs: new Map(), runQueryCalls: [], listCalls: [], patches: [], creates: [], deletes: [] };
}

export function makeFakeFetch(db: FakeDb) {
  return async (url: string, init?: RequestInit): Promise<any> => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const json = (status: number, payload: any) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
    });
    if (url.includes(':runQuery') && method === 'POST') {
      const parent: string = body.parent ?? '';
      const roomId = parent.split('/rooms/')[1]?.split('/')[0] ?? '';
      const sq = body.structuredQuery ?? {};
      const collectionId = sq.from?.[0]?.collectionId;
      db.runQueryCalls.push(`${roomId}/${collectionId}`);
      // SPEC-FIX4 defect 6 — forced failure hook (per collection).
      const forced = db.runQueryErrorFor?.(collectionId) ?? null;
      if (forced) return json(forced.status, forced.body);
      // SPEC-FIX5 H3 — forced emptiness hook (per collection): the
      // proven live systematic fault — runQuery returns [] although
      // docs exist. The read must not depend on runQuery.
      if (db.runQueryEmptyFor?.(collectionId)) return json(200, []);
      // SPEC-FIX4 defect 6 — index-faithful fake: Firestore rejects a
      // query that combines an equality filter on one field with an
      // orderBy on a DIFFERENT field unless a composite index exists
      // (Context7 /websites/cloud_google_firestore_native:
      // "If you need to run a compound query ... or if you need to sort
      // by a different field, you must create a manual index").
      // No composite index exists in this project, so the live backend
      // answers FAILED_PRECONDITION. A filter alone (membership leg 3)
      // and an orderBy alone (new messages shape) are served by the
      // automatic single-field indexes and execute normally.
      const where = sq.where?.fieldFilter;
      const orderBy: Array<{ field?: { fieldPath?: string } }> =
        sq.orderBy ?? [];
      if (
        where?.op === 'EQUAL' &&
        orderBy.some((o) => o.field?.fieldPath !== where.field?.fieldPath)
      ) {
        return json(400, {
          error: {
            code: 400,
            status: 'FAILED_PRECONDITION',
            message:
              'The query requires an index. You can create it here: https://console.firebase.google.com/',
          },
        });
      }
      const prefix = `rooms/${roomId}/${collectionId}/`;
      let docs = [...db.docs.entries()]
        .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
        .map(([p, data]) => ({ path: p, data }));
      if (where?.op === 'EQUAL') {
        const field = where.field?.fieldPath;
        const want = where.value?.stringValue;
        docs = docs.filter((d) => d.data[field] === want);
      }
      // SPEC-FIX5 §6 — orderBy-faithful fake: real Firestore EXCLUDES
      // documents missing ANY orderBy field ("An orderBy() clause
      // also filters for existence of the given fields"). The old
      // fake sorted ts-less message docs as 0 and returned them, so
      // the suite could pass while the live read returned []. Applies
      // to EVERY collection, not just messages; __name__ is present
      // on every doc by construction. A field present with a null
      // value still counts as present (Firestore includes it).
      const requiredFields = orderBy
        .map((o) => o.field?.fieldPath)
        .filter((f): f is string => typeof f === 'string' && f !== '__name__');
      if (requiredFields.length > 0) {
        docs = docs.filter((d) => requiredFields.every((f) => f in d.data));
      }
      if (collectionId === 'messages') {
        docs.sort((a, b) => {
          const ta = (a.data.ts as Date)?.getTime?.() ?? 0;
          const tb = (b.data.ts as Date)?.getTime?.() ?? 0;
          if (ta !== tb) return ta - tb;
          return a.path.localeCompare(b.path);
        });
        const startAt = sq.startAt;
        if (startAt?.values?.length === 2) {
          const ts = new Date(startAt.values[0].timestampValue).getTime();
          const refName: string = startAt.values[1].referenceValue ?? '';
          const refId = refName.split('/messages/')[1] ?? '';
          docs = docs.filter((d) => {
            const t = (d.data.ts as Date)?.getTime?.() ?? 0;
            const id = d.path.split('/').pop() ?? '';
            return t > ts || (t === ts && id >= refId);
          });
        }
      }
      const limit = typeof sq.limit === 'number' ? sq.limit : 100;
      docs = docs.slice(0, limit);
      return json(
        200,
        docs.map((d) => ({ document: wireDoc(d.path, d.data) }))
      );
    }
    const m = url.match(/\/documents\/(.+?)(\?.*)?$/);
    const path = m?.[1] ?? '';
    if (method === 'GET') {
      // List: /documents/<collection>?pageSize=N[&pageToken=offset]
      // REVIEW-FIX4 B1 — ListDocumentsResponse.documents is a proto3
      // repeated field: serializers OMIT it when empty, so a successful
      // list of an empty collection is HTTP 200 with `{}` — no
      // `documents` key. The fake MUST emit that exact shape, or the
      // suite stays blind to empty-list handling (as fix 4 was).
      // SPEC-FIX5 H3 — the fake honours pageSize + pageToken
      // (pageToken is a numeric offset) so firestoreRestListAll's
      // pagination loop is genuinely exercised, not just trusted.
      if (url.includes('?pageSize=')) {
        db.listCalls.push(path);
        const forcedList = db.listErrorFor?.(path) ?? null;
        if (forcedList) return json(forcedList.status, forcedList.body);
        const prefix = `${path}/`;
        const params = new URL(url).searchParams;
        const pageSize = Number(params.get('pageSize') ?? '100') || 100;
        const offset = Number(params.get('pageToken') ?? '0') || 0;
        const all = [...db.docs.entries()]
          .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
          .map(([p, data]) => wireDoc(p, data));
        const page = all.slice(offset, offset + pageSize);
        const next = offset + pageSize < all.length ? String(offset + pageSize) : undefined;
        if (page.length === 0) return json(200, {});
        return json(
          200,
          next ? { documents: page, nextPageToken: next } : { documents: page }
        );
      }
      const data = db.docs.get(path);
      if (!data) return json(404, { error: 'not found' });
      return json(200, wireDoc(path, data));
    }
    if (method === 'POST' && url.includes('?documentId=')) {
      const documentId = decodeURIComponent(
        new URL(url).searchParams.get('documentId') ?? ''
      );
      const fullPath = `${path}/${documentId}`;
      const data = firestoreFieldsToPlain(body?.fields);
      db.docs.set(fullPath, data);
      db.creates.push({ path: fullPath, data });
      return json(200, wireDoc(fullPath, data));
    }
    if (method === 'PATCH') {
      const existing = db.docs.get(path) ?? {};
      const patch = firestoreFieldsToPlain(body?.fields);
      db.docs.set(path, { ...existing, ...patch });
      db.patches.push({ path, data: patch });
      return json(200, wireDoc(path, db.docs.get(path)!));
    }
    if (method === 'DELETE') {
      db.docs.delete(path);
      db.deletes.push(path);
      return json(200, {});
    }
    return json(405, {});
  };
}

export function makeFakeKv() {
  const store = new Map<string, string>();
  const puts: string[] = [];
  // SPEC-INBOX §5 case 14 — every put call with its options, so tests
  // can assert the TTL option passed to put (e.g. expirationTtl).
  const putCalls: Array<{ key: string; value: string; opts?: any }> = [];
  return {
    store,
    puts,
    putCalls,
    kv: {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string, opts?: any) => {
        store.set(k, v);
        puts.push(k);
        putCalls.push({ key: k, value: v, opts });
      },
      delete: async (k: string) => {
        store.delete(k);
      },
      // SPEC-INBOX §2.6 — mirrors the real KV list contract:
      // { keys: [{ name }], list_complete, cursor }. Keys are
      // lexicographically sorted; cursor is an opaque offset.
      list: async (opts?: { prefix?: string; limit?: number; cursor?: string }) => {
        const prefix = opts?.prefix ?? '';
        const names = [...store.keys()]
          .filter((k) => k.startsWith(prefix))
          .sort();
        const offset = opts?.cursor ? Number(opts.cursor) || 0 : 0;
        const limit = opts?.limit;
        const page = limit
          ? names.slice(offset, offset + limit)
          : names.slice(offset);
        const nextOffset = offset + page.length;
        const list_complete = nextOffset >= names.length;
        return {
          keys: page.map((name) => ({ name })),
          list_complete,
          ...(list_complete ? {} : { cursor: String(nextOffset) }),
        };
      },
    },
  };
}

// Standard guard deps for the fake backend: ID tokens map to uids,
// access token is injected (no service-account exchange).
export function guardDepsFor(
  db: FakeDb,
  kv: any,
  nowMs = 1780000000000
) {
  return {
    fetchImpl: makeFakeFetch(db) as unknown as typeof fetch,
    accessToken: 'test-access-token',
    projectId: TEST_PROJECT,
    nowMs,
    kv,
    verifyIdToken: async (t: string) =>
      t === 'id-uid1'
        ? 'uid1'
        : t === 'id-uid2'
          ? 'uid2'
          : t === 'id-uid9'
            ? 'uid9'
            : null,
  };
}
