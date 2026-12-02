import { auth } from "@/auth";
import pool from "@/lib/db";
import { checkAccountCanonicalsCeiling, checkModerationCeiling, type CeilingOptions } from "./modCeiling";
import { authRefusal } from "./siteSession";
import { MOD_GATE_SQL, actsAsModerator, passesModGate, type ModGateRow } from "./modRole";

// Privilege ceiling for destructive moderation (ban/timeout/purge/merge): only an admin
// may act on an admin, a moderator or Staff, whether targeted by matrix id or by a linked
// platform canonical. `actorId` is the signed-in mod (from requireMod). Returns 403 to
// refuse, 503 when the database cannot answer (it fails closed), else null.
export function assertCanModerate(actorId: string, target: string, opts?: CeilingOptions): Promise<Response | null> {
  return checkModerationCeiling(actorId, target, (sql, params) =>
    pool.query<{ matrix_id: string; is_admin?: boolean; is_mod?: boolean; is_staff?: boolean }>(sql, params), opts);
}

// The ceiling for an action on account `matrixId` that is ALSO written onto its linked canonicals
// (ban, timeout, unban): the account itself, then every canonical (modCeiling.ts
// checkAccountCanonicalsCeiling). Before any write.
export async function assertCanModerateAccount(actorId: string, matrixId: string): Promise<Response | null> {
  const q = (sql: string, params: unknown[]) =>
    pool.query<{ matrix_id: string; is_admin?: boolean; is_mod?: boolean; is_staff?: boolean }>(sql, params);
  return (await checkModerationCeiling(actorId, matrixId, q)) ?? checkAccountCanonicalsCeiling(actorId, matrixId, q);
}

// Returns the signed-in admin's matrix id, or null if not signed in / not an
// admin. Used to gate badge create/assign writes.
export async function requireAdmin(): Promise<string | null> {
  const session = await auth();
  if (!session?.user?.id) return null;
  const { rows } = await pool
    .query(`SELECT is_admin FROM site.users WHERE matrix_id = $1`, [session.user.id])
    .catch(() => ({ rows: [] as { is_admin: boolean }[] }));
  return rows[0]?.is_admin ? session.user.id : null;
}

// Boolean form for server COMPONENTS (a page can't return a Response — it
// redirects instead). Routes keep using requireMod below. Same gate (modRole.ts).
export async function isModUser(): Promise<boolean> {
  const session = await auth();
  if (!session?.user?.id) return false;
  const { rows } = await pool
    .query<ModGateRow>(MOD_GATE_SQL, [session.user.id])
    .catch(() => ({ rows: [] as ModGateRow[] }));
  return passesModGate(rows[0]);
}

// Whether an account acts as a moderator now (modRole.ts actsAsModerator): for a route that serves
// everyone but shows a moderator more — a banned or timed-out mod sees what everyone sees.
export function isModerator(matrixId: string): Promise<boolean> {
  return actsAsModerator((sql, params) => pool.query(sql, params), matrixId);
}

// Returns the signed-in mod/admin's matrix id, or a ready-to-return error
// Response (401/403) if not. A banned or timed-out mod is refused (modRole.ts).
export async function requireMod(): Promise<string | Response> {
  const session = await auth();
  if (!session?.user?.id) return authRefusal(session) ?? new Response("Unauthorized", { status: 401 });
  const { rows } = await pool
    .query<ModGateRow>(MOD_GATE_SQL, [session.user.id])
    .catch(() => ({ rows: [] as ModGateRow[] }));
  if (!passesModGate(rows[0])) {
    const res = new Response("Forbidden", { status: 403 });
    refusedAccounts.set(res, session.user.id);
    return res;
  }
  return session.user.id;
}

// The signed-in account a requireMod refusal turned away, for the refusal's log line (modRefusal.ts):
// kept beside the Response, never in it, so nothing of it reaches the person refused.
const refusedAccounts = new WeakMap<Response, string>();

/** The account id `res` (a requireMod refusal) was refused for: null when signed out. */
export function refusedAccount(res: Response): string | null {
  return refusedAccounts.get(res) ?? null;
}
