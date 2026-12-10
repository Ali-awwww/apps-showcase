// REVIEW-FIX1 nits 1+2 (RED first) — the FIRESTORE_DATABASE_ID env
// override path:
// (1) restDepsFor / resolveRestDeps must carry a set env var through so
// REST URLs use that database id; unset must fall back to the named DB.
// (2) an empty-string env var must be treated as unset — it must never
// build a malformed `databases//documents/...` URL.
import {
  FIRESTORE_DATABASE_ID,
  databaseIdOf,
  firestoreRestGetDoc,
} from '../functions/api/_lib/firestore-rest';
import {
  restDepsFor,
  resolveRestDeps,
} from '../functions/api/_lib/notify-guard';
import { TEST_ENV as ENV, TEST_PROJECT } from './helpers/chatapi-fake';

const NAMED_DB = 'ai-studio-appsshowcase-c88ca0ec-1bfc-46ec-976e-4726fce9b74e';
const OTHER_DB = 'other-test-db';
const NOW = 1780000000000;

function envWithDb(value: string | undefined): Record<string, unknown> {
  const env: Record<string, unknown> = { ...ENV };
  if (value === undefined) delete env.FIRESTORE_DATABASE_ID;
  else env.FIRESTORE_DATABASE_ID = value;
  return env;
}

async function makeValidServiceAccountEnv(): Promise<Record<string, unknown>> {
  // The token-exchange path signs a service-account JWT, so the test
  // SA needs a real PKCS#8 key (TEST_ENV's placeholder key cannot sign).
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const der = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  const b64 = Buffer.from(der).toString('base64');
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----`;
  return {
    FCM_SERVICE_ACCOUNT_JSON: JSON.stringify({
      project_id: TEST_PROJECT,
      client_email: 'sa@test.iam.gserviceaccount.com',
      private_key: pem,
    }),
  };
}

function oauthFetch(): typeof fetch {
  return (async (url: string) => {
    if (String(url).includes('oauth2.googleapis.com/token')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ access_token: 'exchanged-token' }),
      };
    }
    throw new Error(`unexpected fetch to ${url}`);
  }) as unknown as typeof fetch;
}

describe('nit 1 — FIRESTORE_DATABASE_ID env override is carried through', () => {
  test('restDepsFor with the env var set uses that database id', () => {
    const deps = restDepsFor(envWithDb(OTHER_DB), { accessToken: 't' });
    expect(deps).not.toBeNull();
    expect(deps!.databaseId).toBe(OTHER_DB);
    expect(databaseIdOf(deps!)).toBe(OTHER_DB);
  });

  test('restDepsFor with the env var unset falls back to the named DB', () => {
    const deps = restDepsFor(envWithDb(undefined), { accessToken: 't' });
    expect(deps).not.toBeNull();
    expect(deps!.databaseId).toBeUndefined();
    expect(databaseIdOf(deps!)).toBe(NAMED_DB);
    expect(databaseIdOf(deps!)).toBe(FIRESTORE_DATABASE_ID);
  });

  test('resolveRestDeps (injected access token) with the env var set uses it', async () => {
    const deps = await resolveRestDeps(envWithDb(OTHER_DB), {
      accessToken: 't',
    });
    expect(deps).not.toBeNull();
    expect(deps!.databaseId).toBe(OTHER_DB);
    expect(databaseIdOf(deps!)).toBe(OTHER_DB);
  });

  test('resolveRestDeps (injected access token) with the env var unset falls back to the named DB', async () => {
    const deps = await resolveRestDeps(envWithDb(undefined), {
      accessToken: 't',
    });
    expect(deps).not.toBeNull();
    expect(deps!.databaseId).toBeUndefined();
    expect(databaseIdOf(deps!)).toBe(NAMED_DB);
  });

  test('resolveRestDeps (service-account exchange) with the env var set uses it', async () => {
    const env = {
      ...(await makeValidServiceAccountEnv()),
      FIRESTORE_DATABASE_ID: OTHER_DB,
    };
    const deps = await resolveRestDeps(env, {
      fetchImpl: oauthFetch(),
      nowMs: NOW,
    });
    expect(deps).not.toBeNull();
    expect(deps!.accessToken).toBe('exchanged-token');
    expect(deps!.databaseId).toBe(OTHER_DB);
    expect(databaseIdOf(deps!)).toBe(OTHER_DB);
  });

  test('REST URLs built from env-override deps use the override id', async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string) => {
      seen.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          name: `projects/${TEST_PROJECT}/databases/${OTHER_DB}/documents/platformConfig/chatapi`,
          fields: { readApiEnabled: { booleanValue: true } },
        }),
      };
    }) as unknown as typeof fetch;
    const deps = restDepsFor(envWithDb(OTHER_DB), {
      accessToken: 't',
      fetchImpl,
    });
    const doc = await firestoreRestGetDoc(deps!, 'platformConfig/chatapi');
    expect(doc?.data.readApiEnabled).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(`databases/${OTHER_DB}/documents/platformConfig/chatapi`);
    expect(seen[0]).not.toContain('(default)');
  });
});

describe('nit 2 — empty-string FIRESTORE_DATABASE_ID is treated as unset', () => {
  test('restDepsFor with an empty env var falls back to the named DB', () => {
    const deps = restDepsFor(envWithDb(''), { accessToken: 't' });
    expect(deps).not.toBeNull();
    expect(deps!.databaseId).toBeUndefined();
    expect(databaseIdOf(deps!)).toBe(NAMED_DB);
  });

  test('resolveRestDeps (injected access token) with an empty env var falls back to the named DB', async () => {
    const deps = await resolveRestDeps(envWithDb(''), { accessToken: 't' });
    expect(deps).not.toBeNull();
    expect(deps!.databaseId).toBeUndefined();
    expect(databaseIdOf(deps!)).toBe(NAMED_DB);
  });

  test('resolveRestDeps (service-account exchange) with an empty env var falls back to the named DB', async () => {
    const env = {
      ...(await makeValidServiceAccountEnv()),
      FIRESTORE_DATABASE_ID: '',
    };
    const deps = await resolveRestDeps(env, {
      fetchImpl: oauthFetch(),
      nowMs: NOW,
    });
    expect(deps).not.toBeNull();
    expect(deps!.accessToken).toBe('exchanged-token');
    expect(deps!.databaseId).toBeUndefined();
    expect(databaseIdOf(deps!)).toBe(NAMED_DB);
  });

  test('REST URLs never contain databases// when the env var is empty', async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string) => {
      seen.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          name: `projects/${TEST_PROJECT}/databases/${NAMED_DB}/documents/platformConfig/chatapi`,
          fields: { readApiEnabled: { booleanValue: true } },
        }),
      };
    }) as unknown as typeof fetch;
    const deps = restDepsFor(envWithDb(''), {
      accessToken: 't',
      fetchImpl,
    });
    await firestoreRestGetDoc(deps!, 'platformConfig/chatapi');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain(`databases/${NAMED_DB}/documents/platformConfig/chatapi`);
    expect(seen[0]).not.toContain('databases//');
  });
});
