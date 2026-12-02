// The announcements account's calls to the homeserver: post, join, and the read-only check the
// Doctor and the Announcements page show. Plain client-server API with the account's own token —
// nothing here is an admin call. Every answer is turned into words; a token never appears in one.

import type { AnnouncementContent } from "./announceText.ts";
import type { SendResult } from "./announcer.ts";

export type RoomFacts = {
  /** The token's account, or null with `tokenError`. */
  userId: string | null;
  tokenError: string | null;
  joined: boolean | null;
  /** The account's power in the room (null = could not read the room). A v12 creator is 1e9. */
  power: number | null;
  /** What posting a message needs, and what notifying the whole room (@room) needs. */
  postLevel: number | null;
  notifyLevel: number | null;
  /** The lowest level that moderates the room (ban, kick, redact, state_default): a seat at or above
   *  it lets the account — and its token — moderate there too. */
  modLevel: number | null;
  encrypted: boolean | null;
  roomError: string | null;
};

type Fetch = typeof fetch;
const enc = encodeURIComponent;
const CREATOR_POWER = 1e9;

/** A refusal in words: the server's own errcode and message, bounded. */
async function refusal(res: Response): Promise<{ errcode: string; words: string }> {
  const j = (await res.json().catch(() => null)) as { errcode?: unknown; error?: unknown } | null;
  const errcode = typeof j?.errcode === "string" ? j.errcode : "";
  const msg = typeof j?.error === "string" ? j.error.slice(0, 200) : "";
  return { errcode, words: `the homeserver answered ${res.status}${errcode ? ` ${errcode}` : ""}${msg ? `: ${msg}` : ""}` };
}

