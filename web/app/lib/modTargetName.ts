// A name a moderator TYPED (`/ban`, `/timeout`, `/unban`, `/purge`, the Mod Panel's Bans and Purge
// forms), resolved on the server to the person it means. ONE rule for every one of them:
//   • a full id pasted in means THAT id: `@alice:server` exactly, or a 12-hex canonical id; an
//     account id that matches only with other capitals is offered as a choice, never substituted;
//   • the site account whose id is `@<name>:<this server>`;
//   • a site display name;
//   • a linked platform account's name (Twitch, YouTube, Kick);
//   • a chatter on a platform, by the name they chat under — the window rule:
//       "Platform names are searched in the last 30 days of chat, and everyone who used the name
//       there is a choice; a name that matches no site account and no one in those 30 days is
//       searched in all older chat, and whoever is found there is offered to pick, never acted on
//       at once."
//     (A mistyped name, or a troll whose look-alike the fold does not know, would otherwise land a
//     ban and its purge on a regular who last chatted weeks ago.)
//     Every DIFFERENT person in the window counts, however many lines each wrote (grouped by person
//     before anything is cut), so a regular who shares tonight's troll's name makes the answer
//     "several", never a silent pick.
// Names match by their look-alike fold (nameFold.ts; both sides folded by the database's one
// function, stream.name_fold): capitals, accents, invisible characters and
// Cyrillic / Greek letters that look Latin count as the same, so a name made to look like another
// asks instead of reaching the wrong one. Displayed names are never folded.
// The matches are grouped by person (a canonical linked to site accounts IS those accounts; an
// account that was deleted is nobody). One person of AT MOST ONE site account → act on them, and say
// who (modWho.ts). A person whose identities reach two or more site accounts (two real people can
// share one linked platform login) is never acted on at once: each account is a choice of its own,
// and one more choice is all of them together, named as what it is. Several → the choices, most
// recently active first, each telling itself from the others, each with the id the next press sends;
// none → say so. Moderators only: the caller has passed requireMod, so who is
// linked to whom never reaches anyone else.
//
// Relative imports only: node --test loads this with no "@/" alias.
import { NATIVE_SQL } from "./nativePlatform.ts";
import { ERASED_CANONICAL } from "./erasedPerson.ts";
import { linkedMatrixIds, ACCOUNT_CANONICALS_SQL, SHARED_IDENTITY_PLATFORMS_SQL, accountsCanonicalsSql, canonicalsAccountsSql, type LinkQuery } from "./canonicalIdentity.ts";
import { foldSql } from "./nameFold.ts";
import { accountsText, idTag, sharedText, whoText, type Who } from "./modWho.ts";

/** Who a typed name acts on at once: one site account, or an identity with no live account. */
export type NamedTarget = { targetId: string } | { canonicalId: string };
/** `accountIds`: the "together" choice of a person spanning several site accounts — each of them
 *  (the action covers each), under `id`, the identity that joins them. */
export type NameChoice = { id: string; label: string; who: Who; accountIds?: string[] };
export type NameResolution =
  | { kind: "one"; target: NamedTarget; who: Who }
  /** `near`: a pasted account id that matched only with other capitals. `older`: found only in chat
   *  older than the window (offered even when one). `more`: choices not listed. */
  | { kind: "many"; choices: NameChoice[]; more: number; near: boolean; older?: boolean }
  | { kind: "none" };

type Row = Record<string, unknown>;
export type NameQuery = (sql: string, params: unknown[]) => Promise<{ rows: Row[] }>;

const CANONICAL_RE = /^[0-9a-f]{12}$/i;
/** The chat window of the rule at the head of this file.
 *  @test-only the resolver reads it here; its test places lines just inside and outside it. */
export const CHAT_WINDOW_DAYS = 30;
/** How many PEOPLE are listed as choices (each with all of their own); the rest are counted. */
const MAX_CHOICES = 8;
/** How many different chatters one search groups (the newest first). */
const MAX_CHATTERS = 50;

/** The words a "nobody by that name" answer says: what was searched. */
export function noneText(name: string): string {
  return `No one named “${name.slice(0, 64)}”. Searched site accounts, site names, and Twitch, YouTube and Kick names.`;
}

/** The words a "several people" answer says. The people themselves are the answer's choices, one
 *  button each wherever it is shown (the Bans and Purge forms, the result box of a typed command). */
