// Who a moderation by a typed name reached (task 111): the person as they show themselves, where
// they are from, and enough to tell them from a namesake: their id's end and when their last line
// was. Built on the server (modTargetName.ts) and said in every result and every choice, so a
// moderator who typed "Bob" reads WHICH Bob was banned. Moderators only: the routes that carry it
// have passed requireMod.
//
// Relative imports only: node --test loads this with no "@/" alias.
import { platformLabel } from "./platforms.ts";

export type Who = {
  /** The name as that person shows it: a site display name, or the name they chat under. */
  name: string;
  /** "site" for a site account, else the platform a platform-only chatter is from. */
  from: string;
  /** For a site account found by a linked platform's name: that platform. */
  via: string | null;
  /** A site account's own id (`@name`), or the end of a chatter's id. */
  tag: string;
  /** Their last chat line (ISO), or null when they have none. */
  lastSeen: string | null;
  /** Linked platform identities this person shares with another site account (their platforms): an
   *  action on this one also lands there ("+ shared Kick account"). */
  shared?: readonly string[];
};

/** "+ shared Kick account" · "+ shared Twitch and Kick accounts"; "" when nothing is shared. */
export function sharedText(platforms: readonly string[] | undefined): string {
  if (!platforms?.length) return "";
  const names = platforms.map(platformLabel);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return ` + shared ${list} account${names.length === 1 ? "" : "s"}`;
}

/** The short tag of an id: a site account's `@local`, a chatter's `id …a1b2c3`. */
export function idTag(id: string): string {
  if (id.startsWith("@")) return id.split(":")[0]!.slice(0, 33);
  return `id …${id.slice(-6)}`;
}

/** "3 min ago", "5 h ago", "12 days ago". */
function agoText(iso: string, now: number = Date.now()): string {
  const min = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}

/** One line that tells this person from any namesake:
 *  "Bob · YouTube · id …a1b2c3 · last line 4 min ago". */
export function whoText(w: Who, now: number = Date.now()): string {
  const from = w.from === "site" ? (w.via ? `site account, ${platformLabel(w.via)} name` : "site account") : platformLabel(w.from);
  const seen = w.lastSeen ? `last line ${agoText(w.lastSeen, now)}` : "no chat lines";
  return `${w.name.slice(0, 64)} · ${from} · ${w.tag} · ${seen}${sharedText(w.shared)}`;
}

/** Several site accounts acted on together, each told apart by its name and its id:
 *  "Both site accounts: Bob · @bob, Bob · @bob2" · "All 3 site accounts: …". */
export function accountsText(accounts: readonly { name: string; tag: string }[], shared?: readonly string[]): string {
  const head = accounts.length === 2 ? "Both site accounts" : `All ${accounts.length} site accounts`;
  return `${head}: ${accounts.map((a) => `${a.name.slice(0, 64)} · ${a.tag}`).join(", ")}${sharedText(shared)}`;
}

/** Names for a list of site accounts that tell each row apart: a name another row shares carries its
 *  account's tag ("Marten · @marta"); a name nobody shares stands alone. */
export function distinctNames(rows: readonly { id: string; name: string }[]): Map<string, string> {
  const count = new Map<string, number>();
  for (const r of rows) count.set(r.name, (count.get(r.name) ?? 0) + 1);
  return new Map(rows.map((r) => [r.id, (count.get(r.name) ?? 0) > 1 ? `${r.name} · ${idTag(r.id)}` : r.name]));
}
