// Admin Panel › Site › Community › Made outside the site (task 85): what the reconciler found in the
// community that the site did not make, and what the owner decided about each. PURE (no imports): the
// server reads the run log and the mod log and hands both here; the card, the Doctor, the feed and the
// Mod Panel's Bans list all read the same answer.
//
// Two kinds, from a run's drift (install/matrix/reconcile-core.mjs):
//   • a room ban made outside the site — `{ kind: "ban", roomId, userId, label, eventId? }`: someone
//     banned that account in that room by hand. Keep = the site records it as its own: it stays, it is
//     listed with the site's bans, and it is reported again only if it changes (a ban lifted and placed
//     again is another event). Unban = the reconciler lifts it on its next apply run (feed `liftBans`).
//   • a room not in the panel — the warn `not_in_panel`: the room is in the community but no row
//     knows it. Adopt = the next apply imports it as it is (feed `adoptRooms`). Leave out = it is not
//     reported any more; the room is never touched.
//
// The decisions are rows of site.mod_log (the audit the Mod history shows), one per room, each naming
// its CHOSEN VALUE as its action (never a flag): the newest row per key wins, and `undo` clears.
//   ban:  action community_ban_kept | community_ban_lifted, target the account,
//         reason "<words> · <room id> · <ban event id, or ->"
//   room: action community_room_left_out | community_room_adopted, target the room id
//   undo: action community_decision_undone, target as above (a ban's carries the room id as above)

export const DECISION_ACTIONS = ["community_ban_kept", "community_ban_lifted", "community_room_left_out", "community_room_adopted", "community_decision_undone"] as const;
export type DecisionAction = (typeof DECISION_ACTIONS)[number];

export type OutsideBan = { roomId: string; userId: string; label: string; eventId: string | null };
export type OutsideRoom = { roomId: string; label: string };
export type OutsideEntries = { bans: OutsideBan[]; rooms: OutsideRoom[] };

const ROOM_ID = /^![^\s·]{1,255}$/;
const USER_ID = /^@[^\s:·]{1,255}:[^\s·]{1,255}$/;
const EVENT_ID = /^\$[^\s·]{1,255}$/;
const text = (v: unknown, max = 200): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);

/** The two kinds out of a run's drift; anything not of that exact shape is not one of them. */
export function outsideEntries(drift: unknown): OutsideEntries {
  const bans: OutsideBan[] = [];
  const rooms: OutsideRoom[] = [];
  for (const e of Array.isArray(drift) ? drift : []) {
    if (!e || typeof e !== "object") continue;
    const o = e as Record<string, unknown>;
    if (o.kind === "ban" && o.op === undefined && typeof o.roomId === "string" && ROOM_ID.test(o.roomId) && typeof o.userId === "string" && USER_ID.test(o.userId)) {
      bans.push({ roomId: o.roomId, userId: o.userId, label: text(o.label) ?? o.roomId, eventId: typeof o.eventId === "string" && EVENT_ID.test(o.eventId) ? o.eventId : null });
    } else if (o.op === "warn" && o.code === "not_in_panel" && typeof o.roomId === "string" && ROOM_ID.test(o.roomId)) {
      if (!rooms.some((r) => r.roomId === o.roomId)) rooms.push({ roomId: o.roomId, label: text(o.label) ?? o.roomId });
    }
  }
  return { bans, rooms };
}

export type DecisionRow = { id: number | string; action: string; target_id: string; reason: string | null };
type BanDecision = { kind: "ban"; decision: "keep" | "unban"; eventId: string | null; at: number };
type RoomDecision = { kind: "room"; decision: "leave_out" | "adopt"; at: number };
export type Decisions = { bans: Map<string, BanDecision>; rooms: Map<string, RoomDecision> };

const banKey = (userId: string, roomId: string) => `${userId}\u0000${roomId}`;
const TAIL = / · (![^\s·]+) · (\$[^\s·]+|-)$/;

/** The reason a ban decision's row carries: words first (the Mod history shows them), then the room
 *  and the ban event the decision is about. */
export function banReason(words: string, ban: OutsideBan): string {
  return `${words} · ${ban.roomId} · ${ban.eventId ?? "-"}`;
}

