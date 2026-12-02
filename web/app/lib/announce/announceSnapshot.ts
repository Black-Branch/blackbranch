// The one reader of the announcements' credentials (the kept own-account session and the separate
// account's token): everything an action is decided on, read ONCE into a sealed snapshot
// (announceAuth.ts), whose tokens only `authorize` can read. Everything else gets the enrolled
// person WITHOUT the token (`keptIdentity`). SERVER ONLY. announceAuthWiring.test.ts holds every
// other file to never reading these two settings.

import pool from "@/lib/db";
import { instanceString } from "../instanceConfigServer.ts";
import { meRefusal, parseMeSession } from "./announceMe.ts";
import { announceMode } from "./announceMode.ts";
import { makeSnapshot, type Identity, type Snapshot } from "./announceAuth.ts";
import { readHeld, type HeldQuery } from "./announceHeld.ts";

function kept() {
  return announceMode() === "me" ? parseMeSession(instanceString("announce.meSession")) : null;
}

/** The enrolled person of Post as: Me (no token), or null. */
export function keptIdentity(): Identity | null {
  const k = kept();
  return k ? { userId: k.userId, sessionId: k.sessionId, deviceId: k.deviceId, since: k.since } : null;
}

const heldQuery: HeldQuery = (sql, params) => pool.query(sql, params);

const one = <T>(sql: string, id: string, f: (r: Record<string, unknown>) => T) =>
  pool.query(sql, [id]).then((r) => (r.rows[0] ? f(r.rows[0] as Record<string, unknown>) : null));

/** Everything an action is decided on, read once. */
export async function snapshot(): Promise<Snapshot> {
  const mode = announceMode();
  const k = mode === "me" ? parseMeSession(instanceString("announce.meSession")) : null;
  const account = instanceString("announce.matrixToken");
  // The settings with their authors, one row each; the titles the site sent only while posting as
  // someone (their words are the question then).
  const [held, meName, meAdmin] = await Promise.all([
    readHeld(heldQuery, process.env, { titles: !!k }),
    k ? one(`SELECT display_name FROM site.users WHERE matrix_id = $1`, k.userId, (r) => (typeof r.display_name === "string" && r.display_name ? r.display_name : null)).catch(() => null) : null,
    k ? one(`SELECT is_admin FROM site.users WHERE matrix_id = $1`, k.userId, (r) => r.is_admin === true).then((v) => v ?? false).catch(() => null) : null,
  ]);
  return makeSnapshot({
    mode,
    me: k ? { userId: k.userId, sessionId: k.sessionId, deviceId: k.deviceId, since: k.since } : null,
    meName: meName ?? null, meAdmin: meAdmin ?? null,
    accountId: instanceString("announce.accountId"), accountTokenSet: !!account,
    ...held,
  }, { me: k?.token ?? null, account });
}

/** Settings › Devices: the device id of this account's own announcements session, if any. */
export function siteOwnDevices(matrixId: string): string[] {
  const id = keptIdentity();
  return id && id.userId === matrixId ? [id.deviceId] : [];
}

/** Why `caller` may not do `act` now (another admin's own account is in use), or null. For the
 *  settings route and the cards' lines; the posting itself is `authorize`'s. */
export async function meRefusalFor(caller: string, act: "post" | "change"): Promise<string | null> {
  const id = keptIdentity();
  if (!id || id.userId === caller) return null;
  const name = await one(`SELECT display_name FROM site.users WHERE matrix_id = $1`, id.userId, (r) => (typeof r.display_name === "string" ? r.display_name : null)).catch(() => null);
  return meRefusal({ mode: "me", keptUserId: id.userId, name, caller, act });
}
