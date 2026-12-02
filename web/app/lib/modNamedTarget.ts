// Who a moderation request names, on the server: the body's `name` (what a moderator typed —
// modTargetName.ts, the one rule), else its `targetId` (a site account, matched whatever its
// capitals) or `canonicalId`. A request that names nobody, or more than one person, is answered here
// in words and logged (modRefusal.ts). SERVER ONLY; the caller has passed requireMod.
import pool from "@/lib/db";
import { matrixServerName } from "@/app/lib/matrixConfig";
import { resolveTargetName, noneText, manyText, personAccounts, reachedWords } from "@/app/lib/modTargetName";
import { logModRefusal, refusalJson } from "@/app/lib/modRefusal";
import { accountsText, idTag, whoText } from "@/app/lib/modWho";

const NOT_THEIRS_TEXT = "Those accounts are not all that person's. Search the name again.";

/** `who`: for a typed name, the person it reached, in words that tell them from a namesake
 *  (modWho.ts) — every answer carries it so the result says WHICH person was acted on. */
export type Named = {
  targetId: string | null; canonicalId: string | null; who: string | null;
  /** The "together" choice pressed (modTargetName.ts): each of its site accounts that exists now.
   *  The action covers each; null = the canonical's own linked accounts. */
  accountIds: string[] | null;
  /** How many accounts a pressed "together" choice carried (its result says when fewer were reached). */
  asked?: number;
};
const CANONICAL_RE = /^[0-9a-f]{12}$/i;
const ACCOUNT_RE = /^@[^\s:]{1,255}:[^\s]{1,255}$/;
/** The most accounts one person's choice may carry. */
const MAX_ACCOUNTS = 20;

/** The live accounts among `ids`, exactly as written (a pressed choice's, or the resolver's): one
 *  that is not an account now is nobody. THROWS on a failed read: the caller answers 503. */
async function liveAccounts(ids: string[]): Promise<string[]> {
  const { rows } = await pool.query<{ matrix_id: string }>(
    `SELECT matrix_id FROM site.users WHERE matrix_id = ANY($1::text[]) AND deleted_at IS NULL ORDER BY matrix_id COLLATE "C"`, [ids]);
  return rows.map((r) => r.matrix_id);
}

const UNAVAILABLE_TEXT = "Moderation check unavailable — try again shortly";
const GONE_TEXT = "That person is no longer there.";
export const unavailableResponse = () =>
  new Response(UNAVAILABLE_TEXT, { status: 503, headers: { "Retry-After": "5" } });

/** The target of `body`, or the refusal to send. `ctx` names the attempt for the log line. */
export async function namedTarget(
  body: { name?: unknown; targetId?: unknown; canonicalId?: unknown; accountIds?: unknown } | null,
  ctx: { action: string; route: string; by: string },
): Promise<Named | Response> {
  const refuse = (res: Response, why: string, target: string | null = null) => {
    logModRefusal({ ...ctx, target, status: res.status, why });
    return res;
  };
  if (typeof body?.name === "string" && body.name.trim()) {
    const typed = body.name.trim().slice(0, 300);
    let found;
    try {
      found = await resolveTargetName(typed, matrixServerName(), (sql, params) => pool.query(sql, params));
    } catch {
      return refuse(unavailableResponse(), "unavailable");
    }
    if (found.kind === "none") return refuse(refusalJson(404, noneText(typed)), "no_match");
    if (found.kind === "many") {
      const choices = found.choices.map((c) => ({ id: c.id, label: c.label, ...(c.accountIds ? { accountIds: c.accountIds } : {}) }));
      return refuse(refusalJson(409, manyText(typed, found), { choices }), found.near ? "near_id" : found.older ? "older_only" : "several_match");
    }
    const who = whoText(found.who);
    if ("targetId" in found.target) return { targetId: found.target.targetId, canonicalId: null, who, accountIds: null };
    return { targetId: null, canonicalId: found.target.canonicalId, who, accountIds: null };
  }
  const targetId = typeof body?.targetId === "string" && body.targetId ? body.targetId : null;
  const canonicalId = typeof body?.canonicalId === "string" && CANONICAL_RE.test(body.canonicalId) ? body.canonicalId.toLowerCase() : null;
  // A pressed "together" choice carries its accounts (with the identity that joins them). Those that
  // are gone since are left out; when none is left, nobody is acted on: never the identity's links of
  // now, which may be other people's.
  const carried = canonicalId && !targetId && Array.isArray(body?.accountIds) && body.accountIds.length > 0;
  const asked = carried
    ? [...new Set((body!.accountIds as unknown[]).filter((a): a is string => typeof a === "string" && ACCOUNT_RE.test(a)))].slice(0, MAX_ACCOUNTS)
    : [];
  let accountIds: string[] | null = null;
  if (carried) {
    // Every account the choice carries must be the person that identity is (joined to it through the
    // identities they share): an account from anywhere else is refused, and nothing is done.
    let person: string[];
    try { person = await personAccounts(canonicalId, (sql, params) => pool.query(sql, params)); } catch { return refuse(unavailableResponse(), "unavailable", canonicalId); }
    try { accountIds = asked.length ? await liveAccounts(asked) : []; } catch { return refuse(unavailableResponse(), "unavailable", canonicalId); }
    if (!accountIds.length) return refuse(refusalJson(404, GONE_TEXT), "gone", canonicalId);
    if (accountIds.some((a) => !person.includes(a))) return refuse(refusalJson(409, NOT_THEIRS_TEXT), "not_theirs", canonicalId);
    return { targetId, canonicalId, who: null, accountIds, asked: asked.length };
  }
  return { targetId, canonicalId, who: null, accountIds };
}

/** The words of a result about the site accounts it reached (modTargetName.ts reachedWords): each
 *  of two or more; one that shares an identity with another account; fewer than a "together" pick
 *  carried (`named.asked`). One account a typed name found: the name's own words (named.who). null:
 *  the caller's own words stand. Never throws: a failed read names each by
 *  its id alone (the action has already been written). */
export async function reachedText(accounts: readonly string[], named?: Pick<Named, "who" | "asked">): Promise<string | null> {
  const asked = named?.asked;
  // One account reached by a typed name: its own words already say who, and what it shares.
  if (accounts.length === 1 && named?.who && !(asked != null && asked > 1)) return named.who;
  try {
    return await reachedWords(accounts, (sql, params) => pool.query(sql, params), asked);
  } catch {
    const ordered = [...accounts].sort();
    if (asked != null && asked > ordered.length) return `${ordered.length} of ${asked} site accounts: ${ordered.map(idTag).join(", ")}`;
    return ordered.length < 2 ? null : accountsText(ordered.map((a) => ({ name: a.split(":")[0]!.slice(1), tag: idTag(a) })));
  }
}

/** The stored id of the site account `matrixId` names: that id exactly; else, with other capitals,
 *  the ONE account that matches (a control built from a name a chat line shows); null when there is
 *  none, or when several differ only in capitals (never a pick between two people). THROWS on a
 *  failed read: the caller answers 503. */
export async function siteAccountId(matrixId: string): Promise<string | null> {
  const { rows } = await pool.query<{ matrix_id: string }>(
    `SELECT matrix_id FROM site.users WHERE lower(matrix_id) = lower($1)`,
    [matrixId],
  );
  const exact = rows.find((r) => r.matrix_id === matrixId);
  if (exact) return exact.matrix_id;
  return rows.length === 1 ? rows[0]!.matrix_id : null;
}
