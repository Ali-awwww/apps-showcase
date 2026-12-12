// SPEC-NOTIF-1.1.0 §11 / B8 — Web Push sender: RFC 8291 aes128gcm
// encryption (test vectors from RFC 8291 §5 + Appendix A, fetched from
// rfc-editor.org 2026-12-11) + RFC 8292 VAPID JWT (ES256) + response
// interpretation (404/410 = expired). TDD: these tests were written
// BEFORE functions/api/_lib/web-push.ts.
import {
  base64UrlDecode,
  base64UrlEncode,
  buildPushPayload,
  buildVapidAuthorization,
  derivePushKeyMaterial,
  derToRawSignature,
  encryptPushPayload,
  isPushExpiredStatus,
  rawToDerSignature,
  sendWebPush,
  type PushSubscriptionKeys,
} from '../functions/api/_lib/web-push';

// RFC 8291 §5 / Appendix A — whitespace removed from the printed vectors.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPublic:
    'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic:
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  authSecret: 'BTBZMqHH6r4Tts7J_aSIgg',
  ecdhSecret: 'kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs',
  prkKey: 'Snr3JMxaHVDXHWJn5wdC52WjpCtd2EIEGBykDcZW32k',
  ikm: 'S4lYMb_L0FxCeq0WhDx813KgSYqU26kOyzWUdsXYyrg',
  prk: '09_eUZGrsvxChDCGRCdkLiDXrReGOEVeSCdCcPBSJSc',
  cek: 'oIhVW04MRdy2XN9CiKLxTg',
  nonce: '4h_95klXJ5E_qnoN',
  ciphertext:
    '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ',
  // §5 full body (header || ciphertext, base64url of the concatenation —
  // the boundary chars differ from encoding each part alone, because
  // 86 is not a multiple of 3).
  fullBody:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

// Import a raw P-256 keypair (private scalar + uncompressed public point)
// as WebCrypto keys, for the deterministic RFC vectors.
async function importRfcKeyPair(
  privateB64: string,
  publicB64: string
): Promise<CryptoKeyPair> {
  const pub = base64UrlDecode(publicB64);
  const x = pub.slice(1, 33);
  const y = pub.slice(33, 65);
  const jwk: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    x: base64UrlEncode(x),
    y: base64UrlEncode(y),
    d: privateB64,
  };
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );
  const publicKey = await crypto.subtle.importKey(
    'jwk',
    { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  );
  return { privateKey, publicKey };
}