export function manyText(name: string, r: { choices: NameChoice[]; more: number; near: boolean; older?: boolean }): string {
  const more = r.more > 0 ? ` ${r.more} more not listed.` : "";
  if (r.near) return `No account has exactly the id “${name.slice(0, 300)}”.`;
  if (r.older) return `No one used “${name.slice(0, 64)}” in the last ${CHAT_WINDOW_DAYS} days; found in older chat.${more}`;
  return `More than one person is named “${name.slice(0, 64)}”.${more}`;
}

// Site accounts by their id's name part, their display name, or a linked platform account's name.
const FOLD_NAME = foldSql("u.display_name"), FOLD_LINKED = foldSql("a.account_display_name");
const ACCOUNTS_BY_NAME_SQL = `
  SELECT u.matrix_id, u.display_name, m.how FROM site.users u JOIN (
    SELECT matrix_id, 'id' AS how FROM site.users WHERE lower(matrix_id COLLATE "C") = $2
    UNION
    SELECT u.matrix_id, 'name' AS how FROM site.users u WHERE ${FOLD_NAME} = $1
    UNION
    SELECT a.matrix_id, a.provider AS how FROM site.accounts a
     WHERE a.provider IN ('twitch', 'youtube', 'kick') AND ${FOLD_LINKED} = $1
  ) m ON m.matrix_id = u.matrix_id
  WHERE u.deleted_at IS NULL`;

// Chatters by the name they chat under on a platform, grouped by PERSON before anything is cut:
// one probe of idx_chat_log_name_fold (migrate-v196.sql: the fold is computed once per line when it
// is written, never per search), then the window's lines grouped by who wrote them. `$2` is the
// window in days.
const CHATTERS_BY_NAME_SQL = `
  SELECT user_id AS canonical,
         (array_agg(lower(platform) ORDER BY created_at DESC))[1] AS platform,
         (array_agg(username ORDER BY created_at DESC))[1] AS username,
         max(created_at) AS last
    FROM stream.chat_log
   WHERE ${foldSql("username")} = $1
     AND created_at > now() - make_interval(days => $2::int)
     AND platform NOT IN ${NATIVE_SQL} AND user_id IS NOT NULL AND user_id <> $3
   GROUP BY user_id
   ORDER BY last DESC
   LIMIT ${MAX_CHATTERS}`;
/** "All older chat": the window, widened to cover every line. */
const ALL_CHAT_DAYS = 365 * 100;

// The newest chat line of each account, by any identity linked to it (its own site canonical
// included): read on the chat log's (user_id, created_at) index.
const ACCOUNT_LAST_LINE_SQL = `
  SELECT acc.id AS matrix_id,
         (SELECT max(l.created_at) FROM stream.chat_log l
           WHERE l.user_id IN (SELECT canonical FROM ${ACCOUNT_CANONICALS_SQL.replaceAll("$1", "acc.id")})) AS last
    FROM unnest($1::text[]) AS acc(id)`;

type Person = { accounts: Set<string>; canonical: string | null; who: Who };
/** Per site account: its display name, the linked platform it was found by (null: its own name),
 *  its newest chat line by any identity linked to it, and the linked identities it shares with
 *  another live site account (what an action on it alone also reaches). */
type Account = { name: unknown; via: string | null; last: string | null; shared?: string[] };

const PLATFORM_ORDER = ["twitch", "kick", "youtube"];
const byPlatform = (a: string, b: string) => (PLATFORM_ORDER.indexOf(a) + 1 || 99) - (PLATFORM_ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b);

/** The platforms of the identities linked to `accounts` (either place a link lives) that a live site
 *  account OUTSIDE them also holds: what an action on `accounts` also lands on (its standing, and with
 *  purge on its lines). An identity is named by the platform accounts it holds. */
async function sharedPlatforms(accounts: readonly string[], q: NameQuery): Promise<string[]> {
  if (!accounts.length) return [];
  const { rows } = await q(SHARED_IDENTITY_PLATFORMS_SQL, [[...accounts]]);
  return rows.map((r) => String(r.platform)).sort(byPlatform);
}

/** Every live site account joined to `canonical` through the identities they share — the person a
 *  "together" choice under that identity is. A pressed choice's accounts must all be among these. */
