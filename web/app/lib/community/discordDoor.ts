// The Discord page's second way to its bridge: the bridge's door (install/ooye/door.js), for an
// install whose bridge runs on ANOTHER machine than the site, where no host can reach into it. The
// door does what the bundle's host does inside the bridge (the same link.js and links.js), so the
// page's handlers (discordAdmin.ts) are the same either way; this file only answers their deps.
// SERVER ONLY.
//
// The address and the key are admin settings (discordBridge.doorUrl, discordBridge.doorKey: sealed
// at rest, never sent to the browser), read again at every call. The address is untrusted:
//   • an address literal only (no name, so nothing to re-resolve between a check and a send);
//   • never loopback, link-local, metadata or the other ranges the shared rule refuses
//     (addressRule.generated.mjs); plain http only to a private address (a bridge on the same
//     network as the site is the case this exists for), https otherwise;
//   • no redirect followed, one wall-clock deadline per call, a capped answer;
//   • every failure is one of a few fixed sentences: no error text, no key, no address in them.
import { ADDRESS_RULE } from "../addressRule.generated.mjs";
import { bridgeLinksFrom, type BridgeLinks } from "./discordLinks.ts";
import type { BridgeAnswer, BridgeCall } from "./discordLink.ts";
import type { BridgeState, DiscordDeps } from "./discordAdmin.ts";
import type { BridgeAccounts } from "./desiredServer.ts";

export type DoorConfig = { base: string; key: string };
type Fetch = (input: string, init: RequestInit) => Promise<Response>;
type Queryable = { query: <R extends object>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> };

const READ_MS = 10_000;
// A link call syncs the room first on the bridge's side; the door's own child waits 45 s.
const CALL_MS = 50_000;
const CAP_BYTES = 1_048_576;
const KEY = /^[\x21-\x7e]{32,512}$/;
const PRIVATE = [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16]] as const;

const v4int = (a: string) => a.split(".").reduce((n, o) => n * 256 + Number(o), 0);
function isPrivate(n: { family: number; address: string }): boolean {
  if (n.family === 6) return /^f[cd][0-9a-f]{0,2}:/.test(n.address);
  return PRIVATE.some(([b, len]) => (v4int(n.address) >>> (32 - len)) === (v4int(b) >>> (32 - len)));
}

/** The address as set → the base the door is asked at, or why it is not one.
 *  @test-only exported for the address rule's own test; doorConfigFrom is its caller */
export function doorAddress(raw: unknown): { ok: true; base: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, error: "no address" };
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return { ok: false, error: "not an address" }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, error: "not http or https" };
  if (u.username || u.password || u.search || u.hash) return { ok: false, error: "no user name, query or fragment" };
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const n = ADDRESS_RULE.normalizeAddress(host);
  if (!n) return { ok: false, error: "the machine's address (its numbers), not a name" };
  if (ADDRESS_RULE.addressProblem(n.address, null, "bridge doors")) return { ok: false, error: "an address the site never sends to" };
  if (u.protocol === "http:" && !isPrivate(n)) return { ok: false, error: "plain http only to an address on your own network" };
  return { ok: true, base: `${u.origin}${u.pathname.replace(/\/+$/, "")}` };
}

/** The settings → the door, null when none is set (the bundle's host is used), or "bad" (set, unusable). */
export function doorConfigFrom(address: string | null, key: string | null): DoorConfig | null | "bad" {
  if (!address) return null;
  const a = doorAddress(address);
  if (!a.ok || !key || !KEY.test(key)) return "bad";
  return { base: a.base, key };
}

type Asked = { status: number; json: unknown } | null;

/** One request to the door: its status and JSON, or null (no answer in time, a redirect, too big, not JSON).
 *  @test-only exported for the deadline and cap tests; doorDeps and the feed readers are its callers */
