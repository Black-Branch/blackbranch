// What a Discord link joins (task 70, ADR 0158): the site knows that the Discord bridge's account
// for a Discord user (Out Of Your Element's puppet, `@_ooye_<name>:…`) IS the person who linked that
// Discord account here. Pure: SQL text and the refresh step over injected deps (node --test reads it).
//
// Two facts, kept apart:
//   • THE PROOF is the person's own link: a site.accounts row, provider 'discord', made only by
//     completing Discord's sign-in as that Discord account (Linked accounts › Link Discord, or a
//     sign-in through Discord: signinPrelink.ts). A Discord name is never proof.
//   • THE BRIDGE FACT is site.discord_puppets (v189): the Matrix account the bridge made for that
//     Discord user id, read from the bridge's own `sim` table through its door. It names nobody on its
//     own: every reader joins it to a link (or to the restriction a deleted account left on that
//     Discord id), so an unlink ends the join at once, whatever the row says.
// The bridge fact is believed only for an account the site itself calls a bridge ghost
// (discordSender.ts ghostPattern, from the site's own setting): a door that answered a real person's
// account would otherwise hand that person's lines, bans and looks to whoever linked the Discord id.
//
// What the join is used for, and who sees it:
//   • moderation (not consent-gated — enforcement): a site ban or timeout of the person reaches their
//     puppet through the reconciler's feed (desiredServer.ts BANS_SQL), and a mod's site ban of a
//     linked puppet is the person's (app/api/mod/ban). Mods see links either way.
//   • looks (consent-gated): a puppet's lines wear the person's site name, colour, style, pronouns,
//     ordinary badges and nickname, and a member list shows the person once — only while the account
//     holding the Discord link shows its links (linkConsent.ts accountShowsLinkSql, the narrow rule:
//     it shows this one self-claimed link, never the canonical's identities). The Discord id itself
//     never leaves the server.
import { accountShowsLinkSql } from "./linkConsent.ts";

/** A Discord user id (a snowflake). */
export const DISCORD_ID = /^[0-9]{17,20}$/;

/** Every (person, puppet) the site may act on: a live Discord link, or a deleted account's restriction
 *  on that Discord id (stream.erased_restrictions, written by the account's deletion while it was
 *  banned or had an open case — so deleting an account never frees its puppet). A FROM item with
 *  columns matrix_id, puppet_mxid. $1 = the ghost pattern (text; NULL = the bridge module is off, no rows). */
export const PUPPET_HOLDERS_SQL = `(
    SELECT a.matrix_id, p.puppet_mxid FROM site.accounts a
      JOIN site.discord_puppets p ON p.discord_id = a.provider_account_id
     WHERE a.provider = 'discord' AND $1::text IS NOT NULL AND p.puppet_mxid ~ $1::text
    UNION
    SELECT r.matrix_id, p.puppet_mxid FROM stream.erased_restrictions r
      JOIN site.discord_puppets p ON p.discord_id = r.platform_id
     WHERE r.platform = 'discord' AND (r.expires_at IS NULL OR r.expires_at > now())
       AND $1::text IS NOT NULL AND p.puppet_mxid ~ $1::text
  ) holders`;

/** The live site account a puppet IS (its Discord link), for a mod action on the puppet. Not
 *  consent-gated. $1 the puppet, $2 the ghost pattern. */
export const PERSON_OF_PUPPET_SQL = `SELECT a.matrix_id FROM site.discord_puppets p
    JOIN site.accounts a ON a.provider = 'discord' AND a.provider_account_id = p.discord_id
    JOIN site.users u ON u.matrix_id = a.matrix_id AND u.deleted_at IS NULL
   WHERE p.puppet_mxid = $1 AND $2::text IS NOT NULL AND p.puppet_mxid ~ $2::text
   LIMIT 1`;

/** The pairs a viewer may be SHOWN, for the asked ids ($1 text[], each a puppet or a person): the
 *  account HOLDING the Discord link shows its links (accountShowsLinkSql — the narrow rule, not the
 *  canonical-wide one: this shows the one link the person made through Discord's own sign-in plus what
 *  the account already shows on its own lines, and nothing of the canonical behind it, so unclaimed
 *  rows a mod or an old name match left on that canonical, or another account on it, do not bear on
 *  it). Columns puppet_mxid, person, person_name. $2 the ghost pattern. */