export async function personAccounts(canonical: string, q: NameQuery): Promise<string[]> {
  const accounts = new Set<string>();
  let canonicals = [canonical.toLowerCase()];
  for (let round = 0; round < 6 && canonicals.length; round++) {
    const { rows } = await q(
      `SELECT DISTINCT a.m AS matrix_id FROM ${canonicalsAccountsSql("$1")} a
         JOIN site.users u ON u.matrix_id = a.m AND u.deleted_at IS NULL`, [canonicals]);
    const fresh = rows.map((r) => String(r.matrix_id)).filter((m) => !accounts.has(m));
    if (!fresh.length || accounts.size + fresh.length > 50) { for (const m of fresh) accounts.add(m); break; }
    for (const m of fresh) accounts.add(m);
    const next = await q(`SELECT DISTINCT c FROM ${accountsCanonicalsSql("$1")} x`, [fresh]);
    canonicals = next.rows.map((r) => String(r.c));
  }
  return [...accounts].sort();
}

/** The words a result carries about the site accounts an action reached, or null when the caller's
 *  own words stand (one account, nothing shared): two or more are each named ("Both site accounts:
 *  …", in the order the action took them); one account that shares an identity with another says so
 *  ("+ shared Kick account"); a "together" pick of `asked` accounts that reached fewer says how many
 *  ("1 of 2 site accounts (the other is gone): …") — never "Both" for an action that reached one. */
export async function reachedWords(accounts: readonly string[], q: NameQuery, asked?: number): Promise<string | null> {
  if (!accounts.length) return null;
  const ordered = [...accounts].sort();
  const names = new Map<string, string>();
  const { rows } = await q(`SELECT matrix_id, display_name FROM site.users WHERE matrix_id = ANY($1::text[])`, [ordered]);
  for (const r of rows) if (r.display_name) names.set(String(r.matrix_id), String(r.display_name));
  const each = ordered.map((a) => ({ name: names.get(a) ?? a.split(":")[0]!.slice(1), tag: idTag(a) }));
  const shared = await sharedPlatforms(ordered, q);
  const list = each.map((a) => `${a.name.slice(0, 64)} · ${a.tag}`).join(", ");
  if (asked != null && asked > ordered.length) {
    const gone = asked - ordered.length;
    return `${ordered.length} of ${asked} site accounts (${gone === 1 ? "the other is" : `${gone} are`} gone): ${list}${sharedText(shared)}`;
  }
  if (ordered.length >= 2) return accountsText(each, shared);
  return shared.length ? `${list}${sharedText(shared)}` : null;
}

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === "string" && v ? new Date(v).toISOString() : null);
const newer = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);
const siteWho = (id: string, displayName: unknown, via: string | null): Who =>
  ({ name: String(displayName || id.split(":")[0]!.slice(1)), from: "site", via, tag: idTag(id), lastSeen: null });

/** The id a person of at most one site account is acted on by: that account, or the identity. */
function personId(p: Person): NamedTarget {
  const [account] = [...p.accounts];
  return account ? { targetId: account } : { canonicalId: p.canonical! };
}

/** Each site account's newest line, from every identity linked to it (into `info`); then each
 *  person's, the newest of theirs. */
async function lastLines(people: Person[], info: Map<string, Account>, q: NameQuery): Promise<void> {
  const accounts = [...new Set(people.flatMap((p) => [...p.accounts]))];
  if (!accounts.length) return;
  const { rows } = await q(ACCOUNT_LAST_LINE_SQL, [accounts]);
  for (const r of rows) { const a = info.get(String(r.matrix_id)); if (a) a.last = iso(r.last); }
  for (const p of people) for (const a of p.accounts) p.who.lastSeen = newer(p.who.lastSeen, info.get(a)?.last ?? null);
}

const byRecent = (a: Who, b: Who) => (b.lastSeen ?? "").localeCompare(a.lastSeen ?? "") || a.tag.localeCompare(b.tag);

/** A person's choices: them; or, spanning several site accounts, each account alone (newest first)
 *  and then all of them together under the identity that joins them. */