describe('web-push (RFC 8291)', () => {
  test('key derivation matches the RFC 8291 Appendix A intermediates', async () => {
    const asKeys = await importRfcKeyPair(RFC.asPrivate, RFC.asPublic);
    const mat = await derivePushKeyMaterial({
      uaPublic: base64UrlDecode(RFC.uaPublic),
      asPublic: base64UrlDecode(RFC.asPublic),
      auth: base64UrlDecode(RFC.authSecret),
      ownPrivateKey: asKeys.privateKey,
      peerPublic: base64UrlDecode(RFC.uaPublic),
      salt: base64UrlDecode(RFC.salt),
    });
    expect(base64UrlEncode(mat.ecdhSecret)).toBe(RFC.ecdhSecret);
    expect(base64UrlEncode(mat.prkKey)).toBe(RFC.prkKey);
    expect(base64UrlEncode(mat.ikm)).toBe(RFC.ikm);
    expect(base64UrlEncode(mat.prk)).toBe(RFC.prk);
    expect(base64UrlEncode(mat.cek)).toBe(RFC.cek);
    expect(base64UrlEncode(mat.nonce)).toBe(RFC.nonce);
  });

  test('encryption with the RFC keys reproduces the §5 body byte-for-byte', async () => {
    const asKeys = await importRfcKeyPair(RFC.asPrivate, RFC.asPublic);
    const out = await encryptPushPayload(
      new TextEncoder().encode(RFC.plaintext),
      { p256dh: RFC.uaPublic, auth: RFC.authSecret },
      { salt: base64UrlDecode(RFC.salt), asKeyPair: asKeys }
    );
    expect(base64UrlEncode(out.body)).toBe(RFC.fullBody);
    // 86 (header) + 41 (plaintext) + 1 (delimiter) + 16 (tag) = 144.
    // (The RFC §5 header prints Content-Length: 145 — off by one; the
    // body bytes themselves, and the Appendix A ciphertext, agree on 144.)
    expect(out.body.length).toBe(144);
    expect(base64UrlEncode(out.asPublic)).toBe(RFC.asPublic);
  });

  test('a round-trip decrypt with the UA private key recovers the plaintext', async () => {
    const asKeys = await importRfcKeyPair(RFC.asPrivate, RFC.asPublic);
    const uaKeys = await importRfcKeyPair(RFC.uaPrivate, RFC.uaPublic);
    const payload = buildPushPayload('room1', 'msg1', 'علي', 'غرفة الاختبار', 'مرحباً بالجميع');
    const sub: PushSubscriptionKeys = {
      endpoint: 'https://push.example.net/push/abc',
      p256dh: RFC.uaPublic,
      auth: RFC.authSecret,
    };
    const out = await encryptPushPayload(payload, sub, {
      salt: base64UrlDecode(RFC.salt),
      asKeyPair: asKeys,
    });
    // Decrypt like a user agent: ECDH(ua_private, as_public from the
    // header) + the same HKDF chain, then AES-GCM with CEK/nonce.
    const mat = await derivePushKeyMaterial({
      uaPublic: base64UrlDecode(RFC.uaPublic),
      asPublic: out.asPublic,
      auth: base64UrlDecode(RFC.authSecret),
      ownPrivateKey: uaKeys.privateKey,
      peerPublic: out.asPublic,
      salt: out.salt,
    });
    const header = out.body.slice(0, 86);
    expect(header[0]).toBe(out.salt[0]);
    const ct = out.body.slice(86);
    const cekKey = await crypto.subtle.importKey(
      'raw',
      mat.cek as BufferSource,
      { name: 'AES-GCM', length: 128 },
      false,
      ['decrypt']
    );
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: mat.nonce as BufferSource },
      cekKey,
      ct as BufferSource
    );
    const bytes = new Uint8Array(plain);
    // Last byte is the 0x02 padding delimiter (RFC 8291 §4).
    expect(bytes[bytes.length - 1]).toBe(0x02);
    const decoded = JSON.parse(
      new TextDecoder().decode(bytes.slice(0, -1))
    ) as Record<string, unknown>;
    expect(decoded).toEqual({
      roomId: 'room1',
      messageId: 'msg1',
      senderName: 'علي',
      roomName: 'غرفة الاختبار',
      text: 'مرحباً بالجميع',
    });
  });

  test('the payload carries the message text (SPEC-NOTIF11: SC15 revoked by Ali)', () => {
    const payload = buildPushPayload('room1', 'msg1', 'علي', 'غرفة الاختبار', 'مرحباً بالجميع');
    const json = new TextDecoder().decode(payload);
    expect(json).toContain('مرحباً بالجميع');
    const parsed = JSON.parse(json) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual([
      'messageId',
      'roomId',
      'roomName',
      'senderName',
      'text',
    ]);
    expect(parsed.text).toBe('مرحباً بالجميع');
  });

  test('text is trimmed, truncated to 200 code points, and the payload stays under 4096 bytes', () => {
    // 250 ASCII chars -> exactly 200.
    const long = buildPushPayload('room1', 'msg1', 'علي', 'غرفة الاختبار', 'a'.repeat(250));
    const parsedLong = JSON.parse(new TextDecoder().decode(long)) as Record<string, unknown>;
    expect(Array.from(parsedLong.text as string).length).toBe(200);
    // 250 emoji -> exactly 200 code points (no broken surrogate pairs).
    const emoji = buildPushPayload('room1', 'msg1', 'علي', 'غرفة الاختبار', '😀'.repeat(250));
    const parsedEmoji = JSON.parse(new TextDecoder().decode(emoji)) as Record<string, unknown>;
    expect(Array.from(parsedEmoji.text as string).length).toBe(200);
    expect(parsedEmoji.text).toBe('😀'.repeat(200));
    // 1000 chars of Arabic + emoji -> truncated payload still < 4096 bytes.
    const mixed = 'مرحباً بالجميع 😀'.repeat(70); // > 1000 code points
    expect(Array.from(mixed).length).toBeGreaterThan(1000);
    const big = buildPushPayload('room1', 'msg1', 'علي', 'غرفة الاختبار', mixed);
    expect(big.length).toBeLessThan(4096);
    const parsedBig = JSON.parse(new TextDecoder().decode(big)) as Record<string, unknown>;
    expect(Array.from(parsedBig.text as string).length).toBe(200);
    // Leading/trailing whitespace is trimmed.
    const padded = buildPushPayload('room1', 'msg1', 'علي', 'غرفة الاختبار', '  مرحباً  ');
    expect((JSON.parse(new TextDecoder().decode(padded)) as Record<string, unknown>).text).toBe('مرحباً');
  });

  test('empty or whitespace-only text sends no text key', () => {
    for (const t of [undefined, '', '   ', '\n\t ']) {
      const payload = buildPushPayload('room1', 'msg1', 'علي', 'غرفة الاختبار', t);
      const parsed = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
      expect(Object.keys(parsed).sort()).toEqual([
        'messageId',
        'roomId',
        'roomName',
        'senderName',
      ]);
      expect('text' in parsed).toBe(false);
    }
  });
});

