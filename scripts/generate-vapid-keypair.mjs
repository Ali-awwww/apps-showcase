// SPEC-NOTIF-1.1.0 §4/§5 (B4) — generate a fresh P-256 VAPID keypair.
// Usage:
//   node scripts/generate-vapid-keypair.mjs [private-key-output-path]
// The private key is written as JWK JSON to the output path (mode 600)
// and NEVER printed. The public key (base64url, 65 bytes, public by
// design) is printed to stdout — it goes into the client code as a
// constant. Rotate by re-running: new key -> update the Cloudflare
// secret VAPID_PRIVATE_KEY -> redeploy; old subscriptions re-subscribe
// automatically on next app open (SPEC §14).
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync, chmodSync } from 'node:fs';

const outPath =
  process.argv[2] ?? `${process.env.HOME}/workspace/user/credentials/vapid-private-key.json`;

const { publicKey, privateKey } = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
});
const privJwk = privateKey.export({ format: 'jwk' });
const pubJwk = publicKey.export({ format: 'jwk' });
if (privJwk.kty !== 'EC' || privJwk.crv !== 'P-256' || !privJwk.d) {
  throw new Error('unexpected generated key shape');
}
// Uncompressed point form (RFC 8291 §4 / X9.62): 0x04 || x || y.
const pubRaw = Buffer.concat([
  Buffer.from([0x04]),
  Buffer.from(pubJwk.x, 'base64url'),
  Buffer.from(pubJwk.y, 'base64url'),
]);
if (pubRaw.length !== 65) throw new Error('public key is not 65 bytes');
writeFileSync(outPath, JSON.stringify(privJwk) + '\n', { mode: 0o600 });
chmodSync(outPath, 0o600);
console.log('VAPID public key (base64url, 65 bytes — safe to publish in client code):');
console.log(pubRaw.toString('base64url'));
console.log(`Private JWK written to ${outPath} (mode 600, never printed).`);
console.log('Set it as the Cloudflare secret VAPID_PRIVATE_KEY at deploy time.');
