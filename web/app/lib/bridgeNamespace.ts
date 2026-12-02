// POSITIVE word that the Discord bridge's account names are reserved for the bridge on this server:
// the bridge's registration declares its user namespace EXCLUSIVE — and WHICH names those are.
// SERVER ONLY. What this knows is what the registration SAYS (the door reads the file; the bundle
// records what it rendered), not that the homeserver loaded it, nor that no such account existed
// before; the homeserver's own availability check (register/available) is switched off under MAS.
//
// What rests on it: the signed-out forum media rule (forumReader.ts THE RULE — a bridge account is
// the one uploader the site can know), and task 70's ban-cover and Discord looks (they trust the same
// shape; not changed here). Where the fact comes from:
//   - a bridge behind a door (another machine): the door's /v1/state says `usersExclusive` and the
//     user patterns, read from the bridge's own registration (install/ooye/door.js); a door from
//     before that field: unknown;
//   - the bundle (the bridge beside the site): the host's discord-bridge.json says it, written from the
//     registration the bundle renders itself (install/matrix/render.sh writes it exclusive).
// Either answer counts only when it names exactly the bridge this install's template pins (its bot and
// its one user pattern). Anything else — no bridge, a refusal, no answer, another pattern, a door that
// does not say — is NOT reserved, and callers fail closed. The TRUST decision itself is made from the
// pattern reported exclusive (bridgeTrust()), so what is checked and what is trusted are one value.
// Remembered 5 minutes when reserved, 1 minute otherwise.
import { askDoor, pinnedBridgeAccounts, type DoorConfig } from "./community/discordDoor.ts";
import { doorConfigNow } from "./community/desiredServer.ts";
import { hostFile } from "./hostRequests.ts";
import { instanceString } from "./instanceConfigServer.ts";
import { matrixServerName } from "./matrixConfig.ts";

export type BridgeNames = "reserved" | "open" | "unknown" | "none";
type Pinned = { bot: string | null; userPatterns: string[] };
/** What the site knows: the state, and when reserved, the user patterns the registration keeps exclusive. */
type Known = { state: BridgeNames; patterns: string[] };

const DOOR_MS = 5_000;
const KEEP_RESERVED_MS = 5 * 60_000;
const KEEP_OTHER_MS = 60_000;

function judged(j: unknown, pinned: Pinned | null): Known {
  if (!pinned) return { state: "none", patterns: [] };
  if (!j || typeof j !== "object" || Array.isArray(j)) return { state: "unknown", patterns: [] };
  const o = j as { bot?: unknown; userPatterns?: unknown; usersExclusive?: unknown };
  const same = o.bot === pinned.bot && Array.isArray(o.userPatterns) && o.userPatterns.length === 1 && o.userPatterns[0] === pinned.userPatterns[0];
  if (!same) return { state: "unknown", patterns: [] };
  if (o.usersExclusive === true) return { state: "reserved", patterns: [(o.userPatterns as string[])[0]!] };
  return { state: o.usersExclusive === false ? "open" : "unknown", patterns: [] };
}

/** The door's answer: reserved only when it names the pinned bridge AND says its users are exclusive.
 *  @test-only exported so the door's shapes are run; bridgeNames() calls it in-file. */
export function namesFromDoorState(j: unknown, pinned: Pinned | null): BridgeNames {
  return judged(j, pinned).state;
}

/** The bundle host's record of the bridge it rendered — held to the same pinned bridge as the door's.
 *  @test-only exported so the record's shapes are run; bridgeNames() calls it in-file. */
export function namesFromHostFile(j: unknown, pinned: Pinned | null): BridgeNames {
  if (j === null || j === undefined) return "none";
  if (typeof j !== "object" || (j as { v?: unknown }).v !== 1) return "unknown";
  return judged(j, pinned).state;
}

let kept: { at: number; v: Known } | null = null;

async function known(now = Date.now()): Promise<Known> {
  if (kept && now - kept.at < (kept.v.state === "reserved" ? KEEP_RESERVED_MS : KEEP_OTHER_MS)) return kept.v;
  let v: Known;
  try {
    const pinned = pinnedBridgeAccounts(instanceString("discordBridge.usernameTemplate"), matrixServerName());
    const door: DoorConfig | null | "bad" = doorConfigNow();
    if (!pinned) v = { state: "none", patterns: [] };
    else if (door === "bad") v = { state: "unknown", patterns: [] };
    else if (door) {
      const a = await askDoor(door, "/v1/state", { method: "GET" }, DOOR_MS);
      v = judged(a?.status === 200 ? a.json : null, pinned);
    } else {
      const f = await hostFile("discord-bridge.json").catch(() => null);
      v = f === null || f === undefined ? { state: "none", patterns: [] }
        : typeof f !== "object" || (f as { v?: unknown }).v !== 1 ? { state: "unknown", patterns: [] } : judged(f, pinned);
    }
  } catch {
    v = { state: "unknown", patterns: [] };
  }
  kept = { at: now, v };
  return v;
}

/** What the site knows of the bridge's names now (the Doctor's row). */
export async function bridgeNames(): Promise<BridgeNames> {
  return (await known()).state;
}

/** The matcher for "this account IS the bridge's", built FROM the pattern the registration reports
 *  exclusive, and only on our own server — or null (not reserved, or cannot tell): fail closed.
 *  @test-only the pattern-to-matcher step is exported so its anchoring is run; bridgeTrust() uses it. */
export function matcherFrom(patterns: string[], serverName: string): ((userId: string) => boolean) | null {
  const res: RegExp[] = [];
  for (const p of patterns) {
    try { res.push(new RegExp(`^(?:${p})$`)); } catch { return null; }
  }
  if (res.length === 0) return null;
  return (userId) => typeof userId === "string" && userId.slice(userId.indexOf(":") + 1) === serverName && res.some((re) => re.test(userId));
}

export async function bridgeTrust(): Promise<((userId: string) => boolean) | null> {
  const k = await known();
  return k.state === "reserved" ? matcherFrom(k.patterns, matrixServerName()) : null;
}
