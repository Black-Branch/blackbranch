// A viewer's PUBLIC id — what every public surface (the chat socket, the public chat history, the
// profile card) carries in place of their canonical stream id.
//
// Why: one canonical id per person rode every public chat frame, so anyone could group Twitch,
// YouTube, Kick and site lines by it and read who is who across platforms. The public id is made
// per person AND per platform: a person's Twitch lines and their YouTube lines carry two different
// public ids that nothing outside the install can tie together. It is stable (the same person on
// the same platform always gets the same id), so ignore, highlight, reply jumps and the card keep
// working within a platform.
//
// It is also REVERSIBLE by the install's own servers: a public id decrypts back to its canonical
// and platform with the install's key, so a route handed one (the profile card, a moderator's
// lookup) finds the person without a lookup table. Without the key it reveals nothing, and a
// changed or forged id fails its tag and decodes to null.
//
// Construction (deterministic authenticated encryption, the SIV pattern):
//   key   = HMAC-SHA256(secret, 'public-id/v1')        mac = HMAC(key,'mac')  enc = HMAC(key,'enc')
//   text  = canonical + '\n' + platform
//   tag   = HMAC-SHA256(mac, text)[0..8)               (8 bytes)
//   body  = AES-256-CTR(enc, iv = tag ‖ 8 zero bytes, text)
//   id    = 'p' + base64url(tag ‖ body)
// The leading 'p' keeps a public id from ever looking like a canonical (12 hex) or a Matrix id ('@').
//
// Do not import this file from a package: stream-api deploys `*.js` from its own folder. Each
// package carries a GENERATED, byte-identical copy (`node tools/gen-instance-schema.mjs`; the
// package's `check:instance-schema` fails when it drifts):
//   stream-api/publicId.generated.js   (CommonJS)
//   web/app/lib/publicId.generated.mjs (ESM)
// So this file imports NOTHING (the caller passes node's crypto module) and exports ONE name.

/**
 * @typedef {object} PublicIdCrypto  node's `crypto` module (only these three are used)
 * @property {Function} createHmac
 * @property {Function} createCipheriv
 * @property {Function} createDecipheriv
 */

