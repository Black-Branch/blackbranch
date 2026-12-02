// Where the Admin Panel opens. A place someone NAMED — a link (/admin?at=…, /admin/<section>?sub=…),
// a Doctor "Open it", another panel's search, the Stream tab's jump — always wins. With nothing
// named it reopens where this person left it on this device: the PLACE only, never a card mark
// or a half-typed value. Pure apart from the tag (the panel passes the device's record in), so the
// precedence is tested without a browser.
//
// The record never holds the person's id: `who` is a SHA-256 tag of it, enough to tell "this is the
// person who left it" and nothing a later visitor of the device can read back. Sign-out forgets
// the record (lib/adminLeftAt.ts, through the one sign-out list).

export { ADMIN_LEFT_AT_KEY as LEFT_AT_KEY } from "../../lib/adminLeftAt.ts";

/** The device's record: a tag of who left it, and where (a place address). */
export type LeftAt = { who: string; at: string };

/** Read a stored record, refusing anything that is not one. */
export function readLeftAt(v: unknown): LeftAt | null {
  if (!v || typeof v !== "object") return null;
  const { who, at } = v as Record<string, unknown>;
  return typeof who === "string" && /^[0-9a-f]{32}$/.test(who) && typeof at === "string" && at ? { who, at } : null;
}

/** The tag the record keeps for a person: the first 128 bits of SHA-256 over a fixed prefix and the
 *  id, in hex. The browser's own digest — no dependency. */
export async function whoTag(id: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`bb-admin-left-at:${id}`)));
  return [...bytes.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The address to reopen on when nothing was named: this person's own record, or none (the panel's
 *  home). Another person's record on a shared device is never used. */
export function reopenAddress(left: LeftAt | null, who: string | null, isPlace: (at: string) => boolean): string | null {
  if (!left || !who || left.who !== who) return null;
  return isPlace(left.at) ? left.at : null;
}