export const SHOWN_PUPPETS_SQL = `SELECT p.puppet_mxid, u.matrix_id AS person, u.display_name AS person_name, u.avatar_url AS person_avatar
    FROM site.discord_puppets p
    JOIN site.accounts a ON a.provider = 'discord' AND a.provider_account_id = p.discord_id
    JOIN site.users u ON u.matrix_id = a.matrix_id
   WHERE (p.puppet_mxid = ANY($1::text[]) OR u.matrix_id = ANY($1::text[]))
     AND $2::text IS NOT NULL AND p.puppet_mxid ~ $2::text
     AND ${accountShowsLinkSql("u.matrix_id")}
   ORDER BY p.puppet_mxid
   LIMIT 400`;

/** For the person's own Linked accounts row: does the site know the bridge's account for THEIR Discord
 *  link yet (it learns it once the bridge has met them)? $1 their Matrix id, $2 the ghost pattern. */
export const OWN_PUPPET_KNOWN_SQL = `SELECT EXISTS (SELECT 1 FROM site.accounts a
    JOIN site.discord_puppets p ON p.discord_id = a.provider_account_id
   WHERE a.matrix_id = $1 AND a.provider = 'discord' AND $2::text IS NOT NULL AND p.puppet_mxid ~ $2::text) AS known`;

/** The linked Discord ids whose puppet is not known yet, or was last read a day ago or more — at most
 *  100, in a random order so a long list is never starved by its first hundred. */
const TO_READ_SQL = `SELECT a.provider_account_id AS id FROM site.accounts a
    LEFT JOIN site.discord_puppets p ON p.discord_id = a.provider_account_id
   WHERE a.provider = 'discord' AND a.provider_account_id ~ '^[0-9]{17,20}$'
     AND (p.discord_id IS NULL OR p.seen_at < now() - interval '1 day')
   ORDER BY random() LIMIT 100`;

/** A puppet moved to another Discord id (it cannot in OOYE, but the row must stay unique): the old
 *  row goes first. Then the read is recorded. */
const FREE_MXID_SQL = `DELETE FROM site.discord_puppets WHERE puppet_mxid = $2 AND discord_id <> $1`;
const RECORD_SQL = `INSERT INTO site.discord_puppets (discord_id, puppet_mxid, seen_at) VALUES ($1, $2, now())
  ON CONFLICT (discord_id) DO UPDATE SET puppet_mxid = EXCLUDED.puppet_mxid, seen_at = now()`;

export type Sim = { userId: string; mxid: string };