export const PUBLIC_ID = {
  /** The id's prefix: no canonical (hex) and no Matrix id ('@') starts with it. */
  PREFIX: 'p',

  /**
   * The keys for one install, from its shared secret. Called once per process.
   * @param {PublicIdCrypto} crypto
   * @param {string} secret
   * @returns {{ mac: Buffer, enc: Buffer }}
   */
  keys(crypto, secret) {
    const root = crypto.createHmac('sha256', String(secret)).update('public-id/v1').digest();
    return {
      mac: crypto.createHmac('sha256', root).update('mac').digest(),
      enc: crypto.createHmac('sha256', root).update('enc').digest(),
    };
  },

  /**
   * The public id of one person on one platform; null when either part is missing.
   * @param {PublicIdCrypto} crypto
   * @param {{ mac: Buffer, enc: Buffer }} keys
   * @param {unknown} canonical
   * @param {unknown} platform
   * @returns {string | null}
   */
  make(crypto, keys, canonical, platform) {
    if (typeof canonical !== 'string' || !canonical || typeof platform !== 'string' || !platform) return null;
    if (canonical.includes('\n') || platform.includes('\n')) return null;
    const text = Buffer.from(`${canonical}\n${platform.toLowerCase()}`, 'utf8');
    const tag = crypto.createHmac('sha256', keys.mac).update(text).digest().subarray(0, 8);
    const iv = Buffer.concat([tag, Buffer.alloc(8)]);
    const c = crypto.createCipheriv('aes-256-ctr', keys.enc, iv);
    const body = Buffer.concat([c.update(text), c.final()]);
    return 'p' + Buffer.concat([tag, body]).toString('base64url');
  },

  /**
   * The canonical and platform behind a public id; null for anything that is not one this
   * install made (a canonical, a Matrix id, a forged or truncated id, another install's id).
   * @param {PublicIdCrypto} crypto
   * @param {{ mac: Buffer, enc: Buffer }} keys
   * @param {unknown} id
   * @returns {{ canonical: string, platform: string } | null}
   */
  parse(crypto, keys, id) {
    if (typeof id !== 'string' || id.length < 14 || id.length > 200 || id[0] !== 'p') return null;
    if (!/^p[A-Za-z0-9_-]+$/.test(id)) return null;
    const raw = Buffer.from(id.slice(1), 'base64url');
    if (raw.length < 11) return null;
    const tag = raw.subarray(0, 8);
    const iv = Buffer.concat([tag, Buffer.alloc(8)]);
    const d = crypto.createDecipheriv('aes-256-ctr', keys.enc, iv);
    const text = Buffer.concat([d.update(raw.subarray(8)), d.final()]);
    const check = crypto.createHmac('sha256', keys.mac).update(text).digest().subarray(0, 8);
    let diff = check.length ^ tag.length;
    for (let i = 0; i < tag.length; i++) diff |= check[i] ^ tag[i];
    if (diff !== 0) return null;
    const s = text.toString('utf8');
    const nl = s.indexOf('\n');
    if (nl <= 0 || nl === s.length - 1) return null;
    return { canonical: s.slice(0, nl), platform: s.slice(nl + 1) };
  },

  /**
   * THE consent predicate for showing a canonical's cross-platform link (owner decision
   * 2026-10-17). Two conditions, both required:
   *   1. no site account linked to the canonical — by site.platform_links OR by its native
   *      stream.links row (platform_id = the Matrix id) — has show_links off. One account's choice
   *      is never another's consent, so every account counts, by either link table;
   *   2. every platform account on the canonical is still LINKED (a site.platform_links row for
   *      that very platform account). Linking merges a platform identity into the account's
   *      canonical and unlinking removes only the site.platform_links row, so without this an
   *      unlinked platform name kept carrying the site name it was unlinked from.
   * Pair it with the account you show (which must itself have show_links on). Every reader of the
   * opt-in in both packages uses this text (a source scan holds them to it); only the shape of the
   * native-platform list differs per package, so it is passed in.
   * ⚠ It is two clauses joined by AND: negate it as NOT (…), never NOT … (web linkConsent.test.ts).
   * @param {string} canonicalExpr a developer-written SQL expression for the canonical id — never input
   * @param {string} nativeSql the package's NATIVE_SQL list, e.g. ('native')
   * @returns {string}
   */
  noOptOutSql(canonicalExpr, nativeSql) {
    return `NOT EXISTS (SELECT 1 FROM (
        SELECT matrix_id FROM site.platform_links WHERE canonical_id = ${canonicalExpr}
        UNION SELECT platform_id FROM stream.links WHERE platform IN ${nativeSql} AND canonical = ${canonicalExpr}
      ) consent_a JOIN site.users consent_u ON consent_u.matrix_id = consent_a.matrix_id
      WHERE NOT consent_u.show_links)
      AND NOT EXISTS (SELECT 1 FROM stream.links consent_l
        WHERE consent_l.canonical = ${canonicalExpr} AND consent_l.platform NOT IN ${nativeSql}
          AND NOT EXISTS (SELECT 1 FROM site.platform_links consent_p
            WHERE consent_p.canonical_id = consent_l.canonical AND consent_p.platform = consent_l.platform
              AND consent_p.platform_id = consent_l.platform_id))`;
  },

  /**
   * The SECOND consent rule (task 70, ADR 0158), narrower in what it may be used for: showing ONE
   * link the person made themselves through that platform's own sign-in — the Discord link in
   * site.accounts — and NOTHING of the canonical behind it (no platform identity merged into it, no
   * other account on it). The canonical-wide rule above guards identities a mod or an old name match
   * put on a canonical without the person's say; showing this one self-claimed link reveals none of
   * those, so those unclaimed rows do not bear on it, and another account on the same canonical is
   * not shown by it (its choice stays its own). What it needs is the holder's own consent: the
   * account that HOLDS the link has show_links on and is not deleted.
   * Use it only where what is shown is that link plus what the account already shows on its own
   * lines (its site name, colour, style, pronouns, ordinary badges). Anything that shows a
   * canonical's platform identities uses noOptOutSql. A source scan (web linkConsent.test.ts) holds
   * each reader to the rule it names.
   * @param {string} accountExpr a developer-written SQL expression for the holder's Matrix id — never input
   * @returns {string}
   */
  accountShowsLinkSql(accountExpr) {
    return `EXISTS (SELECT 1 FROM site.users consent_s
      WHERE consent_s.matrix_id = ${accountExpr} AND consent_s.show_links AND consent_s.deleted_at IS NULL)`;
  },
};
