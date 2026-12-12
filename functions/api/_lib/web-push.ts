// SPEC-NOTIF-1.1.0 §4/§9 F2 (B8) — raw Web Push sender (RFC 8291/8292).
// No `web-push` package: it depends on Node crypto/http2, unavailable
// in Cloudflare Workers. Everything here is WebCrypto, so the same code
// runs in Workers and in the Bun test suite.
//
// Outbound shape per message: one POST to the subscription endpoint
// with Content-Encoding: aes128gcm, TTL 86400, Urgency: high, and a
// VAPID JWT (Authorization: vapid t=<jwt>, k=<public key> + Crypto-Key
// for old push services). The payload is the JSON { roomId, messageId,
// senderName, roomName, text? } — the message text, trimmed and
// truncated to ~200 code points, carried by Ali's order 2026-12-11
// (SPEC-NOTIF11 revokes SC15: the notification shows the text on the
// lock screen). No text key at all when the message has no text.

export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string;
  auth: string;
}

const B64URL_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function base64UrlEncode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64URL_ALPHABET[b0 >> 2];
    out += B64URL_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    if (i + 1 < bytes.length) out += B64URL_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)];
    if (i + 2 < bytes.length) out += B64URL_ALPHABET[b2 & 0x3f];
  }
  return out;
}

export function base64UrlDecode(input: string): Uint8Array {
  const clean = input.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    key as BufferSource,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, data as BufferSource);
  return new Uint8Array(sig);
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export interface PushKeyMaterial {
  ecdhSecret: Uint8Array;
  prkKey: Uint8Array;
  ikm: Uint8Array;
  prk: Uint8Array;
  cek: Uint8Array;
  nonce: Uint8Array;
}

// RFC 8291 §3.3–§3.4 — the HKDF chain, written out step by step so the
// Appendix A intermediate values are directly testable.
export async function derivePushKeyMaterial(opts: {
  uaPublic: Uint8Array;
  asPublic: Uint8Array;
  auth: Uint8Array;
  ownPrivateKey: CryptoKey;
  // The other party's public key for the ECDH step: the UA key when
  // the server encrypts, the AS key when the UA decrypts.
  peerPublic: Uint8Array;
  salt: Uint8Array;
}): Promise<PushKeyMaterial> {
  const peer = await crypto.subtle.importKey(
    'raw',
    opts.peerPublic as BufferSource,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const shared = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peer },
    opts.ownPrivateKey,
    256
  );
  const ecdhSecret = new Uint8Array(shared);
  // HKDF-Extract(salt=auth, IKM=ecdhSecret) then Expand with key_info.
  const prkKey = await hmacSha256(opts.auth, ecdhSecret);
  const keyInfo = concat(
    new TextEncoder().encode('WebPush: info'),
    new Uint8Array([0x00]),
    opts.uaPublic,
    opts.asPublic
  );
  const ikmFull = await hmacSha256(prkKey, concat(keyInfo, new Uint8Array([0x01])));
  const ikm = ikmFull.slice(0, 32);
  // RFC 8188: HKDF-Extract(salt, IKM), then Expand for CEK and nonce.
  const prk = await hmacSha256(opts.salt, ikm);
  const cekInfo = concat(new TextEncoder().encode('Content-Encoding: aes128gcm'), new Uint8Array([0x00]));
  const nonceInfo = concat(new TextEncoder().encode('Content-Encoding: nonce'), new Uint8Array([0x00]));
  const cekFull = await hmacSha256(prk, concat(cekInfo, new Uint8Array([0x01])));
  const nonceFull = await hmacSha256(prk, concat(nonceInfo, new Uint8Array([0x01])));
  return {
    ecdhSecret,
    prkKey,
    ikm,
    prk,
    cek: cekFull.slice(0, 16),
    nonce: nonceFull.slice(0, 12),
  };
}

export async function generateEphemeralKeyPair(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
}

async function exportRawPublicKey(key: CryptoKey): Promise<Uint8Array> {
  const jwk = await crypto.subtle.exportKey('jwk', key);
  if (!jwk.x || !jwk.y) throw new Error('cannot export ECDH public key');
  return concat(
    new Uint8Array([0x04]),
    base64UrlDecode(jwk.x),
    base64UrlDecode(jwk.y)
  );
}

export interface EncryptedPushPayload {
  body: Uint8Array;
  asPublic: Uint8Array;
  salt: Uint8Array;
}