export function createAnnounceMatrix({ base, fetchImpl = (...a) => fetch(...a), timeoutMs = 10_000 }: { base: () => string; fetchImpl?: Fetch; timeoutMs?: number }) {
  const call = (token: string, method: string, path: string, body?: unknown) => fetchImpl(`${base().replace(/\/+$/, "")}/_matrix/client${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  const unreachable = (e: unknown) => `the homeserver did not answer (${e instanceof Error ? e.message.slice(0, 120) : "no answer"})`;

  async function join(roomId: string, token: string): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      const res = await call(token, "POST", `/v3/join/${enc(roomId)}`, {});
      if (res.ok) { await res.body?.cancel(); return { ok: true }; }
      const r = await refusal(res);
      return { ok: false, error: r.errcode === "M_FORBIDDEN" ? `the account cannot join the room (${r.words}): invite it first` : r.words };
    } catch (e) { return { ok: false, error: unreachable(e) }; }
  }

  /** Post one message under `txnId`. Not in the room yet: it joins once (an invite, or a room it may
   *  join) and posts again. A 400 / 413 is final; anything else is worth another try. */
  async function send(roomId: string, txnId: string, content: AnnouncementContent, token: string): Promise<SendResult> {
    const put = () => call(token, "PUT", `/v3/rooms/${enc(roomId)}/send/m.room.message/${enc(txnId)}`, content);
    try {
      let res = await put();
      if (res.status === 403) {
        const r = await refusal(res);
        const j = await join(roomId, token);
        if (!j.ok) return { ok: false, error: `${r.words}; ${j.error}` };
        res = await put();
      }
      if (res.ok) {
        const j = (await res.json().catch(() => null)) as { event_id?: unknown } | null;
        return typeof j?.event_id === "string" ? { ok: true, eventId: j.event_id } : { ok: false, error: "the homeserver gave no event id" };
      }
      const r = await refusal(res);
      return { ok: false, error: r.words, final: res.status === 400 || res.status === 413 };
    } catch (e) { return { ok: false, error: unreachable(e) }; }
  }

  async function stateOf<T>(token: string, roomId: string, type: string): Promise<{ status: number; content: T | null }> {
    const res = await call(token, "GET", `/v3/rooms/${enc(roomId)}/state/${enc(type)}/`);
    if (!res.ok) { await res.body?.cancel(); return { status: res.status, content: null }; }
    return { status: res.status, content: (await res.json().catch(() => null)) as T | null };
  }

  /** Read-only: who the token is, whether it is in the room, its power there, what posting and
   *  notifying need, and whether the room is encrypted. */
  async function check(roomId: string, token: string): Promise<RoomFacts> {
    const facts: RoomFacts = { userId: null, tokenError: null, joined: null, power: null, postLevel: null, notifyLevel: null, modLevel: null, encrypted: null, roomError: null };
    try {
      const who = await call(token, "GET", "/v3/account/whoami");
      if (!who.ok) { facts.tokenError = (await refusal(who)).words; return facts; }
      const j = (await who.json().catch(() => null)) as { user_id?: unknown } | null;
      if (typeof j?.user_id !== "string") { facts.tokenError = "the homeserver did not say whose token it is"; return facts; }
      facts.userId = j.user_id;
      const rooms = await call(token, "GET", "/v3/joined_rooms");
      if (!rooms.ok) { facts.roomError = (await refusal(rooms)).words; return facts; }
      const list = ((await rooms.json().catch(() => null)) as { joined_rooms?: unknown } | null)?.joined_rooms;
      facts.joined = Array.isArray(list) && list.includes(roomId);
      if (!facts.joined) return facts;
      type Power = { users?: Record<string, number>; users_default?: number; events?: Record<string, number>; events_default?: number; notifications?: { room?: number }; ban?: number; kick?: number; redact?: number; state_default?: number };
      const [pl, create, crypt] = await Promise.all([
        stateOf<Power>(token, roomId, "m.room.power_levels"),
        stateOf<{ room_version?: string; additional_creators?: string[] }>(token, roomId, "m.room.create"),
        stateOf<unknown>(token, roomId, "m.room.encryption"),
      ]);
      facts.encrypted = crypt.status === 200 ? true : crypt.status === 404 ? false : null;
      const p = pl.content ?? {};
      facts.postLevel = p.events?.["m.room.message"] ?? p.events_default ?? 0;
      facts.notifyLevel = p.notifications?.room ?? 50;
      facts.modLevel = Math.min(p.ban ?? 50, p.kick ?? 50, p.redact ?? 50, p.state_default ?? 50);
      // A v12 room's creators hold unlimited power and are never in the list: the create event's sender
      // (only in the full state — the state endpoint answers its content alone) and additional_creators.
      let creator = Array.isArray(create.content?.additional_creators) && create.content.additional_creators.includes(j.user_id);
      if (!creator && p.users?.[j.user_id] === undefined && Number(create.content?.room_version) >= 12) {
        const all = await call(token, "GET", `/v3/rooms/${enc(roomId)}/state`);
        const events = all.ok ? ((await all.json().catch(() => null)) as { type?: string; state_key?: string; sender?: string }[] | null) : (await all.body?.cancel(), null);
        creator = Array.isArray(events) && events.some((e) => e.type === "m.room.create" && e.state_key === "" && e.sender === j.user_id);
      }
      facts.power = creator ? CREATOR_POWER : p.users?.[j.user_id] ?? p.users_default ?? 0;
      if (pl.status !== 200 && pl.status !== 404) facts.roomError = `the room's power levels could not be read (${pl.status})`;
      return facts;
    } catch (e) {
      facts.tokenError = facts.userId ? null : unreachable(e);
      if (facts.userId) facts.roomError = unreachable(e);
      return facts;
    }
  }

  /** Of these rooms, the ones the token's account has joined and may post a message in (the room
   *  picker's order). A room whose levels cannot be read is not counted. */
  async function postable(roomIds: readonly string[], token: string): Promise<Set<string>> {
    const out = new Set<string>();
    const who = await call(token, "GET", "/v3/account/whoami");
    const me = who.ok ? ((await who.json().catch(() => null)) as { user_id?: unknown } | null)?.user_id : (await who.body?.cancel(), null);
    if (typeof me !== "string") return out;
    const rooms = await call(token, "GET", "/v3/joined_rooms");
    const list = rooms.ok ? ((await rooms.json().catch(() => null)) as { joined_rooms?: unknown } | null)?.joined_rooms : (await rooms.body?.cancel(), null);
    if (!Array.isArray(list)) return out;
    const joined = roomIds.filter((id) => list.includes(id)).slice(0, 50);
    type Power = { users?: Record<string, number>; users_default?: number; events?: Record<string, number>; events_default?: number };
    await Promise.all(joined.map(async (id) => {
      const pl = await stateOf<Power>(token, id, "m.room.power_levels").catch(() => null);
      if (!pl || (pl.status !== 200 && pl.status !== 404)) return;
      const p = pl.content ?? {};
      if ((p.users?.[me] ?? p.users_default ?? 0) >= (p.events?.["m.room.message"] ?? p.events_default ?? 0)) out.add(id);
    }));
    return out;
  }

  return { send, join, check, postable };
}
