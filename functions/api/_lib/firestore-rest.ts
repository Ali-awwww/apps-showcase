// SPEC-NOTIF-1.0.0 §3.2 + SPEC-CHATAPI-1.0.0 §3.2 — Firestore REST access
// with a service-account OAuth2 token (no Admin SDK, no Cloud Functions).
// Pure value conversion + thin REST wrappers; every call takes its deps
// explicitly so tests inject a fake fetch and a fake token.
const FIRESTORE_BASE = 'https://firestore.googleapis.com/v1';

// SPEC-FIX1-1.0.0 defect 1 — this project has NO default database;
// the only Firestore database is the named one below (also in
// firebase-applet-config.json as firestoreDatabaseId). Every REST path
// is built from this id; the default-database id must never appear in
// functions/.
export const FIRESTORE_DATABASE_ID =
  'ai-studio-appsshowcase-c88ca0ec-1bfc-46ec-976e-4726fce9b74e';

export interface FirestoreRestDeps {
  fetchImpl?: typeof fetch;
  accessToken: string;
  projectId: string;
  // Optional override (e.g. FIRESTORE_DATABASE_ID env); defaults to
  // the named database above.
  databaseId?: string;
}

// SPEC-FIX4-1.0.0 defect 6 — a failed Firestore REST call is an error,
// never a silent empty answer. The old helpers returned [] / null on
// ANY non-200, so a live FAILED_PRECONDITION rejection on the messages
// query surfaced as "200 + empty messages". Callers catch this (and
// only this) and answer 500; genuinely-missing docs (404) still
// return null from GetDoc.
export class FirestoreRestError extends Error {
  readonly status: number;
  // Firestore error status string when the backend supplied one
  // (e.g. 'FAILED_PRECONDITION', 'NOT_FOUND', 'INTERNAL').
  readonly firestoreStatus?: string;
  constructor(status: number, firestoreStatus?: string) {
    // REVIEW-FIX4 N5 — include the Firestore status in the message so
    // server-side logs carry the diagnosable token (e.g.
    // FAILED_PRECONDITION); the message is never serialized into a
    // client response (handlers answer with generic Arabic strings).
    super(
      `Firestore REST request failed with HTTP ${status}${firestoreStatus ? ` (${firestoreStatus})` : ''}`
    );
    this.name = 'FirestoreRestError';
    this.status = status;
    this.firestoreStatus = firestoreStatus;
  }
}

function firestoreErrorStatus(body: any): string | undefined {
  const s = body?.error?.status;
  return typeof s === 'string' ? s : undefined;
}

export function databaseIdOf(deps: FirestoreRestDeps): string {
  return deps.databaseId ?? FIRESTORE_DATABASE_ID;
}

export interface FirestoreDoc {
  id: string;
  data: Record<string, unknown>;
}

function docUrl(deps: FirestoreRestDeps, path: string): string {
  const clean = path.replace(/^\/+/, '');
  return `${FIRESTORE_BASE}/projects/${deps.projectId}/databases/${databaseIdOf(deps)}/documents/${clean}`;
}

function authHeaders(deps: FirestoreRestDeps): Record<string, string> {
  return { Authorization: `Bearer ${deps.accessToken}` };
}

export function firestoreFieldsToPlain(
  fields: Record<string, any> | undefined
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields) return out;
  for (const [key, value] of Object.entries(fields)) {
    out[key] = firestoreValueToPlain(value);
  }
  return out;
}

export function firestoreValueToPlain(value: any): unknown {
  if (!value || typeof value !== 'object') return null;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('booleanValue' in value) return Boolean(value.booleanValue);
  if ('nullValue' in value) return null;
  if ('timestampValue' in value) return new Date(value.timestampValue);
  if ('arrayValue' in value) {
    const values = value.arrayValue.values ?? [];
    return values.map((v: any) => firestoreValueToPlain(v));
  }
  if ('mapValue' in value) {
    return firestoreFieldsToPlain(value.mapValue.fields);
  }
  if ('referenceValue' in value) return value.referenceValue;
  return null;
}

export function plainToFirestoreValue(value: unknown): any {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    return Number.isInteger(value)
      ? { integerValue: String(value) }
      : { doubleValue: value };
  }
  if (value instanceof Date) {
    return { timestampValue: value.toISOString() };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(plainToFirestoreValue) } };
  }
  if (typeof value === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      fields[k] = plainToFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

export function plainToFirestoreFields(
  data: Record<string, unknown>
): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(data)) {
    fields[k] = plainToFirestoreValue(v);
  }
  return fields;
}

function docIdFromName(name: string): string {
  const parts = name.split('/');
  return parts[parts.length - 1] ?? name;
}

async function restJson(
  deps: FirestoreRestDeps,
  url: string,
  init: RequestInit
): Promise<{ status: number; body: any }> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const res = await fetchImpl(url, {
    ...init,
    headers: { ...(init.headers ?? {}), ...authHeaders(deps) },
  });
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

// GET one document; null when it does not exist (404). Any other
// failure throws FirestoreRestError (SPEC-FIX4) — a backend failure
// must not masquerade as "missing".
export async function firestoreRestGetDoc(
  deps: FirestoreRestDeps,
  path: string
): Promise<FirestoreDoc | null> {
  const { status, body } = await restJson(deps, docUrl(deps, path), {
    method: 'GET',
  });
  if (status === 404) return null;
  if (status !== 200 || !body?.name) {
    throw new FirestoreRestError(status, firestoreErrorStatus(body));
  }
  return {
    id: docIdFromName(body.name),
    data: firestoreFieldsToPlain(body.fields),
  };
}

