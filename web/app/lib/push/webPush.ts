// Web Push, the message itself: the payload encrypted to one browser (RFC 8291, aes128gcm per
// RFC 8188) and the site's signed claim to send it (VAPID, RFC 8292). node:crypto only — no
// library: it has every primitive (P-256 ECDH, HKDF, AES-128-GCM, ES256), and the request must go
// to the address the target check judged (pushTarget.ts), which a library's own request cannot.
// The push service sees only ciphertext; the browser alone holds the key to read it.
// SERVER ONLY. webPush.test.ts holds the encryption to RFC 8291's published example byte for byte.

import { createECDH, createPrivateKey, createHash, createCipheriv, hkdfSync, randomBytes, sign, type KeyObject } from "node:crypto";

const b64u = (b: Buffer | Uint8Array) => Buffer.from(b).toString("base64url");
const unb64u = (s: string) => Buffer.from(s, "base64url");

/** One record holds the whole message: the browser's 4096-octet record size, less the 86-octet
 *  header, the 16-octet tag and the delimiter.
 *  @test-only the test fills a message to it; encryptPayload is its caller. */
export const MAX_PLAINTEXT = 4096 - 86 - 16 - 1;

export type VapidKeys = { publicKey: string; privateKey: KeyObject };

/** The site's key pair from its private scalar (base64url, 32 octets) — the one stored value. */
export function vapidKeysFrom(d: string): VapidKeys {
  // A scalar with leading zero octets may come shorter (node's ECDH drops them, 1 key in 256):
  // the same number, padded back to the 32 octets the JWK form needs.
  const raw = unb64u(d);
  if (raw.length < 1 || raw.length > 32) throw new Error("the push key is not a P-256 private key");
  const priv = Buffer.concat([Buffer.alloc(32 - raw.length), raw]);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(priv);
  const pub = ecdh.getPublicKey();
  const privateKey = createPrivateKey({
    key: { kty: "EC", crv: "P-256", d: b64u(priv), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
    format: "jwk",
  });
  return { publicKey: b64u(pub), privateKey };
}

/** A short, stable fingerprint of a public key (the Doctor and the logs show this, never the key). */
export function keyFingerprint(publicKey: string): string {
  return createHash("sha256").update(publicKey).digest("base64url").slice(0, 8);
}

/** The Authorization header for one push service (its origin is the token's audience). */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, nowMs: number): string {
  const aud = new URL(endpoint).origin;
  // At most 24 hours ahead (RFC 8292 §2); 12 leaves room for a skewed clock either way.
  const claims = { aud, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: subject };
  const signing = `${b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })))}.${b64u(Buffer.from(JSON.stringify(claims)))}`;
  const sig = sign("sha256", Buffer.from(signing), { key: keys.privateKey, dsaEncoding: "ieee-p1363" });
  return `vapid t=${signing}.${b64u(sig)}, k=${keys.publicKey}`;
}

/** @test-only the RFC's example fixes the salt and the sender's one-time key; nothing else does. */
export type EncryptFixed = { salt: Buffer; senderPrivate: Buffer };

/**
 * The body of one push: `plaintext` encrypted to the browser whose subscription keys these are
 * (`p256dh` its public key, `auth` its secret, both base64url as the browser gave them).
 * Throws on a malformed key or a message too long for one record.
 */
export function encryptPayload(plaintext: Buffer, p256dh: string, auth: string, fixed?: EncryptFixed): Buffer {
  const uaPublic = unb64u(p256dh);
  const authSecret = unb64u(auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error("the subscription's p256dh key is not a P-256 public key");
  if (authSecret.length !== 16) throw new Error("the subscription's auth secret is not 16 octets");
  if (plaintext.length > MAX_PLAINTEXT) throw new Error(`the message is longer than ${MAX_PLAINTEXT} octets`);
  // A fresh key pair and salt for every message (RFC 8291 §3.1).
  const ecdh = createECDH("prime256v1");
  if (fixed) ecdh.setPrivateKey(fixed.senderPrivate); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const salt = fixed ? fixed.salt : randomBytes(16);
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", ecdhSecret, authSecret, keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // 0x02: the last (and only) record's delimiter, no padding.
  const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

/** A Topic header value (≤ 32 base64url characters): a newer message under the same topic replaces
 *  one the push service still holds, so a retry whose first answer was lost does not queue twice. */
export function topicFor(tag: string): string {
  return createHash("sha256").update(tag).digest("base64url").slice(0, 32);
}