export async function askDoor(cfg: DoorConfig, path: string, init: { method: "GET" | "POST"; body?: unknown }, ms: number, f: Fetch = fetch): Promise<Asked> {
  try {
    const res = await f(`${cfg.base}${path}`, {
      method: init.method, redirect: "manual", signal: AbortSignal.timeout(ms), cache: "no-store",
      headers: { Authorization: `Bearer ${cfg.key}`, Accept: "application/json", ...(init.body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    if (res.status >= 300 && res.status < 400) { await res.body?.cancel().catch(() => {}); return null; }
    if (Number(res.headers.get("content-length") ?? 0) > CAP_BYTES) { await res.body?.cancel().catch(() => {}); return null; }
    const reader = res.body?.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    if (reader) for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > CAP_BYTES) { await reader.cancel().catch(() => {}); return null; }
      parts.push(value);
    }
    const text = Buffer.concat(parts).toString("utf8");
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { return null; }
    return { status: res.status, json };
  } catch {
    return null;
  }
}

const ROOM_ID = /^![^\s/?#]{1,254}$/;
const SNOWFLAKE = "\\d{17,20}";
const SPACE_VERB = new RegExp(`^discord-(link-space|privacy|unlink-space)-(${SNOWFLAKE})$`);
const ROOM_VERB = new RegExp(`^discord-(link|unlink)-(${SNOWFLAKE})-(${SNOWFLAKE})$`);
// The host's rule (install/blackbranch discord_channel_room): only a row the panel may link.
const LINKABLE_ROOM_SQL = `SELECT matrix_room_id FROM site.community_rooms WHERE discord_channel_id = $1 AND see_rule = 'everyone'
  AND post_rule = 'everyone' AND NOT archived AND NOT encrypted AND matrix_room_id IS NOT NULL LIMIT 1`;

const NOT_REACHED = "The site cannot reach the bridge's door at its address.";
const NOT_LET_IN = "The bridge's door did not accept the site's key.";

/** The bridge's word as the door says it, in the page's three states. */
function stateOf(a: Asked): BridgeState {
  if (!a) return { state: "waiting", words: NOT_REACHED };
  if (a.status === 401) return { state: "waiting", words: NOT_LET_IN };
  const word = a.status === 200 ? (a.json as { state?: unknown } | null)?.state : null;
  switch (word) {
    case "running": return { state: "on", words: "on and running (on another machine)" };
    case "setup": return { state: "waiting", words: "on: starting" };
    case "retrying": return { state: "waiting", words: "stopped; starting again (Discord or the homeserver did not let it in)" };
    case "waiting-settings": return { state: "waiting", words: "waiting for its settings on its own machine" };
    case "waiting-storage": return { state: "waiting", words: "waiting: it cannot write its data folder on its own machine" };
    default: return { state: "waiting", words: "The bridge's door answered, but not with the bridge's state." };
  }
}

export type DoorDeps = Pick<DiscordDeps, "call" | "canCall" | "links" | "askHost" | "hostAnswer" | "bridgeState" | "liveLinks">;

/**
 * The page's deps that reach the bridge, answered by its door. `config` is read at every call (a
 * setting changed meanwhile is used at once); "bad" or null makes every call refuse. The host's
 * request-then-answer shape is kept: a door answers at once, so an ask does the work and leaves its
 * answer for hostAnswer, within this one request's deps.
 */
export function doorDeps(o: { config: () => DoorConfig | null | "bad"; pool: Queryable; serviceUserId: () => string; hubRoomId: () => Promise<string | null>; fetch?: Fetch; now?: () => number }): DoorDeps {
  const f = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  let answer: { ok: boolean; at: string; message: string } | null = null;
  const cfg = () => { const c = o.config(); return c && c !== "bad" ? c : null; };
  const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");

  const links = async (): Promise<BridgeLinks | null> => {
    const c = cfg();
    if (!c) return null;
    const a = await askDoor(c, "/v1/links", { method: "GET" }, READ_MS, f);
    return a?.status === 200 ? bridgeLinksFrom(a.json) : null;
  };

  const call: BridgeCall = async (verb) => {
    const c = cfg();
    if (!c) return { hostRefused: "the bridge's door is not set up" };
    let action: string, args: string[];
    const [, sAct, sGuild] = SPACE_VERB.exec(verb) ?? [];
    const [, rAct, rGuild, rChannel] = ROOM_VERB.exec(verb) ?? [];
    if (sAct && sGuild) {
      action = sAct;
      if (action === "link-space") {
        const hub = await o.hubRoomId();
        if (!hub || !ROOM_ID.test(hub)) return { hostRefused: "the community has no main space yet" };
        args = [sGuild, hub];
      } else args = [sGuild];
    } else if (rAct && rGuild && rChannel) {
      action = rAct;
      if (action === "link") {
        const row = (await o.pool.query<{ matrix_room_id: string }>(LINKABLE_ROOM_SQL, [rChannel])).rows[0]?.matrix_room_id;
        if (!row || !ROOM_ID.test(row)) return { hostRefused: "no room the panel may link is marked for that channel" };
        args = [rGuild, row, rChannel];
      } else args = [rGuild, rChannel];
    } else return { hostRefused: "not a Discord call" };
    const a = await askDoor(c, "/v1/call", { method: "POST", body: { action, mxid: o.serviceUserId(), args } }, CALL_MS, f);
    if (!a) return null;
    if (a.status === 401) return { hostRefused: NOT_LET_IN };
    const j = a.json as Partial<BridgeAnswer> | null;
    if (a.status !== 200 || !j || typeof j.ok !== "boolean" || !(j.status === null || typeof j.status === "number")) {
      return { hostRefused: "the bridge's door could not make the call" };
    }
    return { ok: j.ok, status: j.status, data: typeof j.data === "string" ? j.data.slice(0, 400) : "" };
  };

  return {
    canCall: !!cfg(),
    liveLinks: true,
    call,
    links,
    askHost: async (verb) => {
      const c = cfg();
      if (!c) return { ok: false, error: "the bridge's door is not set up" };
      const requestedAt = iso(now() - 1000);
      if (verb === "discord-links") {
        const l = await links();
        answer = { ok: !!l, at: iso(now()), message: l ? "links read" : "The bridge's door did not give its links." };
      } else {
        const g = /^discord-guild-(\d{17,20})$/.exec(verb)?.[1];
        if (!g) return { ok: false, error: "not a Discord request" };
        const a = await askDoor(c, "/v1/call", { method: "POST", body: { action: "activate", args: [g] } }, READ_MS, f);
        const done = a?.status === 200 && (a.json as { ok?: unknown } | null)?.ok === true;
        answer = { ok: done, at: iso(now()), message: done ? "the server may be linked" : a?.status === 401 ? NOT_LET_IN : "The bridge's door could not mark the server." };
      }
      return { ok: true, requestedAt };
    },
    hostAnswer: async () => answer,
    bridgeState: async () => {
      const c = o.config();
      if (c === "bad") return { state: "off", words: "Its door is set up wrongly: check the address and the key in Site › Discord › Bridge." };
      if (!c) return { state: "off", words: "not set up" };
      return stateOf(await askDoor(c, "/v1/state", { method: "GET" }, READ_MS, f));
    },
  };
}

const NO_BRIDGE: BridgeAccounts = { bot: null, userPatterns: [] };
const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The bridge's accounts as the SITE's own setting names them: Out Of Your Element's username template
 *  (discordBridge.usernameTemplate, `<prefix>{{.Username}}`) gives its namespace prefix, its bot is
 *  `<prefix>bot` (its registration's sender_localpart) and its users are `@<prefix>.*:<server>`.
 *  Null for any other template: no bridge account can then come from a door.
 *  @test-only exported for the pinning test; doorBridgeAccounts is its caller */
export function pinnedBridgeAccounts(usernameTemplate: string | null, serverName: string): BridgeAccounts | null {
  const prefix = /^([a-z0-9._=-]{1,32})\{\{\.Username\}\}$/.exec(usernameTemplate ?? "")?.[1];
  if (!prefix || !serverName) return null;
  return { bot: `@${prefix}bot:${serverName}`, userPatterns: [`@${reEscape(prefix)}.*:${reEscape(serverName)}`] };
}

/**
 * The bridge's bot and user namespace for the reconciler's feed (who keeps power and is never
 * removed). A door's answer is only a confirmation: the accounts are the ones the site's own
 * setting pins (pinnedBridgeAccounts), and they are given only when the door names exactly that
 * bot and exactly that pattern. Anything else — another account, a catch-all, an extra or a wider
 * pattern, no answer — gives no bridge account at all, so a wrong or lying door widens nothing.
 */
export async function doorBridgeAccounts(c: DoorConfig | null | "bad", serverName: string, usernameTemplate: string | null, f: Fetch = fetch): Promise<BridgeAccounts> {
  const pinned = pinnedBridgeAccounts(usernameTemplate, serverName);
  if (!pinned || !c || c === "bad") return NO_BRIDGE;
  const a = await askDoor(c, "/v1/state", { method: "GET" }, READ_MS, f);
  const j = a?.status === 200 ? (a.json as { bot?: unknown; userPatterns?: unknown } | null) : null;
  const same = !!j && j.bot === pinned.bot && Array.isArray(j.userPatterns)
    && j.userPatterns.length === 1 && j.userPatterns[0] === pinned.userPatterns[0];
  return same ? pinned : NO_BRIDGE;
}

const SIM_ID = /^\d{17,20}$/;
const SIM_MXID = /^@[^\s:]{1,255}:[^\s]{1,255}$/;

/** The bridge's Matrix account for each of these Discord users (its door's /v1/sims), or null when it
 *  cannot be asked or answers out of shape. Only ids that were asked come back; at most 100 asked. */
export async function doorSims(c: DoorConfig | null | "bad", ids: string[], f: Fetch = fetch): Promise<{ userId: string; mxid: string }[] | null> {
  const asked = [...new Set(ids)].filter((id) => SIM_ID.test(id)).slice(0, 100);
  if (!c || c === "bad" || !asked.length) return null;
  const a = await askDoor(c, `/v1/sims?ids=${asked.join(",")}`, { method: "GET" }, READ_MS, f);
  const j = a?.status === 200 ? (a.json as { v?: unknown; sims?: unknown } | null) : null;
  if (!j || j.v !== 1 || !Array.isArray(j.sims)) return null;
  return (j.sims as { userId?: unknown; mxid?: unknown }[])
    .filter((s): s is { userId: string; mxid: string } => typeof s?.userId === "string" && asked.includes(s.userId)
      && typeof s.mxid === "string" && SIM_MXID.test(s.mxid))
    .map((s) => ({ userId: s.userId, mxid: s.mxid }));
}

/** What the bridge has linked as its door says it (the reconciler's feed); null when it cannot. */
export async function doorBridgeLinks(c: DoorConfig | null | "bad", f: Fetch = fetch): Promise<BridgeLinks | null> {
  const a = c && c !== "bad" ? await askDoor(c, "/v1/links", { method: "GET" }, READ_MS, f) : null;
  return a?.status === 200 ? bridgeLinksFrom(a.json) : null;
}
