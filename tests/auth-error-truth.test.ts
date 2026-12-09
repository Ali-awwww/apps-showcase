import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuthGatePanel } from '../src/components/AuthGatePanel';
import {
  AuthOperationError,
  deleteIncompleteAccount,
  describeConnectivityProbe,
  isFirestoreReachableRejection,
  loginWithUsername,
  mapFirebaseAuthError,
  probeAuthConnectivity,
  registerAccount,
  type ConnectivityProbeResult,
  type ProbeAuthConnectivityDeps,
} from '../src/services/auth';

// Plain mapped messages must stay byte-identical (SPEC §5 ALWAYS DO).
const PLAIN_MESSAGES: Record<string, string> = {
  'auth/network-request-failed':
    'تعذر الاتصال بالخادم، تحقق من اتصال الإنترنت.',
  'auth/email-already-in-use':
    'هذا المعرف مستخدم بالفعل، يرجى اختيار معرف آخر.',
  'auth/weak-password': 'كلمة السر قصيرة جداً؛ يجب أن تكون 6 أحرف على الأقل.',
  'auth/too-many-requests':
    'محاولات دخول متكررة، يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.',
  'auth/operation-not-allowed':
    'مزوّد تسجيل الدخول بكلمة المرور غير مفعّل في Firebase Console حالياً (Authentication → Sign-in method → Email/Password).',
  'auth/invalid-credential': 'المعرف أو كلمة السر غير صحيحة.',
};

const FIREBASE_CODES = Object.keys(PLAIN_MESSAGES);

const NO_INTERNET_LINE = 'لا يوجد اتصال بالإنترنت من جهازك.';
const AUTH_SERVER_DOWN_LINE =
  'الإنترنت يعمل، لكن خادم تسجيل الدخول لا يرد من جهازك (قد يحجبه VPN أو الشبكة).';
const FIRESTORE_DOWN_LINE =
  'خادم تسجيل الدخول يرد، لكن قاعدة البيانات لا ترد من جهازك.';

function firebaseStyleError(code: string): Error {
  const err = new Error(`Firebase: Error (${code}).`);
  (err as unknown as { code: string }).code = code;
  return err;
}

function failingProbeDeps(): ProbeAuthConnectivityDeps {
  return {
    fetchOwnOrigin: async () => {
      throw new Error('offline');
    },
    fetchAuthServer: async () => {
      throw new Error('offline');
    },
    fetchFirestoreDoc: async () => {
      throw new Error('offline');
    },
    timeoutMs: 50,
    totalBudgetMs: 500,
  };
}

describe('CSP connect-src (SPEC §2A — the actual bug)', () => {
  test('connect-src lists every host the app needs and keeps the GitHub hosts', () => {
    const headers = readFileSync(
      new URL('../public/_headers', import.meta.url),
      'utf8'
    );
    const cspLine = headers
      .split('\n')
      .find((line) => line.includes('Content-Security-Policy:'));
    expect(cspLine).not.toBe(undefined);
    const connectSrc = (cspLine ?? '')
      .split('connect-src')[1]
      ?.split(';')[0] ?? '';
    // Firebase Auth + token refresh + Firestore, Supabase media, GitHub.
    for (const host of [
      'https://identitytoolkit.googleapis.com',
      'https://securetoken.googleapis.com',
      'https://firestore.googleapis.com',
      'https://rfielbpyvgcpqqebmtgd.supabase.co',
      'https://api.github.com',
      'https://raw.githubusercontent.com',
    ]) {
      expect(connectSrc).toContain(host);
    }
    expect(connectSrc).toContain("'self'");
  });

  test('no other CSP definition exists in index.html or vite.config.ts', () => {
    for (const file of ['../index.html', '../vite.config.ts']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source).not.toContain('Content-Security-Policy');
      expect(source).not.toContain('connect-src');
    }
  });
});

