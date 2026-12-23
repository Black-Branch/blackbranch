// The stream.place client key: every install has one that never changes by itself, a hand-made one
// wins (a changed key ends every link made under it), and linking is offered once the streamer's
// stream.place account is set.
// Run: node --test app/lib/atprotoClientKey.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { JoseKey } from "@atproto/jwk-jose";
import "./testInstallValues.ts";
import { atprotoClientJwk } from "./atprotoClientKey.ts";
import { createInstanceReader } from "./instanceConfigServer.ts";

const KEY_A = "a1".repeat(32), KEY_B = "b2".repeat(32);

function withEnv<T>(env: { TOKEN_ENC_KEY?: string; ATPROTO_PRIVATE_JWK?: string }, run: () => T): T {
  const before = { t: process.env.TOKEN_ENC_KEY, a: process.env.ATPROTO_PRIVATE_JWK };
  const put = (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  put("TOKEN_ENC_KEY", env.TOKEN_ENC_KEY); put("ATPROTO_PRIVATE_JWK", env.ATPROTO_PRIVATE_JWK);
  try { return run(); } finally { put("TOKEN_ENC_KEY", before.t); put("ATPROTO_PRIVATE_JWK", before.a); }
}

test("an install with no key of its own signs with one the published half verifies, the same at every start", async () => {
  const jwk = withEnv({ TOKEN_ENC_KEY: KEY_A, ATPROTO_PRIVATE_JWK: "" }, atprotoClientJwk);
  assert.ok(jwk);
  assert.deepEqual(withEnv({ TOKEN_ENC_KEY: KEY_A }, atprotoClientJwk), jwk, "a restart changed the key: every link made under it would end");
  assert.notEqual(withEnv({ TOKEN_ENC_KEY: KEY_B }, atprotoClientJwk)?.d, jwk.d, "two installs share a key");
  assert.ok(!KEY_A.includes(Buffer.from(jwk.d, "base64url").toString("hex")), "the key is the secret it is derived from");

  // As atprotoClient.ts builds it, and as the account's server checks it against /oauth/jwks.json.
  const key = await JoseKey.fromImportable(jwk, "key1");
  const pub = key.publicJwk;
  assert.ok(pub);
  assert.equal(pub.kid, "key1");
  assert.equal((pub as { d?: unknown }).d, undefined, "the published half holds the private number");
  const jwt = await key.createJwt({ alg: "ES256" }, { iss: "https://site.example.test/oauth/client-metadata.json" });
  const [h, p, sig] = jwt.split(".");
  assert.ok(verify("sha256", Buffer.from(`${h}.${p}`), { key: createPublicKey({ key: pub, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url")));
});

test("a key made by hand is the one used; no key at all is null", () => {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const own = privateKey.export({ format: "jwk" });
  assert.deepEqual(withEnv({ TOKEN_ENC_KEY: KEY_A, ATPROTO_PRIVATE_JWK: JSON.stringify(own) }, atprotoClientJwk), own);
  assert.equal(withEnv({}, atprotoClientJwk), null);
});

test("stream.place is offered in Linked accounts once the streamer's own account is set, with no key set by hand", async () => {
  await import("./testTsx.ts");
  const { linkablePlatforms } = await import("./viewerLinks.ts");
  const offered = async (plain: Record<string, unknown>) => {
    const r = createInstanceReader({
      env: () => ({}), queryPlain: async () => Object.entries(plain).map(([key, value]) => ({ key, value })),
      fetchSecrets: async () => ({ values: {} }), queryChainBuilt: async () => false, now: () => Date.now(),
      log: { log() {}, warn() {}, error() {} },
    });
    assert.equal(await r.load(), true);
    (globalThis as { __instanceReader?: unknown }).__instanceReader = r;
    return withEnv({ TOKEN_ENC_KEY: KEY_A }, linkablePlatforms).includes("streamplace");
  };
  assert.equal(await offered({}), false);
  assert.equal(await offered({ "platform.streamplace.did": "did:plc:abcdefghijklmnopqrstuvwx" }), true);
});
