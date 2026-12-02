// Admin nicknames (ADR 0148): an admin names a person, and only admins ever see it.
//
// One row per person in site.admin_nicknames (v179): keyed by their site account whenever they
// have one (so a linked Twitch or YouTube line shows it too), else by their canonical stream id
// (someone who chats only on a platform). The list leaves the server ONLY through
// GET /api/admin/nicknames, which requireAdmin() guards; no socket frame, no history row and no
// moderator's payload carries it, and the Mod history rows it writes are hidden from non-admins
// (api/mod/log). An account deletion removes the row and blanks the nickname from those Mod history
// rows' reason (accountDeletion.ts). Handlers take their dependencies so the tests run them without
// the app.
//
// Dependency-free on purpose (an `@/` alias import breaks node --test).
import { LINK_PAIRS_SQL as LINKS_SQL } from "./canonicalFromMatrix.ts";

const NICKNAME_MAX = 24;
const MXID = /^@[^:\s]+:\S+$/;
const CANONICAL = /^[0-9a-f]{12}$/;
// Control characters, the explicit bidi controls (bidi.ts) and line/paragraph separators: a
// nickname is one short line beside a name and may never reach outside its own span.
const REFUSED = /[\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/u;

/** The nickname as stored, or the words that say why not.
 *  @test-only exported for adminNickname.test.ts; setNicknameResponse (this file) is its caller. */
export function checkNickname(raw: unknown): { ok: true; nickname: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "Type a nickname." };
  if (REFUSED.test(raw)) return { ok: false, error: "A nickname can't contain control characters." };
  const nickname = raw.trim().normalize("NFC");
  const n = [...nickname].length;
  if (n === 0) return { ok: false, error: "Type a nickname." };
  if (n > NICKNAME_MAX) return { ok: false, error: `A nickname is at most ${NICKNAME_MAX} characters.` };
  return { ok: true, nickname };
}

type KeyCol = "matrix_id" | "canonical_id";

/** The account behind a canonical id, if it is linked to one that still exists. */
const ACCOUNT_OF_CANONICAL_SQL = `SELECT l.matrix_id FROM ${LINKS_SQL} l
  JOIN site.users u ON u.matrix_id = l.matrix_id AND u.deleted_at IS NULL
  WHERE l.canonical_id = $1 ORDER BY l.matrix_id LIMIT 1`;

/** Every nickname under every id the person is known by: a row's own key first, then its links
 *  (an account's row also answers for its platform identities, a platform identity's row for the
 *  account it was linked to later). One answer per id.
 *  @test-only exported for adminNickname.test.ts; nicknamesResponse (this file) is its caller. */
export const NICKNAMES_READ_SQL = `WITH n AS (SELECT matrix_id, canonical_id, nickname FROM site.admin_nicknames),
  links AS ${LINKS_SQL},
  pairs AS (
    SELECT COALESCE(n.matrix_id, n.canonical_id) AS k, n.nickname, 0 AS pri FROM n
    UNION ALL SELECT l.canonical_id, n.nickname, 1 FROM n JOIN links l ON l.matrix_id = n.matrix_id
    UNION ALL SELECT l.matrix_id, n.nickname, 1 FROM n JOIN links l ON l.canonical_id = n.canonical_id)
  SELECT DISTINCT ON (k) k, nickname FROM pairs WHERE k IS NOT NULL ORDER BY k, pri, nickname`;

// The rows of an account's own platform identities (set before they were linked): an account's
// set or clear removes them, so one person never carries two nicknames and Clear clears what the
// admin sees.
const LINKED_ROWS = `canonical_id IN (SELECT l.canonical_id FROM ${LINKS_SQL} l WHERE l.matrix_id = $1)`;