describe('Auth error truth (SPEC-AUTH-ERROR-TRUTH)', () => {
  test('(a) registerAccount passes the Firebase code through for every listed code', async () => {
    for (const code of FIREBASE_CODES) {
      const rawMessage = `Firebase: Error (${code}).`;
      let caught: unknown = null;
      try {
        await registerAccount(
          {
            username: 'truth_user',
            displayName: 'مستخدم الحقيقة',
            password: 'password123',
          },
          {
            updateUserDoc: async () => {},
            createAuthUser: async () => {
              throw firebaseStyleError(code);
            },
            probeDeps: failingProbeDeps(),
          }
        );
      } catch (err) {
        caught = err;
      }
      expect(caught instanceof AuthOperationError).toBe(true);
      const opErr = caught as AuthOperationError;
      expect(opErr.code).toBe(code);
      expect(opErr.message).toBe(PLAIN_MESSAGES[code]);
      expect(opErr.rawMessage).toBe(rawMessage);
      if (code === 'auth/network-request-failed') {
        // Probe ran: every leg failed, so the detail is the no-internet line.
        expect(opErr.detail).toBe(NO_INTERNET_LINE);
      }
    }
  });

  test('(a) loginWithUsername passes the Firebase code through for every listed code', async () => {
    for (const code of FIREBASE_CODES) {
      const rawMessage = `Firebase: Error (${code}).`;
      let caught: unknown = null;
      try {
        await loginWithUsername(
          { username: 'truth_user', password: 'password123' },
          {
            updateUserDoc: async () => {},
            signInAuthUser: async () => {
              throw firebaseStyleError(code);
            },
            probeDeps: failingProbeDeps(),
          }
        );
      } catch (err) {
        caught = err;
      }
      expect(caught instanceof AuthOperationError).toBe(true);
      const opErr = caught as AuthOperationError;
      expect(opErr.code).toBe(code);
      expect(opErr.message).toBe(PLAIN_MESSAGES[code]);
      expect(opErr.rawMessage).toBe(rawMessage);
      if (code === 'auth/network-request-failed') {
        expect(opErr.detail).toBe(NO_INTERNET_LINE);
      }
    }
  });

  test('(a) mapFirebaseAuthError returns code + rawMessage and keeps plain messages unchanged', () => {
    for (const code of FIREBASE_CODES) {
      const mapped = mapFirebaseAuthError(firebaseStyleError(code));
      expect(mapped.code).toBe(code);
      expect(mapped.message).toBe(PLAIN_MESSAGES[code]);
      expect(mapped.rawMessage).toBe(`Firebase: Error (${code}).`);
    }
    const noCode = mapFirebaseAuthError(new Error('boom'));
    expect(noCode.code).toBe('');
    expect(noCode.message).toBe('boom');
    expect(noCode.rawMessage).toBe('boom');
  });

  test('(a) AuthOperationError constructor stays backward-compatible', () => {
    const plain = new AuthOperationError('رسالة');
    expect(plain.message).toBe('رسالة');
    expect(plain.isProviderDisabled).toBe(false);
    expect(plain.isIncompleteAccount).toBe(false);
    expect(plain.code).toBe(undefined);
    expect(plain.rawMessage).toBe(undefined);
    expect(plain.detail).toBe(undefined);

    const withFlags = new AuthOperationError('رسالة', true, true);
    expect(withFlags.isProviderDisabled).toBe(true);
    expect(withFlags.isIncompleteAccount).toBe(true);
    expect(withFlags.code).toBe(undefined);

    const full = new AuthOperationError('رسالة', false, false, {
      code: 'auth/network-request-failed',
      rawMessage: 'Firebase: Error (auth/network-request-failed).',
      detail: NO_INTERNET_LINE,
    });
    expect(full.code).toBe('auth/network-request-failed');
    expect(full.rawMessage).toBe(
      'Firebase: Error (auth/network-request-failed).'
    );
    expect(full.detail).toBe(NO_INTERNET_LINE);
  });

  test('(a) the register Firestore-transaction catch does not lose an attached code', async () => {
    let caught: unknown = null;
    try {
      await registerAccount(
        {
          username: 'truth_user',
          displayName: 'مستخدم الحقيقة',
          password: 'password123',
        },
        {
          updateUserDoc: async () => {},
          createAuthUser: async () => ({
            uid: 'uid-truth',
            deleteUser: async () => {},
          }),
          clearLocalCaches: () => {},
          runRegistrationTransaction: async () => {
            throw new AuthOperationError(
              'تعذر إتمام إنشاء الحساب أو أن المعرف مستخدم بالفعل.',
              false,
              false,
              { code: 'auth/network-request-failed' }
            );
          },
        }
      );
    } catch (err) {
      caught = err;
    }
    expect(caught instanceof AuthOperationError).toBe(true);
    expect((caught as AuthOperationError).code).toBe(
      'auth/network-request-failed'
    );
  });

  test('(a) the probe does NOT run for non-network errors', async () => {
    let legsRun = 0;
    const countingProbe: ProbeAuthConnectivityDeps = {
      fetchOwnOrigin: async () => {
        legsRun++;
      },
      fetchAuthServer: async () => {
        legsRun++;
      },
      fetchFirestoreDoc: async () => {
        legsRun++;
      },
      timeoutMs: 50,
      totalBudgetMs: 500,
    };
    let caught: unknown = null;
    try {
      await registerAccount(
        {
          username: 'truth_user',
          displayName: 'مستخدم الحقيقة',
          password: 'password123',
        },
        {
          updateUserDoc: async () => {},
          createAuthUser: async () => {
            throw firebaseStyleError('auth/email-already-in-use');
          },
          probeDeps: countingProbe,
        }
      );
    } catch (err) {
      caught = err;
    }
    expect(caught instanceof AuthOperationError).toBe(true);
    expect((caught as AuthOperationError).detail).toBe(undefined);
    expect(legsRun).toBe(0);
  });

  test('(b) describeConnectivityProbe returns the exact Arabic line for every outcome', () => {
    const cases: Array<{
      result: ConnectivityProbeResult;
      expected: string;
    }> = [
      {
        result: { internet: false, authServer: false, firestore: false },
        expected: NO_INTERNET_LINE,
      },
      {
        result: { internet: false, authServer: false, firestore: true },
        expected: NO_INTERNET_LINE,
      },
      {
        result: { internet: true, authServer: false, firestore: false },
        expected: AUTH_SERVER_DOWN_LINE,
      },
      {
        result: { internet: true, authServer: false, firestore: true },
        expected: AUTH_SERVER_DOWN_LINE,
      },
      {
        result: { internet: true, authServer: true, firestore: false },
        expected: FIRESTORE_DOWN_LINE,
      },
      {
        // All true: fall back to the plain mapped message.
        result: { internet: true, authServer: true, firestore: true },
        expected: PLAIN_MESSAGES['auth/network-request-failed'],
      },
      {
        // Internet leg failed but the auth server answered (captive/weird
        // routing): the generic line, never an invented cause.
        result: { internet: false, authServer: true, firestore: false },
        expected: PLAIN_MESSAGES['auth/network-request-failed'],
      },
      {
        result: { internet: false, authServer: true, firestore: true },
        expected: PLAIN_MESSAGES['auth/network-request-failed'],
      },
    ];
    for (const { result, expected } of cases) {
      expect(describeConnectivityProbe(result)).toBe(expected);
    }
    // A caller-supplied fallback message is honoured for the all-true case.
    expect(
      describeConnectivityProbe(
        { internet: true, authServer: true, firestore: true },
        'رسالة احتياطية مخصصة'
      )
    ).toBe('رسالة احتياطية مخصصة');
  });

  test('(c) probe never blocks: a leg that never resolves finishes within budget', async () => {
    const never = () => new Promise<never>(() => {});
    const start = Date.now();
    const result = await probeAuthConnectivity({
      fetchOwnOrigin: async () => {},
      fetchAuthServer: never,
      fetchFirestoreDoc: async () => {},
      timeoutMs: 100,
      totalBudgetMs: 500,
    });
    const elapsed = Date.now() - start;
    expect(result).toEqual({
      internet: true,
      authServer: false,
      firestore: true,
    });
    expect(elapsed).toBeLessThan(1000);
  });

  test('(c) probe with default timeouts never exceeds the 4s total budget', async () => {
    const never = () => new Promise<never>(() => {});
    const start = Date.now();
    const result = await probeAuthConnectivity({
      fetchOwnOrigin: never,
      fetchAuthServer: never,
      fetchFirestoreDoc: never,
    });
    const elapsed = Date.now() - start;
    expect(result).toEqual({
      internet: false,
      authServer: false,
      firestore: false,
    });
    expect(elapsed).toBeLessThan(4100);
  });

  test('(c) a network failure with hanging probe legs still delivers the error with code + detail', async () => {
    const never = () => new Promise<never>(() => {});
    const start = Date.now();
    let caught: unknown = null;
    try {
      await registerAccount(
        {
          username: 'truth_user',
          displayName: 'مستخدم الحقيقة',
          password: 'password123',
        },
        {
          updateUserDoc: async () => {},
          createAuthUser: async () => {
            throw firebaseStyleError('auth/network-request-failed');
          },
          probeDeps: {
            fetchOwnOrigin: never,
            fetchAuthServer: never,
            fetchFirestoreDoc: never,
            timeoutMs: 100,
            totalBudgetMs: 500,
          },
        }
      );
    } catch (err) {
      caught = err;
    }
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(1000);
    expect(caught instanceof AuthOperationError).toBe(true);
    const opErr = caught as AuthOperationError;
    expect(opErr.code).toBe('auth/network-request-failed');
    expect(opErr.message).toBe(
      PLAIN_MESSAGES['auth/network-request-failed']
    );
    expect(opErr.detail).toBe(NO_INTERNET_LINE);
  });

  test('(d) the probe authServer leg URL contains no key= and no apiKey value', async () => {
    const config = JSON.parse(
      readFileSync(
        new URL('../firebase-applet-config.json', import.meta.url),
        'utf8'
      )
    ) as { apiKey: string };
    const apiKey = config.apiKey;
    expect(apiKey.length).toBeGreaterThan(10);

    const seenUrls: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      seenUrls.push(String(input));
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    try {
      const result = await probeAuthConnectivity({
        fetchOwnOrigin: async () => {},
        fetchFirestoreDoc: async () => {},
        timeoutMs: 500,
        totalBudgetMs: 1000,
      });
      expect(result.authServer).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }

    expect(seenUrls.length).toBeGreaterThan(0);
    expect(seenUrls.join('\n')).toContain(
      'https://identitytoolkit.googleapis.com/'
    );
    for (const url of seenUrls) {
      expect(url).not.toContain('key=');
      expect(url).not.toContain(apiKey);
    }

    // The URL literal in the source carries no query string at all.
    const authSource = readFileSync(
      new URL('../src/services/auth.ts', import.meta.url),
      'utf8'
    );
    const probeUrlLine = authSource
      .split('\n')
      .find((line) => line.includes('identitytoolkit.googleapis.com'));
    expect(probeUrlLine).not.toBe(undefined);
    expect(probeUrlLine).not.toContain('key=');
    expect(probeUrlLine).not.toContain('apiKey');
  });

  test('(d) rendered error text never contains the apiKey', async () => {
    const config = JSON.parse(
      readFileSync(
        new URL('../firebase-applet-config.json', import.meta.url),
        'utf8'
      )
    ) as { apiKey: string };
    const apiKey = config.apiKey;

    let caught: unknown = null;
    try {
      await registerAccount(
        {
          username: 'truth_user',
          displayName: 'مستخدم الحقيقة',
          password: 'password123',
        },
        {
          updateUserDoc: async () => {},
          createAuthUser: async () => {
            throw firebaseStyleError('auth/network-request-failed');
          },
          probeDeps: failingProbeDeps(),
        }
      );
    } catch (err) {
      caught = err;
    }
    const opErr = caught as AuthOperationError;
    const renderedText = [
      opErr.message,
      opErr.code ?? '',
      opErr.rawMessage ?? '',
      opErr.detail ?? '',
    ].join('\n');
    expect(renderedText).not.toContain(apiKey);
    expect(renderedText).not.toContain('key=');

    const gateHtml = renderToStaticMarkup(
      createElement(AuthGatePanel, {})
    );
    expect(gateHtml).not.toContain(apiKey);
  });

  test('(e) AuthGatePanel renders the code + detail lines and clears them on mode switch', () => {
    // No DOM (jsdom/happy-dom) is installed in this repo, so a failed submit
    // cannot be clicked through renderToStaticMarkup; the panel's error-box
    // rendering and its clearing behaviour are pinned by source assertions
    // (the same style auth-security.test.ts already uses) plus the
    // service-layer error shape above, which is exactly what the panel reads.
    const panelSource = readFileSync(
      new URL('../src/components/AuthGatePanel.tsx', import.meta.url),
      'utf8'
    );

    // (1) The single existing error alert box renders the code line
    // (dir="ltr" so the Latin code reads correctly inside RTL) and the
    // probe detail line under the plain message.
    expect(panelSource).toContain('رمز الخطأ:');
    expect(panelSource).toContain('dir="ltr"');
    expect(panelSource).toContain('{errorCode');
    expect(panelSource).toContain('{errorDetail');

    // (2) Both catch paths surface code + detail from AuthOperationError.
    expect(panelSource).toContain('setErrorCode(err.code');
    expect(panelSource).toContain('setErrorDetail(err.detail');

    // (3) Mode switch clears code + detail exactly like errorMsg, via the
    // shared clearErrorState helper.
    const switchModeStart = panelSource.indexOf('const switchMode');
    expect(switchModeStart).toBeGreaterThan(-1);
    const switchModeBody = panelSource.slice(
      switchModeStart,
      panelSource.indexOf('};', switchModeStart)
    );
    expect(switchModeBody).toContain('clearErrorState()');
    const helperStart = panelSource.indexOf('const clearErrorState');
    expect(helperStart).toBeGreaterThan(-1);
    const helperBody = panelSource.slice(
      helperStart,
      panelSource.indexOf('};', helperStart)
    );
    expect(helperBody).toContain('setErrorMsg(null)');
    expect(helperBody).toContain('setErrorCode(null)');
    expect(helperBody).toContain('setErrorDetail(null)');

    // (4) Input changes clear code + detail exactly like errorMsg: all
    // three inputs route through one clearErrorState helper.
    expect(panelSource).toContain('const clearErrorState');
    expect(panelSource).toContain('setErrorCode(null)');
    expect(panelSource).toContain('setErrorDetail(null)');
    const onChangeClears = panelSource.match(
      /if \(errorMsg\) clearErrorState\(\);/g
    );
    expect(onChangeClears).not.toBeNull();
    expect((onChangeClears ?? []).length).toBeGreaterThanOrEqual(3);

    // (5) Initial static render has no error and therefore no code line.
    const gateHtml = renderToStaticMarkup(
      createElement(AuthGatePanel, {})
    );
    expect(gateHtml).not.toContain('رمز الخطأ:');
    expect(gateHtml).toContain('تسجيل الدخول أو إنشاء حساب');
  });
});

