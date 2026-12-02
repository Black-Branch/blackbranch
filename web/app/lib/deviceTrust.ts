// Settings › Devices: the ONE device this site made itself for the account — its announcements
// session, "Announcements (…)" (announce/announceMe.ts) — never sets up encryption, so it cannot be
// verified. Showing it as "unverified" with a Verify button that can never finish, and turning the
// light yellow, would be a false alarm about the site's own session.
//
// Only that device is spared, and only on the server's word: its id comes from the site's kept
// session for THIS account (/api/matrix/devices `siteDevices`), never from the device list or its
// name — anyone who signs in can choose a device id or name, the "BBANNOUNCE…" prefix included. It
// must also have no keys: a kept device that ever uploads keys is judged like any other. Every
// other device with no keys (a session made with a stolen password or token looks exactly so)
// still reads "unverified" and still turns the light yellow.

import type { Device } from "./matrixCrypto.ts";

export type DeviceTrust = { verified: boolean | null; siteOwn: boolean };

/**
 * `known`: the device ids the crypto layer has keys for (the account's own key list, freshly
 * downloaded), or null when it could not be read. It is trusted only when it holds THIS device —
 * an empty or failed read never spares anything. `siteDevices`: the server's ids of the site's own
 * keyless sessions of this account.
 */
export async function deviceTrust(
  ids: readonly string[], known: ReadonlySet<string> | null, current: string | null,
  verifiedOf: (id: string) => Promise<boolean>, siteDevices: ReadonlySet<string>,
): Promise<Record<string, DeviceTrust>> {
  const list = known && current && known.has(current) ? known : null;
  const out: Record<string, DeviceTrust> = {};
  await Promise.all(ids.map(async (id) => {
    out[id] = list && siteDevices.has(id) && !list.has(id)
      ? { verified: null, siteOwn: true }
      : { verified: await verifiedOf(id).catch(() => false), siteOwn: false };
  }));
  return out;
}

const STALE_MS = 30 * 24 * 60 * 60 * 1000;

/** Does this device make the light yellow: an unverified or long-unused device, unless it is the
 *  site's own announcements session. */
export function needsAttention(d: Device, current: string | null, now: number): boolean {
  if (d.device_id === current || d.siteOwn === true) return false;
  if (d.verified === false) return true;
  return d.last_seen_ts != null && now - d.last_seen_ts > STALE_MS;
}