/** Set: the row and its ONE Mod history row in one statement (none when nothing changed). */
function setSql(col: KeyCol): string {
  const dropped = col === "matrix_id" ? `dropped AS (DELETE FROM site.admin_nicknames WHERE ${LINKED_ROWS} RETURNING 1),` : "";
  return `WITH ${dropped}
  up AS (
    INSERT INTO site.admin_nicknames (${col}, nickname, set_by) VALUES ($1, $2, $3)
    ON CONFLICT (${col}) WHERE ${col} IS NOT NULL
    DO UPDATE SET nickname = EXCLUDED.nickname, set_by = EXCLUDED.set_by, set_at = now()
    WHERE site.admin_nicknames.nickname IS DISTINCT FROM EXCLUDED.nickname
    RETURNING 1)
  INSERT INTO site.mod_log (action, target_id, performed_by, reason)
  SELECT 'nickname_set', $1, $3, $2 FROM up RETURNING id`;
}

/** Clear: the row (an account's also its identities' rows) and ONE Mod history row, only when
 *  something was there. */
function clearSql(col: KeyCol): string {
  return `WITH gone AS (
    DELETE FROM site.admin_nicknames WHERE ${col} = $1${col === "matrix_id" ? ` OR ${LINKED_ROWS}` : ""}
    RETURNING 1)
  INSERT INTO site.mod_log (action, target_id, performed_by, reason)
  SELECT 'nickname_cleared', $1, $2, 'cleared' FROM (SELECT 1 FROM gone LIMIT 1) g RETURNING id`;
}

/** The Mod history actions only admins may read (api/mod/log hides them from moderators). */
export const ADMIN_ONLY_LOG_ACTIONS = ["nickname_set", "nickname_cleared"] as const;

type Query = (sql: string, params: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
export type NicknameDeps = {
  /** requireAdmin(): the signed-in admin's matrix id, or null for anyone else. */
  admin: () => Promise<string | null>;
  query: Query;
};

const FORBIDDEN = () => new Response("Forbidden", { status: 403 });

/** Who a nickname is for: the account when there is one, else the platform identity. */
async function nicknameKey(body: { matrixId?: unknown; canonicalId?: unknown }, query: Query): Promise<{ col: KeyCol; id: string } | null> {
  if (typeof body.matrixId === "string" && body.matrixId.length <= 255 && MXID.test(body.matrixId)) {
    return { col: "matrix_id", id: body.matrixId };
  }
  if (typeof body.canonicalId === "string" && CANONICAL.test(body.canonicalId)) {
    const { rows } = await query(ACCOUNT_OF_CANONICAL_SQL, [body.canonicalId]);
    const account = rows[0]?.matrix_id;
    return typeof account === "string" ? { col: "matrix_id", id: account } : { col: "canonical_id", id: body.canonicalId };
  }
  return null;
}

/** GET /api/admin/nicknames → { nicknames: { [matrixId | canonicalId]: nickname } }, admins only. */
export async function nicknamesResponse(deps: NicknameDeps): Promise<Response> {
  if (!(await deps.admin())) return FORBIDDEN();
  const { rows } = await deps.query(NICKNAMES_READ_SQL, []);
  const nicknames: Record<string, string> = {};
  for (const r of rows) nicknames[String(r.k)] = String(r.nickname);
  return Response.json({ nicknames }, { headers: { "Cache-Control": "no-store" } });
}

/** POST /api/admin/nicknames {matrixId | canonicalId, nickname | null} — set, or clear with null. */
export async function setNicknameResponse(req: Request, deps: NicknameDeps): Promise<Response> {
  const admin = await deps.admin();
  if (!admin) return FORBIDDEN();
  const body = (await req.json().catch(() => null)) as { matrixId?: unknown; canonicalId?: unknown; nickname?: unknown } | null;
  if (!body || typeof body !== "object") return Response.json({ error: "Bad request." }, { status: 400 });
  const checked = body.nickname === null ? null : checkNickname(body.nickname);
  if (checked && !checked.ok) return Response.json({ error: checked.error }, { status: 400 });
  const key = await nicknameKey(body, deps.query);
  if (!key) return Response.json({ error: "Who is this for?" }, { status: 400 });
  if (!checked) {
    await deps.query(clearSql(key.col), [key.id, admin]);
    return Response.json({ ok: true, key: key.id, nickname: null });
  }
  await deps.query(setSql(key.col), [key.id, checked.nickname, admin]);
  return Response.json({ ok: true, key: key.id, nickname: checked.nickname });
}