export type PuppetDeps = {
  query: (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  /** The bridge's answer for these ids (the door's /v1/sims), or null when it cannot be asked. */
  askSims: (ids: string[]) => Promise<Sim[] | null>;
  /** The site's own ghost pattern (discordSender.ts), null while the bridge module is off. */
  ghostPattern: string | null;
  /** Ask the reconciler for a run now (community/reconcileRequest.ts). Called when a NEW puppet is
   *  recorded for a person whose ban or timeout is running, so it is applied at once rather than at
   *  the timer's next run (task 70 F3). */
  reconcile?: () => Promise<unknown>;
};

/** Is any of these puppets ($2 text[]) held by a person whose ban or timeout runs? $1 ghost pattern.
 *  One table holds both: a site ban is a site.bans row with no end, a timeout the same row with an
 *  end (community/modTimeout.ts and accountBans.ts write it; desiredServer.ts BANS_SQL reads it the
 *  same way), so reading site.bans covers timeouts too. A deleted account's holder (PUPPET_HOLDERS_SQL's
 *  second branch) keeps its site.bans row, so it is covered here as well. */
const BANNED_HOLDER_SQL = `SELECT EXISTS (SELECT 1 FROM ${PUPPET_HOLDERS_SQL}
    JOIN site.bans b ON b.matrix_id = holders.matrix_id
   WHERE holders.puppet_mxid = ANY($2::text[]) AND (b.expires_at IS NULL OR b.expires_at > now())) AS banned`;

/** Record the puppets the bridge names for `ids` → how many were recorded, or null (not asked). A
 *  sim the site would not call a ghost, or for an id that was not asked, is left out. */
export async function recordPuppets(ids: string[], deps: PuppetDeps): Promise<number | null> {
  const asked = [...new Set(ids.filter((id) => DISCORD_ID.test(id)))].slice(0, 100);
  if (!asked.length || !deps.ghostPattern) return null;
  const ghost = new RegExp(deps.ghostPattern);
  const sims = await deps.askSims(asked);
  if (!sims) return null;
  let n = 0;
  const fresh: string[] = [];
  for (const s of sims) {
    if (!asked.includes(s.userId) || typeof s.mxid !== "string" || !ghost.test(s.mxid)) continue;
    const before = (await deps.query(`SELECT puppet_mxid FROM site.discord_puppets WHERE discord_id = $1`, [s.userId])).rows[0]?.puppet_mxid;
    await deps.query(FREE_MXID_SQL, [s.userId, s.mxid]);
    await deps.query(RECORD_SQL, [s.userId, s.mxid]);
    if (before !== s.mxid) fresh.push(s.mxid);
    n++;
  }
  if (fresh.length && deps.reconcile) {
    const banned = (await deps.query(BANNED_HOLDER_SQL, [deps.ghostPattern, fresh])).rows[0]?.banned === true;
    if (banned) await deps.reconcile().catch(() => {});
  }
  return n;
}

/** One pass: the linked Discord ids whose puppet is unknown or a day old, asked of the bridge. */
export async function refreshPuppets(deps: PuppetDeps): Promise<number | null> {
  if (!deps.ghostPattern) return null;
  const { rows } = await deps.query(TO_READ_SQL, []);
  return recordPuppets(rows.map((r) => String(r.id)), deps);
}

/** At most one pass per `everyMs`, one at a time; a pass that fails is only tried again after the
 *  same wait. Anyone may set it off (a page drawing bridged names), so it costs nothing to ask often. */
export function createPuppetRefresher(run: () => Promise<unknown>, everyMs: number, now: () => number = Date.now) {
  let last = -Infinity;
  let running: Promise<void> | null = null;
  return (): Promise<void> | null => {
    if (running || now() - last < everyMs) return running;
    last = now();
    running = run().then(() => {}, () => {}).finally(() => { running = null; });
    return running;
  };
}

/** What a viewer's client is told about one id (the looks route): `a` the person a puppet is, with
 *  `n` their site name and `v` their site picture (an mxc:// address, the one their own site lines
 *  show; absent = they have none, and the row draws their letter, as their site lines do); or, on a
 *  person, `d` the puppet that is theirs. */
export type PuppetLook = { a?: string; n?: string; v?: string; d?: string };

/** SHOWN_PUPPETS_SQL rows → the answer per asked id. A puppet two people would claim (it cannot be:
 *  a Discord id has one holder) is shown as nobody's. */
export function puppetLooks(asked: string[], rows: { puppet_mxid: string; person: string; person_name: string | null; person_avatar?: string | null }[]): Record<string, PuppetLook> {
  const want = new Set(asked);
  const byPuppet = new Map<string, Set<string>>();
  for (const r of rows) byPuppet.set(r.puppet_mxid, (byPuppet.get(r.puppet_mxid) ?? new Set()).add(r.person));
  const out: Record<string, PuppetLook> = {};
  for (const r of rows) {
    if (byPuppet.get(r.puppet_mxid)!.size !== 1) continue;
    const v = typeof r.person_avatar === "string" && /^mxc:\/\/[^/\s]+\/[^/\s]+$/.test(r.person_avatar) ? r.person_avatar : null;
    if (want.has(r.puppet_mxid)) out[r.puppet_mxid] = { a: r.person, ...(r.person_name ? { n: r.person_name.slice(0, 100) } : {}), ...(v ? { v } : {}) };
    if (want.has(r.person) && !out[r.person]?.d) out[r.person] = { ...out[r.person], d: r.puppet_mxid };
  }
  return out;
}
