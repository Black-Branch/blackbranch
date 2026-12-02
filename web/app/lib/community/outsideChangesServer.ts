// Made outside the site (task 85), server side: the newest finished run's bans and rooms the site did
// not make, the owner's decisions on them (site.mod_log, outsideChanges.ts), and POST
// /api/admin/community/outside, which records a decision. The route checks is_admin + same origin
// first and hands over to decideResponse.
//
// What each decision does is the reconciler's (install/matrix/reconcile-core.mjs): an Unban is its
// `unban` op — the one that lifts every site ban in the rooms — done on the next apply run for
// exactly the ban decided on (feed `liftBans`); an Adopt is its `adoptRow` import (feed `adoptRooms`).
// Keep and Leave out change nothing in the rooms: the entry stops waiting for a decision. Every
// decision is a mod-log row (the Mod history shows it), one per room, written in one statement.
import {
  adoptRoomsOf, banReason, DECISION_ACTIONS, foldDecisions, liftBansOf, outsideEntries, outsideView,
  type DecisionAction, type DecisionRow, type Decisions, type OutsideEntries, type OutsideView,
} from "./outsideChanges.ts";

type Queryable = { query: <R extends object>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> };

/** At most this many decision rows are read: far more than a community makes. */
const MAX_DECISIONS = 20_000;
const DECISIONS_SQL = `
  SELECT id, action, target_id, reason FROM site.mod_log
   WHERE action = ANY($1::text[]) ORDER BY id DESC LIMIT ${MAX_DECISIONS}`;
// The newest run that finished and looked at the whole community (an adopt run lists no bans).
const NEWEST_SQL = `
  SELECT drift FROM site.community_runs
   WHERE finished_at IS NOT NULL AND mode IN ('apply', 'report') ORDER BY id DESC LIMIT 1`;

/** The owner's decisions, folded (the newest per key wins). */
async function readDecisions(db: Queryable): Promise<Decisions> {
  const { rows } = await db.query<DecisionRow>(DECISIONS_SQL, [[...DECISION_ACTIONS]]);
  return foldDecisions(rows);
}

/** The newest finished run's entries, and the decisions on them. */
export async function outsideNow(db: Queryable): Promise<{ entries: OutsideEntries; decisions: Decisions; view: OutsideView }> {
  const [run, decisions] = await Promise.all([db.query<{ drift: unknown }>(NEWEST_SQL), readDecisions(db)]);
  const entries = outsideEntries(run.rows[0]?.drift);
  return { entries, decisions, view: outsideView(entries, decisions) };
}

/** What the community feed carries of the decisions: the Unbans and the Adopts to do. */
export async function feedDecisions(db: Queryable): Promise<{ liftBans: { roomId: string; userId: string; eventId: string }[]; adoptRooms: string[] }> {
  const d = await readDecisions(db);
  return { liftBans: liftBansOf(d), adoptRooms: adoptRoomsOf(d) };
}

type Client = Queryable & { release: () => void };
export type DecideDeps = {
  pool: Queryable & { connect: () => Promise<Client> };
  /** Ask the host for an apply run (an Unban or an Adopt is done by it). */
  ask: () => Promise<{ ok: true; requestedAt: string } | { ok: false; error: string }>;
  admin: string;
  log?: Pick<Console, "log" | "error">;
};

const NO_STORE = { "Cache-Control": "no-store" };
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

const USER = /^@[^\s:·]{1,255}:[^\s·]{1,255}$/;
const ROOM = /^![^\s·]{1,255}$/;
const BAN_DECISIONS = { keep: "community_ban_kept", unban: "community_ban_lifted", undo: "community_decision_undone" } as const;
const ROOM_DECISIONS = { adopt: "community_room_adopted", leave_out: "community_room_left_out", undo: "community_decision_undone" } as const;
const WORDS: Record<DecisionAction, string> = {
  community_ban_kept: "kept a ban made outside the site",
  community_ban_lifted: "unban: a ban made outside the site, lifted by the next community run",
  community_room_left_out: "left a room out of the Community page",
  community_room_adopted: "adopt: the next community run adds the room to the Community page",
  community_decision_undone: "undid a Community page decision",
};

type Row = { action: DecisionAction; target: string; reason: string };

/** The rows a decision writes, from what the server read (never ids from the browser beyond the one
 *  account or room named), or the refusal. */