/** The newest decision per key, rows in insertion order (id); `undo` clears the key. */
export function foldDecisions(rows: readonly DecisionRow[]): Decisions {
  const out: Decisions = { bans: new Map(), rooms: new Map() };
  const sorted = [...rows].sort((a, b) => Number(a.id) - Number(b.id));
  for (const r of sorted) {
    const at = Number(r.id);
    const tail = TAIL.exec(r.reason ?? "");
    if (r.action === "community_ban_kept" || r.action === "community_ban_lifted" || (r.action === "community_decision_undone" && tail)) {
      if (!tail || !USER_ID.test(r.target_id)) continue;
      const key = banKey(r.target_id, tail[1]!);
      if (r.action === "community_decision_undone") { out.bans.delete(key); continue; }
      out.bans.set(key, { kind: "ban", decision: r.action === "community_ban_kept" ? "keep" : "unban", eventId: tail[2] === "-" ? null : tail[2]!, at });
    } else if (r.action === "community_room_left_out" || r.action === "community_room_adopted" || r.action === "community_decision_undone") {
      if (!ROOM_ID.test(r.target_id)) continue;
      if (r.action === "community_decision_undone") { out.rooms.delete(r.target_id); continue; }
      out.rooms.set(r.target_id, { kind: "room", decision: r.action === "community_room_left_out" ? "leave_out" : "adopt", at });
    }
  }
  return out;
}

/** A ban's decision holds only for THAT ban: the same event (or, from a reader that knows no event,
 *  a decision made without one). */
function banDecisionFor(d: Decisions, b: OutsideBan): BanDecision | null {
  const x = d.bans.get(banKey(b.userId, b.roomId));
  return x && x.eventId === b.eventId ? x : null;
}

/** `liftable`: every one of its bans names its ban event, so an Unban can be done (a run from a
 *  reconciler older than the event ids names none, and the core lifts nothing without one). */
export type BanGroup = { userId: string; rooms: { roomId: string; label: string }[]; liftable: boolean };
export type OutsideView = {
  /** Waiting for the owner: bans per account, rooms. */
  open: { bans: BanGroup[]; rooms: OutsideRoom[] };
  /** Decided and still there: kept bans (the site's own now), Unbans and Adopts the next run does,
   *  rooms left out. */
  decided: { kept: BanGroup[]; unbanning: BanGroup[]; adopting: OutsideRoom[]; leftOut: OutsideRoom[] };
  /** How many things wait: ban accounts, the rooms they are banned in, rooms not in the panel. */
  counts: { banAccounts: number; banRooms: number; rooms: number };
};

function group(bans: readonly OutsideBan[]): BanGroup[] {
  const by = new Map<string, BanGroup>();
  for (const b of bans) {
    const g = by.get(b.userId) ?? { userId: b.userId, rooms: [], liftable: true };
    if (!g.rooms.some((r) => r.roomId === b.roomId)) g.rooms.push({ roomId: b.roomId, label: b.label });
    if (!b.eventId) g.liftable = false;
    by.set(b.userId, g);
  }
  return [...by.values()].sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
}

/** The card's answer: each entry of the newest run, open or decided. */
export function outsideView(entries: OutsideEntries, d: Decisions): OutsideView {
  const open: OutsideBan[] = [], kept: OutsideBan[] = [], unbanning: OutsideBan[] = [];
  for (const b of entries.bans) {
    const x = banDecisionFor(d, b);
    (x === null ? open : x.decision === "keep" ? kept : unbanning).push(b);
  }
  const openRooms: OutsideRoom[] = [], adopting: OutsideRoom[] = [], leftOut: OutsideRoom[] = [];
  for (const r of entries.rooms) {
    const x = d.rooms.get(r.roomId);
    (!x ? openRooms : x.decision === "adopt" ? adopting : leftOut).push(r);
  }
  const openBans = group(open);
  return {
    open: { bans: openBans, rooms: openRooms },
    decided: { kept: group(kept), unbanning: group(unbanning), adopting, leftOut },
    counts: { banAccounts: openBans.length, banRooms: open.length, rooms: openRooms.length },
  };
}

/** The feed's Unbans: every ban an admin chose to Unban, by its event (the core lifts it only while
 *  the room's ban is still that event; a decision without one is never acted on). */
export function liftBansOf(d: Decisions): { roomId: string; userId: string; eventId: string }[] {
  const out: { roomId: string; userId: string; eventId: string }[] = [];
  for (const [key, x] of d.bans) {
    if (x.decision !== "unban" || !x.eventId) continue;
    const [userId, roomId] = key.split("\u0000") as [string, string];
    out.push({ roomId, userId, eventId: x.eventId });
  }
  return out.sort((a, b) => (a.roomId + a.userId < b.roomId + b.userId ? -1 : 1));
}

/** The feed's Adopts: every room an admin chose to Adopt (the core skips one a row already knows). */
export function adoptRoomsOf(d: Decisions): string[] {
  return [...d.rooms].filter(([, x]) => x.decision === "adopt").map(([id]) => id).sort();
}
