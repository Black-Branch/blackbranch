// What a person chose to see on two Home cards (task 102): Active threads' order and forum, News'
// source. They live in the saved layout (features/home/widgetLayout.ts, choices o and f) and ride
// the Home request as three short query values, so the server sorts and filters (the list is right
// at first paint, and the shared 60 s body never holds every order — homeCache.ts). Pure; shared by
// the browser and the server.

/** Active threads' order: latest activity (the default), newest, most replies. */
export type ThreadSort = "a" | "n" | "r";
export type HomeChoices = { sort: ThreadSort; forum: string; source: string };
export const DEFAULT_CHOICES: HomeChoices = { sort: "a", forum: "all", source: "all" };

/** A short, stable id for a forum or a feed in the saved form and the request: the first 6
 *  characters of the base-36 FNV-1a (32-bit) hash of the full id. */
export function shortId(id: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, "0").slice(0, 6);
}

const SHORT = /^[a-z0-9]{6}$/;
const pick = (v: string | null, ok: (s: string) => boolean, def: string) => (v !== null && ok(v) ? v : def);

/** The choices from a request's query (to, tf, nf); anything else is the default, value by value. */
export function choicesFromQuery(q: URLSearchParams): HomeChoices {
  return {
    sort: pick(q.get("to"), (s) => s === "a" || s === "n" || s === "r", "a") as ThreadSort,
    forum: pick(q.get("tf"), (s) => SHORT.test(s), "all"),
    source: pick(q.get("nf"), (s) => SHORT.test(s), "all"),
  };
}

/** The query that asks for these choices ("" for the defaults): the request's and the body's key. */
export function choicesQuery(c: HomeChoices): string {
  const q = new URLSearchParams();
  if (c.sort !== "a") q.set("to", c.sort);
  if (c.forum !== "all") q.set("tf", c.forum);
  if (c.source !== "all") q.set("nf", c.source);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** The choices this install can answer: a forum or a feed it does not have is the default.
 *  @test-only exported for widgetLayout.test.ts, which pins the narrowing on its own; the product reaches it through choicesAnswer. */
export function choicesKnown(c: HomeChoices, forums: readonly { id: string }[], feeds: readonly { id: string }[]): HomeChoices {
  return {
    sort: c.sort,
    forum: forums.some((f) => f.id === c.forum) ? c.forum : "all",
    source: feeds.some((f) => f.id === c.source) ? c.source : "all",
  };
}

/** What a body answers for a person's choices (task 102, third review F4). The install's forums and
 *  feeds known: the person's choices, each value it does not have read as the default. Unknown (their
 *  read failed): the person's saved choices as they are, `known` false — never read as All, so a
 *  list of every forum is never served under a chosen forum; only a list already answered for them
 *  may be (homeCache.ts). */
export function choicesAnswer(asked: HomeChoices, lists: { forums: readonly { id: string }[]; feeds: readonly { id: string }[] } | undefined): { c: HomeChoices; chosen: string; known: boolean } {
  const c = lists ? choicesKnown(asked, lists.forums, lists.feeds) : asked;
  return { c, chosen: choicesQuery(c), known: !!lists };
}