// RFC 8291 §4 — one record, rs=4096, header = salt || rs || keylen ||
// as_public, plaintext + the 0x02 padding delimiter, AES-128-GCM.
// `salt` / `asKeyPair` are injectable so the RFC vectors pin them.
export async function encryptPushPayload(
  plaintext: Uint8Array,
  sub: { p256dh: string; auth: string },
  opts: { salt?: Uint8Array; asKeyPair?: CryptoKeyPair } = {}
): Promise<EncryptedPushPayload> {
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const asKeyPair = opts.asKeyPair ?? (await generateEphemeralKeyPair());
  const asPublic = await exportRawPublicKey(asKeyPair.publicKey);
  const mat = await derivePushKeyMaterial({
    uaPublic: base64UrlDecode(sub.p256dh),
    asPublic,
    auth: base64UrlDecode(sub.auth),
    ownPrivateKey: asKeyPair.privateKey,
    peerPublic: base64UrlDecode(sub.p256dh),
    salt,
  });
  const cekKey = await crypto.subtle.importKey(
    'raw',
    mat.cek as BufferSource,
    { name: 'AES-GCM', length: 128 },
    false,
    ['encrypt']
  );
  const padded = concat(plaintext, new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: mat.nonce as BufferSource },
      cekKey,
      padded as BufferSource
    )
  );
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096, false);
  const header = concat(salt, rs, new Uint8Array([asPublic.length]), asPublic);
  return { body: concat(header, ciphertext), asPublic, salt };
}

// SPEC-NOTIF11-1.0.0 §2 slice 1 — the encrypted payload: names plus
// the message text (trimmed, truncated to ~200 code points so the
// payload stays far under the 4096-byte Web Push limit even in
// Arabic/emoji). SC15 (never the message text) was revoked by Ali's
// order 2026-12-11; the text key is omitted entirely when empty.
export function buildPushPayload(
  roomId: string,
  messageId: string,
  senderName: string,
  roomName: string,
  text?: string
): Uint8Array {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  const clipped = trimmed ? Array.from(trimmed).slice(0, 200).join('') : '';
  const payload: Record<string, string> = { roomId, messageId, senderName, roomName };
  if (clipped) payload.text = clipped;
  return new TextEncoder().encode(JSON.stringify(payload));
}

// --- VAPID (RFC 8292) ------------------------------------------------------

// WebCrypto returns ECDSA signatures DER-encoded; JWT needs raw R||S.
// Bun's WebCrypto returns raw R||S already — a 64-byte value that is
// not DER is passed through untouched, so this is correct on both.
export function derToRawSignature(der: Uint8Array): Uint8Array {
  if (der.length === 64 && der[0] !== 0x30) return der.slice();
  let off = 0;
  if (der[off++] !== 0x30) throw new Error('bad DER signature');
  let len = der[off++];
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = (len << 8) | der[off++];
  }
  const readInt = (): Uint8Array => {
    if (der[off++] !== 0x02) throw new Error('bad DER integer');
    let l = der[off++];
    if (l & 0x80) {
      const n = l & 0x7f;
      l = 0;
      for (let i = 0; i < n; i++) l = (l << 8) | der[off++];
    }
    let v = der.slice(off, off + l);
    off += l;
    // Strip a leading zero byte added for sign, then left-pad to 32.
    if (v.length === 33 && v[0] === 0x00) v = v.slice(1);
    if (v.length > 32) throw new Error('DER integer too long');
    const padded = new Uint8Array(32);
    padded.set(v, 32 - v.length);
    return padded;
  };
  return concat(readInt(), readInt());
}

// Test helper (and the inverse of derToRawSignature): raw R||S -> DER.
export function rawToDerSignature(raw: Uint8Array): Uint8Array {
  if (raw.length !== 64) throw new Error('raw ECDSA signature must be 64 bytes');
  const encodeInt = (v: Uint8Array): Uint8Array => {
    let start = 0;
    while (start < v.length - 1 && v[start] === 0x00) start++;
    let body = v.slice(start);
    if (body[0] & 0x80) body = concat(new Uint8Array([0x00]), body);
    return concat(new Uint8Array([0x02, body.length]), body);
  };
  const r = encodeInt(raw.slice(0, 32));
  const s = encodeInt(raw.slice(32, 64));
  const seq = concat(r, s);
  return concat(new Uint8Array([0x30, seq.length]), seq);
}

export interface VapidAuthorization {
  authorization: string;
  cryptoKey: string;
}

