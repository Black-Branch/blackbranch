// How a log line names a Patreon member or user: `m:<8 hex>` / `u:<8 hex>`, a keyed hash, never the
// id itself (the journal is kept for as long as its size allows and no account erase reaches it).
// The key is the install's own secret (STREAM_API_SECRET, the one the public ids use); a package
// without it uses a random key of its process (tags then hold within one run — enough for a log, and
// never a constant anyone can compute). The same derivation in both packages, so one member's lines
// carry the same tag in stream-api's journal and web's.
//
// Do not import this file from a package: each carries a GENERATED, byte-identical copy
// (`node tools/gen-instance-schema.mjs`; `check:instance-schema` fails when one drifts):
//   stream-api/patreonIds.generated.js   (CommonJS)
//   web/app/lib/patreonIds.generated.mjs (ESM)
// So this file imports NOTHING (the caller passes node's crypto module) and exports ONE name.

export const PATREON_IDS = {
  /** The tag key from the install's secret (the caller never passes an empty one). */
  key(crypto, secret) {
    return crypto.createHmac('sha256', String(secret)).update('patreon-log-tag/v1').digest();
  },

  /** A member as a log line names it. */
  memberTag(crypto, key, memberId) {
    const s = String(memberId ?? '');
    if (!s) return '?';
    return `m:${crypto.createHmac('sha256', key).update(`member:${s}`).digest('hex').slice(0, 8)}`;
  },

  /** A Patreon user as a log line names it. */
  userTag(crypto, key, userId) {
    const s = String(userId ?? '');
    if (!s) return '?';
    return `u:${crypto.createHmac('sha256', key).update(`user:${s}`).digest('hex').slice(0, 8)}`;
  },
};