function rowsFor(b: Record<string, unknown>, now: { entries: OutsideEntries; decisions: Decisions }): Row[] | { status: number; error: string } {
  if (b.kind === "ban") {
    const userId = typeof b.userId === "string" ? b.userId : "";
    const decision = b.decision as keyof typeof BAN_DECISIONS;
    if (!USER.test(userId) || !Object.hasOwn(BAN_DECISIONS, decision)) return { status: 400, error: "A ban's decision is keep, unban or undo, for one account." };
    const action = BAN_DECISIONS[decision];
    const bans = now.entries.bans.filter((x) => x.userId === userId);
    if (decision === "undo") {
      const rows = [...now.decisions.bans.keys()].filter((k) => k.startsWith(`${userId}\u0000`)).map((k) => {
        const roomId = k.split("\u0000")[1]!;
        const ban = bans.find((x) => x.roomId === roomId) ?? { roomId, userId, label: roomId, eventId: now.decisions.bans.get(k)!.eventId };
        return { action, target: userId, reason: banReason(`${WORDS[action]} (${ban.label})`, ban) };
      });
      return rows.length ? rows : { status: 409, error: "Nothing was decided for that account." };
    }
    if (!bans.length) return { status: 409, error: "That account is not in the last run's list any more. Press Check now, then try again." };
    if (decision === "unban" && bans.some((x) => !x.eventId)) {
      return { status: 409, error: "Not saved: the server's community runs are older than this site and do not say which ban is which. Update them, then try again." };
    }
    return bans.map((ban) => ({ action, target: userId, reason: banReason(`${WORDS[action]} (${ban.label})`, ban) }));
  }
  if (b.kind === "room") {
    const roomId = typeof b.roomId === "string" ? b.roomId : "";
    const decision = b.decision as keyof typeof ROOM_DECISIONS;
    if (!ROOM.test(roomId) || !Object.hasOwn(ROOM_DECISIONS, decision)) return { status: 400, error: "A room's decision is adopt, leave_out or undo, for one room." };
    const action = ROOM_DECISIONS[decision];
    const room = now.entries.rooms.find((r) => r.roomId === roomId);
    if (decision === "undo") {
      return now.decisions.rooms.has(roomId) ? [{ action, target: roomId, reason: `${WORDS[action]} (${room?.label ?? roomId})` }]
        : { status: 409, error: "Nothing was decided for that room." };
    }
    if (!room) return { status: 409, error: "That room is not in the last run's list any more. Press Check now, then try again." };
    return [{ action, target: roomId, reason: `${WORDS[action]} (${room.label})` }];
  }
  return { status: 400, error: "Say which ban or room this decision is for." };
}

const INSERT_SQL = `
  WITH batch AS (SELECT gen_random_uuid() AS id)
  INSERT INTO site.mod_log (action, target_id, performed_by, reason, batch_id)
  SELECT a, t, $4, r, batch.id FROM unnest($1::text[], $2::text[], $3::text[]) AS x(a, t, r), batch`;

/** POST /api/admin/community/outside {kind: "ban", userId, decision: keep|unban|undo}
 *  or {kind: "room", roomId, decision: adopt|leave_out|undo}. */
export async function decideResponse(req: Request, deps: DecideDeps): Promise<Response> {
  const raw = (await req.json().catch(() => null)) as unknown;
  const b = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (!b) return reply({ error: "Say which ban or room this decision is for." }, 400);
  const log = deps.log ?? console;
  const db = await deps.pool.connect();
  let rows: Row[];
  try {
    await db.query("BEGIN");
    // One decision at a time: two admins pressing at once write in order, each on what the other left.
    await db.query(`SELECT pg_advisory_xact_lock(hashtext('community.outside'))`);
    const out = rowsFor(b, await outsideNow(db));
    if (!Array.isArray(out)) { await db.query("ROLLBACK"); return reply({ error: out.error }, out.status); }
    rows = out;
    await db.query(INSERT_SQL, [rows.map((r) => r.action), rows.map((r) => r.target), rows.map((r) => r.reason), deps.admin]);
    await db.query("COMMIT");
  } catch (e) {
    await db.query("ROLLBACK").catch(() => {});
    log.error("[community] outside decision not saved:", e instanceof Error ? e.message : e);
    return reply({ error: "Not saved: the database did not answer. Try again." }, 503);
  } finally {
    db.release();
  }
  const runs = rows.some((r) => r.action === "community_ban_lifted" || r.action === "community_room_adopted");
  const asked = runs ? await deps.ask().catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) })) : null;
  log.log(`[community] ${deps.admin}: ${rows[0]!.action} on ${rows[0]!.target} (${rows.length} room${rows.length === 1 ? "" : "s"})${asked && !asked.ok ? ` (host not asked: ${asked.error})` : ""}`);
  return reply({ ok: true, rooms: rows.length, requestedAt: asked?.ok ? asked.requestedAt : null });
}