function choicesOf(p: Person, info: Map<string, Account>, now: number): NameChoice[] {
  if (p.accounts.size <= 1) {
    const t = personId(p);
    return [{ id: "targetId" in t ? t.targetId : t.canonicalId, label: whoText(p.who, now), who: p.who }];
  }
  // Each account alone (newest first), saying the identities it shares with the others: acting on
  // it alone also lands there.
  const each = [...p.accounts].map((id) => {
    const a = info.get(id);
    return { id, who: { ...siteWho(id, a?.name, a?.via ?? null), lastSeen: a?.last ?? null, shared: a?.shared } };
  }).sort((x, y) => byRecent(x.who, y.who));
  const out: NameChoice[] = each.map(({ id, who }) => ({ id, label: whoText(who, now), who }));
  // No identity joins them (never by construction: accounts merge only through one): no "together".
  if (!p.canonical) return out;
  // Together: listed in the order the action takes them (and its result names them).
  const accountIds = [...p.accounts].sort();
  const together = accountIds.map((id) => each.find((e) => e.id === id)!.who);
  out.push({ id: p.canonical, label: accountsText(together, p.who.shared), who: { ...p.who, tag: idTag(p.canonical) }, accountIds });
  return out;
}

function answer(people: Person[], info: Map<string, Account>, near = false, older = false): NameResolution {
  if (people.length === 0) return { kind: "none" };
  // The most recently active first; then by tag, so the order never depends on the database's.
  const ordered = [...people].sort((a, b) => byRecent(a.who, b.who));
  if (ordered.length === 1 && ordered[0]!.accounts.size <= 1 && !near && !older) {
    return { kind: "one", target: personId(ordered[0]!), who: ordered[0]!.who };
  }
  const now = Date.now();
  // The limit counts PEOPLE: a person's own choices (each account, and all of them together) are
  // listed whole or not at all, never cut off from each other.
  const listed = ordered.slice(0, MAX_CHOICES);
  return { kind: "many", near, ...(older ? { older } : {}), more: ordered.length - listed.length, choices: listed.flatMap((p) => choicesOf(p, info, now)) };
}

/** What each found account shares with another site account (into `info`, and onto each person's
 *  words): an "alone" choice says it, and so does a person of one account found through a chain. */
async function sharedOf(people: Person[], info: Map<string, Account>, q: NameQuery): Promise<void> {
  for (const p of people) {
    for (const a of p.accounts) { const i = info.get(a); if (i) i.shared = await sharedPlatforms([a], q); }
    p.who.shared = await sharedPlatforms([...p.accounts], q);
  }
}

/** The person `input` names (see the head of this file). A failed read THROWS: the route answers
 *  503, never "no one by that name". */
