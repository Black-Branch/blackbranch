// The message itself: RFC 8291's published example reproduced byte for byte, a fresh message
// decrypted by the receiver's side (written apart from the sender, in fixtures/fakePushService.ts),
// and the VAPID token verified against the public key it carries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { encryptPayload, vapidKeysFrom, vapidAuthorization, topicFor, keyFingerprint, MAX_PLAINTEXT } from "./webPush.ts";
import { decryptPush, verifyVapid, makeBrowserKeys } from "../fixtures/fakePushService.ts";

const u = (s: string) => Buffer.from(s.replace(/\s+/g, ""), "base64url");

// RFC 8291 §5 and Appendix A.
const RFC = {
  plaintext: "V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24",
  asPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  uaPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  header: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  ciphertext: "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
};

test("RFC 8291's example: the same header and ciphertext, byte for byte", () => {
  const out = encryptPayload(u(RFC.plaintext), RFC.uaPublic, RFC.auth, { salt: u(RFC.salt), senderPrivate: u(RFC.asPrivate) });
  assert.equal(out.subarray(0, 86).toString("base64url"), RFC.header);
  assert.equal(out.subarray(86).toString("base64url"), RFC.ciphertext);
  // …and the receiver's side reads it back with the browser's private key.
  assert.equal(decryptPush(out, { privateKey: u(RFC.uaPrivate), publicKey: u(RFC.uaPublic), auth: u(RFC.auth) }).toString(), "When I grow up, I want to be a watermelon");
});

test("a fresh message: new salt and sender key each time, and only the right browser reads it", () => {
  const ua = makeBrowserKeys();
  const msg = Buffer.from(JSON.stringify({ title: "Casey's place", body: "Casey is live: News night" }));
  const a = encryptPayload(msg, ua.p256dh, ua.authB64);
  const b = encryptPayload(msg, ua.p256dh, ua.authB64);
  assert.notDeepEqual(a.subarray(0, 16), b.subarray(0, 16), "a new salt");
  assert.notDeepEqual(a.subarray(21, 86), b.subarray(21, 86), "a new one-time key");
  assert.deepEqual(decryptPush(a, ua.keys), msg);
  const other = makeBrowserKeys();
  assert.throws(() => decryptPush(a, { ...other.keys, auth: ua.keys.auth }), "another browser's key cannot read it");
  assert.throws(() => decryptPush(a, { ...ua.keys, auth: randomBytes(16) }), "the wrong auth secret cannot read it");
});

test("malformed subscription keys and an over-long message are refused, never sent garbled", () => {
  const ua = makeBrowserKeys();
  assert.throws(() => encryptPayload(Buffer.from("x"), "AAAA", ua.authB64), /p256dh/);
  assert.throws(() => encryptPayload(Buffer.from("x"), ua.p256dh, "AAAA"), /auth/);
  assert.throws(() => encryptPayload(Buffer.alloc(MAX_PLAINTEXT + 1), ua.p256dh, ua.authB64), /longer/);
  assert.doesNotThrow(() => encryptPayload(Buffer.alloc(MAX_PLAINTEXT), ua.p256dh, ua.authB64));
});

test("VAPID: the token verifies under the key it names, for this push service, for at most a day", () => {
  const e = createECDH("prime256v1");
  e.generateKeys();
  const keys = vapidKeysFrom(e.getPrivateKey().toString("base64url"));
  assert.equal(keys.publicKey, e.getPublicKey().toString("base64url"), "the public key is the private key's");
  const now = Date.UTC(2026, 10, 9, 12);
  const header = vapidAuthorization("https://push.example.test/send/abc?x=1", keys, "https://site.test", now);
  const v = verifyVapid(header, "https://push.example.test", now);
  assert.equal(v.ok, true, v.ok ? "" : v.error);
  assert.equal(v.ok && v.claims.sub, "https://site.test");
  assert.ok(v.ok && v.claims.exp - now / 1000 <= 24 * 3600);
  assert.equal(verifyVapid(header, "https://other.example.test", now).ok, false, "another service's audience is refused");
  assert.equal(verifyVapid(header.replace(/k=.*/, `k=${makeBrowserKeys().p256dh}`), "https://push.example.test", now).ok, false, "a different key does not verify it");
  assert.throws(() => vapidKeysFrom(""), /not a P-256/);
});

test("a private scalar with a leading zero octet (1 key in 256; node's ECDH hands it over 31 octets long) is the same key", () => {
  const full = Buffer.concat([Buffer.from([0]), randomBytes(31)]);
  full[1] = full[1]! | 1; // keep the scalar non-zero and below the order
  const e = createECDH("prime256v1");
  e.setPrivateKey(full);
  const short = full.subarray(1).toString("base64url");
  const fromShort = vapidKeysFrom(short);
  assert.equal(fromShort.publicKey, vapidKeysFrom(full.toString("base64url")).publicKey);
  assert.equal(fromShort.publicKey, e.getPublicKey().toString("base64url"));
  const now = Date.UTC(2026, 10, 9, 12);
  assert.equal(verifyVapid(vapidAuthorization("https://push.example.test/x", fromShort, "https://site.test", now), "https://push.example.test", now).ok, true);
  assert.throws(() => vapidKeysFrom(Buffer.alloc(33, 1).toString("base64url")), /not a P-256/);
});

test("the topic is short, URL-safe and stable; the fingerprint names a key without showing it", () => {
  const t = topicFor("golive-s1");
  assert.match(t, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(topicFor("golive-s1"), t);
  assert.notEqual(topicFor("golive-s2"), t);
  assert.match(keyFingerprint("BP4z9KsN"), /^[A-Za-z0-9_-]{8}$/);
});
