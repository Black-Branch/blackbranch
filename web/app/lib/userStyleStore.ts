// Name colours and looks (style + pronouns) by Matrix id, fetched for the ids on screen.
//
// The two routes behind it (/api/users/colors, /api/users/looks) answer only for the ids they are
// asked about, so whatever draws a name says so with wantUserStyles(ids) — useWantUserStyles in a
// component — and every hook that reads the maps re-renders when the answer lands. Ids wanted in
// the same tick are sent together, at most STYLE_CHUNK per request; an id is asked once per page
// load (a failed request lets it be asked again).
import { getJson } from "./http.ts";
import type { EquippedStyle } from "./usernameStyles.ts";

/** `a`/`n`/`v`: on a Discord bridge puppet, the site person it is, their site name and their site
 *  picture; `d`: on a person, their puppet — all only while the person shows their links
 *  (/api/users/looks, ADR 0158). */
export type UserLook = { s?: EquippedStyle | null; p?: string | null; a?: string; n?: string; v?: string; d?: string };

/** The ONE decision for a sender's picture (task 70 round 5): a line that wears a person's name wears
 *  their picture — the person's own picture in this room if they are in it (the freshest copy, what
 *  their site lines here show), else their site picture from the looks answer, else none (the row then
 *  draws their letter, as their site lines do with no picture). A line that does not wear a person
 *  keeps its own (`own`: the bridged account's Discord picture). */
export function lookAvatar(looks: UserLooks, senderId: string, own: string | null, personInRoom: (id: string) => string | null): string | null {
  const look = looks[senderId];
  const a = look?.a;
  if (typeof a !== "string" || !a.startsWith("@")) return own;
  return personInRoom(a) ?? (typeof look?.v === "string" && look.v.startsWith("mxc://") ? look.v : null);
}

/** The id whose badges, nickname and name a sender's line wears: the person a shown puppet is, else
 *  the sender. */
export function personIdOf(looks: UserLooks, senderId: string): string {
  const a = looks[senderId]?.a;
  return typeof a === "string" && a.startsWith("@") ? a : senderId;
}
export type UserLooks = Record<string, UserLook>;
export type UserColors = Record<string, string>;

/** Below the routes' 200-id cap, and short enough for any URL limit. */
const STYLE_CHUNK = 100;

/** A store over an injected fetch and scheduler; the page uses the one below.
 *  @test-only the factory form lets the tests drive the batching with a fake fetch and clock; the
 *  app reaches it only through `userStyleStore`. */
export function createUserStyleStore(
  fetchJson: <T>(url: string) => Promise<T>,
  schedule: (fn: () => void) => void = (fn) => { setTimeout(fn, 0); },
) {
  let colors: UserColors = {};
  let looks: UserLooks = {};
  const asked = new Set<string>();
  let pending = new Set<string>();
  let scheduled = false;
  const listeners = new Set<() => void>();

  async function ask(ids: string[]): Promise<void> {
    const q = `ids=${encodeURIComponent(ids.join(","))}`;
    try {
      const [c, l] = await Promise.all([
        fetchJson<UserColors>(`/api/users/colors?${q}`),
        fetchJson<UserLooks>(`/api/users/looks?${q}`),
      ]);
      colors = { ...colors, ...c };
      looks = { ...looks, ...l };
      for (const fn of listeners) fn();
    } catch {
      for (const id of ids) asked.delete(id);
    }
  }

  function flush(): Promise<void> {
    scheduled = false;
    const ids = [...pending];
    pending = new Set();
    const runs: Promise<void>[] = [];
    for (let i = 0; i < ids.length; i += STYLE_CHUNK) runs.push(ask(ids.slice(i, i + STYLE_CHUNK)));
    return Promise.all(runs).then(() => {});
  }

  return {
    want(ids: Iterable<string>): void {
      for (const id of ids) {
        if (!id || !id.startsWith("@") || asked.has(id)) continue;
        asked.add(id);
        pending.add(id);
      }
      if (pending.size && !scheduled) { scheduled = true; schedule(() => { void flush(); }); }
    },
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    colors: (): UserColors => colors,
    looks: (): UserLooks => looks,
  };
}

/** The page's one store. */
export const userStyleStore = createUserStyleStore(getJson);
