// The installer's detached signature: an OpenSSH signature (PROTOCOL.sshsig) made with the SAME
// Ed25519 release key that signs the feed — no second key system. Anyone can check it with the
// `ssh-keygen` already on every Debian/Ubuntu server (openssh-client), before running anything:
//
//   ssh-keygen -Y verify -f <allowed signers file> -I blackbranch-release -n blackbranch-installer \
//     -s install.sh.sig < install.sh
//
// The publisher's side (tools/release.mjs cut) signs; verifyInstaller is the same check in node, run
// right after signing and by `tools/release.mjs verify --installer`. Imports nothing but node's own.

import { createHash, sign as edSign, verify as edVerify } from "node:crypto";
import { parsePublicKey, privateKeyOf, publicKeyString } from "./release.mjs";

/** The signature's namespace: a signature made for anything else (a git commit, a file of another
 *  purpose) never verifies as an installer's. */
export const INSTALLER_NAMESPACE = "blackbranch-installer";
/** The name the allowed-signers line gives the release key (`ssh-keygen -I`). */
export const SIGNER_IDENTITY = "blackbranch-release";
const MAGIC = Buffer.from("SSHSIG");
const HASH = "sha512";
const MAX_SIG_TEXT = 4096;

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const str = (x) => { const b = Buffer.isBuffer(x) ? x : Buffer.from(x, "utf8"); return Buffer.concat([u32(b.length), b]); };

/** The SSH wire form of an Ed25519 public key ("ed25519:<base64>" in). */
function keyBlob(pub) { return Buffer.concat([str("ssh-ed25519"), str(parsePublicKey(pub).raw)]); }

/** "ssh-ed25519 AAAA…" — the release key as ssh writes it. */
export function sshPublicKey(pub) { return `ssh-ed25519 ${keyBlob(pub).toString("base64")}`; }

/** The fingerprint `ssh-keygen` prints for the key ("SHA256:…", unpadded base64). */
export function sshFingerprint(pub) { return `SHA256:${createHash("sha256").update(keyBlob(pub)).digest("base64").replace(/=+$/, "")}`; }

/** The one line of an allowed-signers file that trusts the release key for installers only. */
export function allowedSignersLine(pub) { return `${SIGNER_IDENTITY} namespaces="${INSTALLER_NAMESPACE}" ${sshPublicKey(pub)}`; }

/** `sha256sum`'s own line for a file: `sha256sum -c` checks it. */
export function sha256Line(bytes, name) {
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(name)) throw new Error("not a file name a release publishes");
  return `${createHash("sha256").update(bytes).digest("hex")}  ${name}\n`;
}

// What is signed (PROTOCOL.sshsig): the namespace, the reserved field, the hash's name, the hash.
function signedData(bytes, reserved = Buffer.alloc(0)) {
  return Buffer.concat([MAGIC, str(INSTALLER_NAMESPACE), str(reserved), str(HASH), str(createHash(HASH).update(bytes).digest())]);
}

// A reader over SSH wire bytes: fixed-size takes and length-prefixed strings; throws when short.
function reader(buf) {
  let at = 0;
  const take = (n) => { if (at + n > buf.length) throw new Error("short"); const x = buf.subarray(at, at + n); at += n; return x; };
  return { take, field: () => take(take(4).readUInt32BE(0)), done: () => at === buf.length };
}

/** The armored detached signature of `bytes` (PEM PKCS#8 Ed25519 private key, or that key opened, in). */
export function signInstaller(bytes, privatePem) {
  const priv = privateKeyOf(privatePem);
  if (priv.asymmetricKeyType !== "ed25519") throw new Error("the signing key is not ed25519");
  const sig = edSign(null, signedData(bytes), priv);
  const blob = Buffer.concat([MAGIC, u32(1), str(keyBlob(publicKeyString(privatePem))), str(INSTALLER_NAMESPACE), str(""), str(HASH),
    str(Buffer.concat([str("ssh-ed25519"), str(sig)]))]);
  const b64 = blob.toString("base64").match(/.{1,76}/g).join("\n");
  return `-----BEGIN SSH SIGNATURE-----\n${b64}\n-----END SSH SIGNATURE-----\n`;
}

/** Check an armored signature over `bytes` against "ed25519:<base64>": the key, the namespace, the
 *  hash and the signature itself. → { ok: true } | { ok: false, reason } (fixed words). */
export function verifyInstaller(bytes, sigText, pub) {
  let want;
  try { want = keyBlob(pub); } catch { return { ok: false, reason: "no usable release key" }; }
  const no = { ok: false, reason: "the installer's signature does not read" };
  if (typeof sigText !== "string" || sigText.length > MAX_SIG_TEXT) return no;
  const m = /^-----BEGIN SSH SIGNATURE-----\n([A-Za-z0-9+/=\n]+)\n-----END SSH SIGNATURE-----\n?$/.exec(sigText);
  if (!m) return no;
  let p;
  try {
    const r = reader(Buffer.from(m[1].replace(/\n/g, ""), "base64"));
    if (!r.take(6).equals(MAGIC) || r.take(4).readUInt32BE(0) !== 1) return no;
    p = { key: r.field(), ns: r.field().toString("utf8"), reserved: r.field(), hash: r.field().toString("utf8"), sig: r.field() };
    if (!r.done()) return no;
    const s = reader(p.sig);
    if (s.field().toString("utf8") !== "ssh-ed25519") return no;
    p.raw = s.field();
    if (!s.done() || p.raw.length !== 64) return no;
  } catch { return no; }
  if (!p.key.equals(want)) return { ok: false, reason: "the installer is signed by a key that is not the release key" };
  if (p.ns !== INSTALLER_NAMESPACE) return { ok: false, reason: "the signature was made for something other than an installer" };
  if (p.hash !== HASH) return no;
  if (!edVerify(null, signedData(bytes, p.reserved), parsePublicKey(pub).key, p.raw)) return { ok: false, reason: "the installer's signature does not verify" };
  return { ok: true };
}