// Structured query under one parent path (collectionId + filters).
// Returns docs in the order the query asks for.
export async function firestoreRestRunQuery(
  deps: FirestoreRestDeps,
  parentPath: string,
  structuredQuery: Record<string, unknown>
): Promise<FirestoreDoc[]> {
  const url = `${FIRESTORE_BASE}/projects/${deps.projectId}/databases/${databaseIdOf(deps)}/documents:runQuery`;
  const { status, body } = await restJson(deps, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      parent: `projects/${deps.projectId}/databases/${databaseIdOf(deps)}/documents/${parentPath.replace(/^\/+/, '')}`,
      structuredQuery,
    }),
  });
  if (status !== 200 || !Array.isArray(body)) {
    throw new FirestoreRestError(status, firestoreErrorStatus(body));
  }
  const docs: FirestoreDoc[] = [];
  for (const row of body) {
    const doc = row?.document;
    if (!doc?.name) continue;
    docs.push({
      id: docIdFromName(doc.name),
      data: firestoreFieldsToPlain(doc.fields),
    });
  }
  return docs;
}

// List the direct children of a collection (no filter). Used for small
// owner subcollections (botTokens, webhooks) and room members.
export async function firestoreRestList(
  deps: FirestoreRestDeps,
  collectionPath: string,
  pageSize = 100
): Promise<FirestoreDoc[]> {
  const url = `${docUrl(deps, collectionPath)}?pageSize=${pageSize}`;
  const { status, body } = await restJson(deps, url, { method: 'GET' });
  // REVIEW-FIX4 B1 — ListDocumentsResponse.documents is a proto3
  // repeated field: serializers OMIT it when empty, so a successful list
  // of an empty collection is HTTP 200 with `{}`. A MISSING documents
  // field on 200 is an empty list; only a non-200, or a PRESENT but
  // non-array documents, is a failure.
  if (status !== 200 || (body?.documents !== undefined && !Array.isArray(body.documents))) {
    throw new FirestoreRestError(status, firestoreErrorStatus(body));
  }
  return (body?.documents ?? []).map((doc: any) => ({
    id: docIdFromName(doc.name),
    data: firestoreFieldsToPlain(doc.fields),
  }));
}

// SPEC-FIX5 H3 — list ALL direct children of a collection, following
// nextPageToken until exhausted. The messages read must see every doc
// in the room to sort + page in memory (a single list page is capped
// at pageSize, and the list order is document-name order, not ts
// order). Same fail-closed semantics as firestoreRestList: a non-200,
// or a present-but-non-array documents field, throws
// FirestoreRestError; a missing documents field on 200 is an empty
// page. Rooms hold tens–hundreds of messages, so a full list costs
// one Firestore read per message doc per API call; the KV fast path
// still short-circuits unchanged polls and the coarse rate limit
// bounds the call rate.
export async function firestoreRestListAll(
  deps: FirestoreRestDeps,
  collectionPath: string,
  pageSize = 100
): Promise<FirestoreDoc[]> {
  const docs: FirestoreDoc[] = [];
  let pageToken: string | undefined;
  do {
    const query = new URLSearchParams({ pageSize: String(pageSize) });
    if (pageToken) query.set('pageToken', pageToken);
    const url = `${docUrl(deps, collectionPath)}?${query}`;
    const { status, body } = await restJson(deps, url, { method: 'GET' });
    if (status !== 200 || (body?.documents !== undefined && !Array.isArray(body.documents))) {
      throw new FirestoreRestError(status, firestoreErrorStatus(body));
    }
    docs.push(
      ...(body?.documents ?? []).map((doc: any) => ({
        id: docIdFromName(doc.name),
        data: firestoreFieldsToPlain(doc.fields),
      }))
    );
    pageToken =
      typeof body?.nextPageToken === 'string' && body.nextPageToken !== ''
        ? body.nextPageToken
        : undefined;
  } while (pageToken);
  return docs;
}

// PATCH (merge) a document; updateMask lists the fields to write.
export async function firestoreRestPatch(
  deps: FirestoreRestDeps,
  path: string,
  data: Record<string, unknown>
): Promise<boolean> {
  const mask = Object.keys(data)
    .map((k) => `updateMask.fieldPaths=${encodeURIComponent(k)}`)
    .join('&');
  const url = mask ? `${docUrl(deps, path)}?${mask}` : docUrl(deps, path);
  const { status } = await restJson(deps, url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: plainToFirestoreFields(data) }),
  });
  return status === 200;
}

// Create a document with a fixed id inside a collection.
export async function firestoreRestCreate(
  deps: FirestoreRestDeps,
  collectionPath: string,
  documentId: string,
  data: Record<string, unknown>
): Promise<boolean> {
  const url = `${docUrl(deps, collectionPath)}?documentId=${encodeURIComponent(documentId)}`;
  const { status } = await restJson(deps, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: plainToFirestoreFields(data) }),
  });
  return status === 200;
}

export async function firestoreRestDelete(
  deps: FirestoreRestDeps,
  path: string
): Promise<boolean> {
  const { status } = await restJson(deps, docUrl(deps, path), {
    method: 'DELETE',
  });
  return status === 200;
}
