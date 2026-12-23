// The key the site signs its AT Protocol client assertions with (stream.place linking).
//
// Derived from TOKEN_ENC_KEY, so every install has one and nobody makes it. The two live and die
// together on purpose: the saved sessions this key renews are encrypted under TOKEN_ENC_KEY
// (atprotoSecretStore.ts), so whoever loses or replaces that key has lost the sessions already.
//
// A CHANGED KEY ENDS EVERY LINK: the account's server binds a session to the key that signed for it
// and refuses the next renewal, and each linked person has to reconnect. So an install that set its
// own key by hand (ATPROTO_PRIVATE_JWK, a P-256 private JWK) keeps it: that one wins.
//
// `.ts` extension on the import: exercised under `node --test`.
import { createECDH } from "node:crypto";
import { deriveFromTokenKey } from "./tokenCrypto.ts";

/** The order of P-256's group: a private key is a number from 1 to this less 1. */
const P256_ORDER = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");

type ClientJwk = { kty: "EC"; crv: "P-256"; alg?: "ES256"; x: string; y: string; d: string };

/** The private JWK, or null when there is neither a key set by hand nor a TOKEN_ENC_KEY. */
export function atprotoClientJwk(): ClientJwk | null {
  const own = process.env.ATPROTO_PRIVATE_JWK;
  if (own) return JSON.parse(own) as ClientJwk;
  // 48 bytes for a 32-byte number: the remainder is then even over the whole range.
  const seed = deriveFromTokenKey("atproto client key", 48);
  if (!seed) return null;
  const d = Buffer.from((BigInt(`0x${seed.toString("hex")}`) % (P256_ORDER - BigInt(1)) + BigInt(1)).toString(16).padStart(64, "0"), "hex");
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(d);
  const point = ecdh.getPublicKey(); // 0x04, x, y
  return {
    kty: "EC", crv: "P-256", alg: "ES256",
    x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url"), d: d.toString("base64url"),
  };
}