describe('Fix round 1 (REVIEW-AUTH-ERROR-TRUTH)', () => {
  test('(fix-1) a rules denial proves Firestore answered: permission-denied / unauthenticated are reachable', () => {
    // firestore.rules default-denies every read of test/connection, so a
    // permission-denied rejection can only come from a Firestore server
    // that received, evaluated and answered the request.
    expect(isFirestoreReachableRejection(firebaseStyleError('permission-denied'))).toBe(true);
    expect(isFirestoreReachableRejection(firebaseStyleError('unauthenticated'))).toBe(true);
  });

  test('(fix-1) network-style failures are still unreachable', () => {
    expect(isFirestoreReachableRejection(firebaseStyleError('unavailable'))).toBe(false);
    expect(isFirestoreReachableRejection(firebaseStyleError('deadline-exceeded'))).toBe(false);
    expect(isFirestoreReachableRejection(firebaseStyleError('internal'))).toBe(false);
    expect(isFirestoreReachableRejection(new Error('offline'))).toBe(false);
    expect(isFirestoreReachableRejection(null)).toBe(false);
    expect(isFirestoreReachableRejection(undefined)).toBe(false);
    expect(isFirestoreReachableRejection({})).toBe(false);
  });

  test('(fix-1) the default Firestore leg uses the reachable-rejection mapping', () => {
    // The mapping above is only live if defaultFetchFirestoreDoc actually
    // calls it; pin the wiring (same source-assertion style as test (e)).
    const authSource = readFileSync(
      new URL('../src/services/auth.ts', import.meta.url),
      'utf8'
    );
    const legStart = authSource.indexOf('async function defaultFetchFirestoreDoc');
    expect(legStart).toBeGreaterThan(-1);
    const legBody = authSource.slice(
      legStart,
      authSource.indexOf('export async function probeAuthConnectivity', legStart)
    );
    expect(legBody).toContain('isFirestoreReachableRejection');
    expect(legBody).toContain("getDocFromServer(doc(db, 'test', 'connection'))");
  });

  test('(fix-2) deleteIncompleteAccount requires-recent-login without credentials carries the code', async () => {
    let caught: unknown = null;
    try {
      await deleteIncompleteAccount(
        {},
        {
          getCurrentUser: () => ({
            uid: 'orphan-1',
            delete: async () => {
              throw firebaseStyleError('auth/requires-recent-login');
            },
          }),
          fetchProfile: async () => null,
          signOutUser: async () => {},
          clearLocalCaches: () => {},
        }
      );
    } catch (err) {
      caught = err;
    }
    expect(caught instanceof AuthOperationError).toBe(true);
    const opErr = caught as AuthOperationError;
    expect(opErr.code).toBe('auth/requires-recent-login');
    expect(opErr.message).toBe(
      'لأسباب أمنية، أدخل المعرف وكلمة السر ثم أعد الضغط على «احذف حسابي غير المكتمل وأعد التسجيل».'
    );
  });
});