export async function resolveTargetName(input: string, serverName: string, q: NameQuery): Promise<NameResolution> {
  const typed = input.trim();
  if (!typed) return { kind: "none" };

  if (CANONICAL_RE.test(typed)) {
    // Canonical ids are lower-case hex: other capitals name the same one, never another.
    const id = typed.toLowerCase();
    if (id === ERASED_CANONICAL) return { kind: "none" };
    const { rows } = await q(
      `SELECT u.name, l.platform, l.username, l.created_at FROM stream.users u
         LEFT JOIN LATERAL (SELECT lower(platform) AS platform, username, created_at FROM stream.chat_log
                             WHERE user_id = u.id ORDER BY created_at DESC LIMIT 1) l ON true
        WHERE u.id = $1`, [id]);
    const r = rows[0];
    if (!r) return { kind: "none" };
    return { kind: "one", target: { canonicalId: id },
      who: { name: String(r.username || r.name || id), from: String(r.platform || "site"), via: null, tag: idTag(id), lastSeen: iso(r.created_at) } };
  }

  // A full id: "@alice:server", or "alice:server" without its @. Exactly that id, or the choices.
  if (typed.includes(":")) {
    const full = typed.startsWith("@") ? typed : `@${typed}`;
    const { rows } = await q(
      `SELECT matrix_id, display_name FROM site.users WHERE lower(matrix_id) = lower($1) AND deleted_at IS NULL ORDER BY matrix_id`, [full]);
    const exact = rows.filter((r) => r.matrix_id === full);
    const info = new Map<string, Account>();
    const people: Person[] = (exact.length ? exact : rows).map((r) => {
      info.set(String(r.matrix_id), { name: r.display_name, via: null, last: null });
      return { accounts: new Set([String(r.matrix_id)]), canonical: null, who: siteWho(String(r.matrix_id), r.display_name, null) };
    });
    await lastLines(people, info, q);
    await sharedOf(people, info, q);
    return answer(people, info, exact.length === 0);
  }

  const name = typed.replace(/^@/, "");
  // The typed name is folded by the SAME function as every column it is compared with (the
  // database's stream.name_fold), never by a second implementation: a letter one side knows and the
  // other does not (a newer Unicode) would otherwise match only the other spelling's person.
  const key = String((await q(`SELECT ${foldSql("$1::text")} AS k`, [name])).rows[0]?.k ?? "");
  if (!key) return { kind: "none" };
  const people: Person[] = [];
  const byAccount = new Map<string, Person>();
  const info = new Map<string, Account>();
  /** Add `accounts` (and `canonical`) to the person holding any of them — every person holding one
   *  is the same person, merged into one — or to a new person. */
  const join = (accounts: string[], canonical: string | null, who: () => Who): Person => {
    const known = [...new Set(accounts.map((a) => byAccount.get(a)).filter((x): x is Person => !!x))];
    const p: Person = known[0] ?? { accounts: new Set(), canonical: null, who: who() };
    if (!known.length) people.push(p);
    for (const other of known.slice(1)) {
      for (const a of other.accounts) p.accounts.add(a);
      if (!p.canonical) p.canonical = other.canonical;
      p.who.lastSeen = newer(p.who.lastSeen, other.who.lastSeen);
      people.splice(people.indexOf(other), 1);
    }
    for (const a of accounts) p.accounts.add(a);
    for (const a of p.accounts) byAccount.set(a, p);
    if (canonical && !p.canonical) p.canonical = canonical;
    return p;
  };

  // The id's name part is plain ASCII: its key is the fold of what was typed.
  const accounts = await q(ACCOUNTS_BY_NAME_SQL, [key, `@${key}:${serverName.toLowerCase()}`]);
  for (const r of accounts.rows) {
    const id = String(r.matrix_id), how = String(r.how);
    const via = how === "id" || how === "name" ? null : how;
    const p = join([id], null, () => siteWho(id, r.display_name, via));
    // Found by its own name as well as a linked one: it is simply the site account.
    if (!via) p.who.via = null;
    const a = info.get(id);
    if (!a) info.set(id, { name: r.display_name, via, last: null });
    else if (!via) a.via = null;
  }

  // Chatters in the window; nobody at all by this name → every older line.
  let chatters = await q(CHATTERS_BY_NAME_SQL, [key, CHAT_WINDOW_DAYS, ERASED_CANONICAL]);
  const older = chatters.rows.length === 0 && people.length === 0;
  if (older) chatters = await q(CHATTERS_BY_NAME_SQL, [key, ALL_CHAT_DAYS, ERASED_CANONICAL]);
  if (chatters.rows.length) {
    // Every account each canonical belongs to: the one helper that reads both places a link lives.
    const linked = new Map<string, string[]>();
    for (const r of chatters.rows) linked.set(String(r.canonical), await linkedMatrixIds(String(r.canonical), q as unknown as LinkQuery));
    // A linked account that was deleted is nobody to act on: its canonical stands alone.
    const live = new Map<string, unknown>();
    const all = [...new Set([...linked.values()].flat())];
    if (all.length) {
      const { rows } = await q(`SELECT matrix_id, display_name FROM site.users WHERE matrix_id = ANY($1::text[]) AND deleted_at IS NULL`, [all]);
      for (const r of rows) live.set(String(r.matrix_id), r.display_name);
    }
    for (const r of chatters.rows) {
      const c = String(r.canonical), platform = String(r.platform);
      const accs = (linked.get(c) ?? []).filter((a) => live.has(a)).sort();
      for (const a of accs) if (!info.has(a)) info.set(a, { name: live.get(a), via: platform, last: null });
      const p = join(accs, c, () => accs.length
        ? siteWho(accs.length === 1 ? accs[0]! : c, live.get(accs[0]!), platform)
        : { name: String(r.username), from: platform, via: null, tag: idTag(c), lastSeen: null });
      p.who.lastSeen = newer(p.who.lastSeen, iso(r.last));
    }
  }
  await lastLines(people, info, q);
  await sharedOf(people, info, q);
  return answer(people, info, false, older);
}