function parseVapidPrivateKey(
  value: unknown
): { jwk: JsonWebKey; publicB64: string } {
  let jwk: JsonWebKey;
  if (typeof value === 'string') {
    try {
      jwk = JSON.parse(value) as JsonWebKey;
    } catch {
      throw new Error('VAPID_PRIVATE_KEY is not valid JSON');
    }
  } else if (value && typeof value === 'object') {
    jwk = value as JsonWebKey;
  } else {
    throw new Error('VAPID_PRIVATE_KEY is not configured');
  }
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y || !jwk.d) {
    throw new Error('VAPID_PRIVATE_KEY is not a P-256 EC JWK');
  }
  const publicB64 = base64UrlEncode(
    concat(
      new Uint8Array([0x04]),
      base64UrlDecode(jwk.x),
      base64UrlDecode(jwk.y)
    )
  );
  return { jwk, publicB64 };
}

// RFC 8292: aud = the push service origin, exp <= 12h (spec §6 B8),
// sub identifies this application server. Throws when the key is
// missing or malformed — an unsigned push must never be sent.
export async function buildVapidAuthorization(
  endpoint: string,
  vapidPrivateKey: unknown,
  opts: { nowMs?: number; sub?: string } = {}
): Promise<VapidAuthorization> {
  const { jwk, publicB64 } = parseVapidPrivateKey(vapidPrivateKey);
  const nowMs = opts.nowMs ?? Date.now();
  const aud = new URL(endpoint).origin;
  const header = { typ: 'JWT', alg: 'ES256' };
  const claims = {
    aud,
    exp: Math.floor(nowMs / 1000) + 12 * 60 * 60,
    sub: opts.sub ?? 'https://apps-showcase.pages.dev',
  };
  const headerB64 = base64UrlEncode(new TextEncoder().encode(JSON.stringify(header)));
  const payloadB64 = base64UrlEncode(new TextEncoder().encode(JSON.stringify(claims)));
  const signingInput = `${headerB64}.${payloadB64}`;
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const der = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      new TextEncoder().encode(signingInput) as BufferSource
    )
  );
  const signature = base64UrlEncode(derToRawSignature(der));
  return {
    authorization: `vapid t=${signingInput}.${signature}, k=${publicB64}`,
    cryptoKey: `p256ecdsa=${publicB64}`,
  };
}

export function isPushExpiredStatus(status: number): boolean {
  return status === 404 || status === 410;
}

export type SendWebPushStatus = 'delivered' | 'expired' | 'failed';

export type SendWebPushReason =
  | 'delivered'
  | 'expired-subscription'
  | 'http-error'
  | 'transport-error'
  | 'vapid-error'
  | 'encryption-error';

export interface SendWebPushResult {
  status: SendWebPushStatus;
  httpStatus: number | null;
  reason: SendWebPushReason;
}

export interface SendWebPushDeps {
  fetchImpl?: typeof fetch;
  nowMs?: number;
}

// One encrypted POST to the push service. Never throws for a missing
// key, a bad subscription, or a transport failure — the caller counts
// the outcome and moves on (push is best-effort, §9 F2).
export async function sendWebPush(
  sub: PushSubscriptionKeys,
  payload: Uint8Array,
  env: any,
  deps: SendWebPushDeps = {}
): Promise<SendWebPushResult> {
  let auth: VapidAuthorization;
  try {
    auth = await buildVapidAuthorization(sub.endpoint, env?.VAPID_PRIVATE_KEY, {
      nowMs: deps.nowMs,
    });
  } catch {
    return { status: 'failed', httpStatus: null, reason: 'vapid-error' };
  }
  let body: Uint8Array;
  try {
    body = (await encryptPushPayload(payload, sub)).body;
  } catch {
    return { status: 'failed', httpStatus: null, reason: 'encryption-error' };
  }
  const fetchImpl = deps.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(sub.endpoint, {
      method: 'POST',
      headers: {
        'Content-Encoding': 'aes128gcm',
        TTL: '86400',
        // SPEC-NOTIF11-1.0.0 §2 slice 1 — RFC 8030: high urgency wakes
        // the device from Doze at once instead of waiting for a
        // maintenance window; the only standard lever for instant
        // delivery on Ali's 2G phone.
        Urgency: 'high',
        Authorization: auth.authorization,
        'Crypto-Key': auth.cryptoKey,
      },
      body: body as unknown as BodyInit,
    });
    const status = (res as { status?: number }).status ?? 0;
    if (status >= 200 && status < 300) return { status: 'delivered', httpStatus: status, reason: 'delivered' };
    if (isPushExpiredStatus(status)) return { status: 'expired', httpStatus: status, reason: 'expired-subscription' };
    return { status: 'failed', httpStatus: status, reason: 'http-error' };
  } catch {
    return { status: 'failed', httpStatus: null, reason: 'transport-error' };
  }
}