describe('VAPID (RFC 8292)', () => {
  test('JWT has aud = endpoint origin, exp <= 12h, and a verifiable ES256 signature', async () => {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    const privJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
    const pubJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const nowMs = 1780000000000;
    const endpoint = 'https://fcm.googleapis.com/fcm/send/abc123';
    const auth = await buildVapidAuthorization(endpoint, privJwk, { nowMs });
    expect(auth.authorization.startsWith('vapid t=')).toBe(true);
    expect(auth.authorization).toContain(', k=');
    const token = auth.authorization
      .replace(/^vapid t=/, '')
      .split(', k=')[0];
    const [hB64, pB64, sB64] = token.split('.');
    const header = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(hB64))
    ) as Record<string, unknown>;
    expect(header).toEqual({ typ: 'JWT', alg: 'ES256' });
    const claims = JSON.parse(
      new TextDecoder().decode(base64UrlDecode(pB64))
    ) as Record<string, unknown>;
    expect(claims.aud).toBe('https://fcm.googleapis.com');
    expect(claims.exp).toBe(Math.floor(nowMs / 1000) + 12 * 60 * 60);
    expect(typeof claims.sub).toBe('string');
    // Verify the raw R||S signature with the public key. (Bun's
    // WebCrypto verifies raw signatures; the DER form is exercised by
    // the round-trip test below.)
    const pubKey = await crypto.subtle.importKey(
      'jwk',
      pubJwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      pubKey,
      base64UrlDecode(sB64) as BufferSource,
      new TextEncoder().encode(`${hB64}.${pB64}`) as BufferSource
    );
    expect(ok).toBe(true);
    // The Crypto-Key header carries the same public key for old push services.
    const rawPub = new Uint8Array([
      0x04,
      ...base64UrlDecode(pubJwk.x as string),
      ...base64UrlDecode(pubJwk.y as string),
    ]);
    expect(auth.cryptoKey).toBe(`p256ecdsa=${base64UrlEncode(rawPub)}`);
  });

  test('raw <-> DER signature conversion round-trips (incl. high-bit ints)', () => {
    // A raw signature whose R starts with a high-bit byte forces the
    // DER encoder to add the 0x00 sign pad; the decoder must strip it.
    const raw = new Uint8Array(64);
    raw[0] = 0x80;
    raw[1] = 0x01;
    raw[32] = 0xff;
    raw[63] = 0x7f;
    const der = rawToDerSignature(raw);
    expect(der[0]).toBe(0x30);
    expect(derToRawSignature(der)).toEqual(raw);
    // A genuine DER encoding with a leading zero is also accepted.
    const raw2 = new Uint8Array(64);
    raw2[0] = 0x00;
    raw2[31] = 0x05;
    expect(derToRawSignature(rawToDerSignature(raw2))).toEqual(raw2);
  });

  test('a missing or malformed VAPID key throws (fail closed, never unsigned)', async () => {
    await expect(
      buildVapidAuthorization('https://example.com/push', null, {})
    ).rejects.toThrow();
    await expect(
      buildVapidAuthorization('https://example.com/push', { kty: 'EC' }, {})
    ).rejects.toThrow();
  });
});

