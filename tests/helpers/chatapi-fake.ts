// Shared fakes for the ChatAPI server-function tests: a Firestore REST
// backend backed by a Map, and an in-memory KV. No network, no secrets.
import {
  FIRESTORE_DATABASE_ID,
  plainToFirestoreFields,
  firestoreFieldsToPlain,
} from '../../functions/api/_lib/firestore-rest';

export const TEST_PROJECT = 'test-proj';

export const TEST_ENV = {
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
  patches: Array<{ path: string; data: Record<string, unknown> }>;
  creates: Array<{ path: string; data: Record<string, unknown> }>;
  deletes: string[];
}

export function wireDoc(path: string, data: Record<string, unknown>) {
  return {
    name: `projects/${TEST_PROJECT}/databases/${FIRESTORE_DATABASE_ID}/documents/${path}`,
    fields: plainToFirestoreFields(data),
  };
}

export function newFakeDb(): FakeDb {
  return { docs: new Map(), runQueryCalls: [], patches: [], creates: [], deletes: [] };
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
      const prefix = `rooms/${roomId}/${collectionId}/`;
      let docs = [...db.docs.entries()]
        .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
        .map(([p, data]) => ({ path: p, data }));
      const where = sq.where?.fieldFilter;
      if (where?.op === 'EQUAL') {
        const field = where.field?.fieldPath;
        const want = where.value?.stringValue;
        docs = docs.filter((d) => d.data[field] === want);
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
      // List: /documents/<collection>?pageSize=N
      if (url.includes('?pageSize=')) {
        const prefix = `${path}/`;
        const documents = [...db.docs.entries()]
          .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
          .map(([p, data]) => wireDoc(p, data));
        return json(200, { documents });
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
  return {
    store,
    puts,
    kv: {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string, opts?: any) => {
        store.set(k, v);
        puts.push(k);
      },
      delete: async (k: string) => {
        store.delete(k);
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