describe('sendWebPush', () => {
  const sub: PushSubscriptionKeys = {
    endpoint: 'https://push.example.net/push/abc',
    p256dh: RFC.uaPublic,
    auth: RFC.authSecret,
  };
  async function vapidJwk(): Promise<JsonWebKey> {
    const pair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    );
    return crypto.subtle.exportKey('jwk', pair.privateKey);
  }

  test('201 delivers with the aes128gcm headers and TTL 86400', async () => {
    const seen: Array<{ url: string; init: any }> = [];
    const fetchImpl = (async (url: string, init: any) => {
      seen.push({ url, init });
      return { status: 201 };
    }) as unknown as typeof fetch;
    const res = await sendWebPush(
      sub,
      new TextEncoder().encode('{}'),
      { VAPID_PRIVATE_KEY: JSON.stringify(await vapidJwk()) },
      { fetchImpl, nowMs: 1780000000000 }
    );
    expect(res).toEqual({ status: 'delivered', httpStatus: 201, reason: 'delivered' });
    expect(seen.length).toBe(1);
    expect(seen[0].url).toBe(sub.endpoint);
    const headers = seen[0].init.headers as Record<string, string>;
    expect(headers['Content-Encoding']).toBe('aes128gcm');
    expect(headers.TTL).toBe('86400');
    expect(headers.Urgency).toBe('high');
    expect(String(headers.Authorization)).toMatch(/^vapid t=/);
    expect(seen[0].init.method).toBe('POST');
    expect(seen[0].init.body instanceof Uint8Array).toBe(true);
  });

  test('410 and 404 are expired; 500 is a plain failure; a missing key fails without sending', async () => {
    const okFetch = (async () => ({ status: 410 })) as unknown as typeof fetch;
    const env = { VAPID_PRIVATE_KEY: JSON.stringify(await vapidJwk()) };
    expect(
      await sendWebPush(sub, new Uint8Array([1]), env, { fetchImpl: okFetch })
    ).toEqual({ status: 'expired', httpStatus: 410, reason: 'expired-subscription' });
    const notFound = (async () => ({ status: 404 })) as unknown as typeof fetch;
    expect(
      await sendWebPush(sub, new Uint8Array([1]), env, { fetchImpl: notFound })
    ).toEqual({ status: 'expired', httpStatus: 404, reason: 'expired-subscription' });
    const failing = (async () => ({ status: 500 })) as unknown as typeof fetch;
    expect(
      await sendWebPush(sub, new Uint8Array([1]), env, { fetchImpl: failing })
    ).toEqual({ status: 'failed', httpStatus: 500, reason: 'http-error' });
    let calls = 0;
    const counting = (async () => {
      calls++;
      return { status: 201 };
    }) as unknown as typeof fetch;
    expect(
      await sendWebPush(sub, new Uint8Array([1]), {}, { fetchImpl: counting })
    ).toEqual({ status: 'failed', httpStatus: null, reason: 'vapid-error' });
    expect(calls).toBe(0);
    expect(isPushExpiredStatus(410)).toBe(true);
    expect(isPushExpiredStatus(404)).toBe(true);
    expect(isPushExpiredStatus(201)).toBe(false);
    expect(isPushExpiredStatus(500)).toBe(false);
  });
});
