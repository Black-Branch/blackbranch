// The person's Home layout travels in a cookie as well as in settings, so the SERVER draws Home
// in that layout on the first paint: no default arrangement first and then a jump. The value is
// the home_grid setting itself (settingsRegistry homeGrid); this browser writes the cookie
// whenever the setting is applied or changed, and (main)/page.tsx reads it. Never secret, never
// trusted: the page parses it like any stored layout (features/home/widgetLayout.ts).
//
// Task 102 (after the review): the grid's form ("2:") has its OWN key, local-storage name and
// cookie. The old ones (home_layout, "1:") belong to pages from before the grid: such a page reads
// "2:" as nothing and its next fold writes "1:" from the default, so sharing a key let an old page
// wipe a person's arrangement. This code only READS the old ones, as a fallback while nothing has
// been saved under the new key; it never writes them — it only expires the old cookie once there is
// nothing left for it to mirror (third review F1).

// After the lead's look (task 102): the cookie also carries what the own card really draws — its
// bio line, its read line, the page text size and whether the phone's 16 px field text applies
// (p, or c for a computer's) — written by the client from what it draws, so
// the server counts the card's rows from the same facts (features/home/cardRows.ts MeFacts). They
// ride in front of the layout ("mbrc@1~k3x9|2:…": m, b if a bio, r if a read line, p or c, @ the page
// size, ~ a short hash of the account they describe, |),
// so the layout's 256-character cut never touches them. No facts = a device's first load: the
// server assumes both lines and every page size, so nothing is ever cut. They belong to the person:
// the server takes them only for the account they name (another account on this browser, or none,
// reads them as unknown), and sign-out clears them (signOutEverything). Anything malformed is unknown.

export const HOME_LAYOUT_LS = "home_grid";
/** @test-only the tests read the cookie by this name; the product writes and reads it here only. */
export const HOME_LAYOUT_COOKIE = "home_grid";
/** Before the grid: read as a fallback, never written. */
export const HOME_LAYOUT_OLD_LS = "home_layout";
const HOME_LAYOUT_OLD_COOKIE = "home_layout";
/** The cookie's value for "nothing of mine" (follow the site's): an empty layout that reads as
 *  none, so the server does not fall back to the old cookie. */
const HOME_LAYOUT_NONE = "2:";
const YEAR_S = 365 * 24 * 60 * 60;

function setCookie(v: string | null, name = HOME_LAYOUT_COOKIE): void {
  if (typeof document === "undefined") return;
  const secure = typeof location !== "undefined" && location.protocol === "https:" ? "; secure" : "";
  document.cookie = v
    // The layout is cut to 256 on its own (writeParts); the facts in front add at most a dozen.
    ? `${name}=${encodeURIComponent(v.slice(0, 300))}; path=/; max-age=${YEAR_S}; samesite=lax${secure}`
    : `${name}=; path=/; max-age=0; samesite=lax${secure}`;
}

/** The own card's facts as the cookie carries them (see the top of this file). */
export type HomeCardFacts = { bio: boolean; read: boolean; scale: number | null; phoneField?: boolean | null };
const FACTS = /^m(b?)(r?)([pc]?)(?:@(\d{1,3}(?:\.\d{1,2})?))?(?:~([0-9a-z]{1,8}))?\|/;
/** The account the facts describe, as the cookie names it: a short hash of its id (FNV-1a), never the id.
 *  @test-only exported so homeLayoutCookie.test.ts builds owned values; the product uses it here only. */
export function homeFactsOwner(id: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}
function factsText(f: HomeCardFacts, owner: string): string {
  const field = f.phoneField === true ? "p" : f.phoneField === false ? "c" : "";
  return `m${f.bio ? "b" : ""}${f.read ? "r" : ""}${field}${f.scale !== null ? `@${Math.round(f.scale * 100) / 100}` : ""}~${homeFactsOwner(owner)}|`;
}
/** The cookie's value as this browser holds it now (decoded), or null. */
function current(): string | null {
  if (typeof document === "undefined") return null;
  const hit = document.cookie.split("; ").find((c) => c.startsWith(`${HOME_LAYOUT_COOKIE}=`));
  return readHomeLayoutCookie(hit?.slice(HOME_LAYOUT_COOKIE.length + 1));
}
/** A cookie value's two parts: its facts prefix ("" when none) and its layout (null when none). */
function split(v: string | null): { facts: string; layout: string | null } {
  if (!v) return { facts: "", layout: null };
  const m = FACTS.exec(v);
  if (!m) return { facts: "", layout: v };
  return { facts: m[0], layout: v.slice(m[0].length) || null };
}
/** Write the cookie: the facts this browser already sent, then the layout (null = none). */
function writeParts(facts: string, layout: string | null): void {
  setCookie(facts || layout ? `${facts}${(layout ?? "").slice(0, 256)}` : null);
}

/** Set the cookie the server reads from a write of the person's layout ("" = Reset, the site's:
 *  written as an empty "2:", so the server does not fall back to the old cookie). */
export function writeHomeLayoutCookie(value: string): void {
  writeParts(split(current()).facts, value || HOME_LAYOUT_NONE);
}

/** Set the own card's facts in the cookie, keeping its layout (the client, from what it draws),
 *  named for the account they describe. */
export function writeHomeCardFacts(f: HomeCardFacts, owner: string): void {
  writeParts(factsText(f, owner), split(current()).layout);
}

/** Drop the own card's facts, keeping the layout (sign-out: the facts are the person's). */
export function clearHomeCardFacts(): void {
  const { facts, layout } = split(current());
  if (facts) writeParts("", layout);
}

/** The cookie as the page's settings hydrator leaves it on every load (second review, finding 1):
 *  it carries exactly what the client will draw. Saved under the new key → that (a Reset's "" →
 *  "2:"); nothing saved there but an old-format layout (this device's, or one the account brought
 *  to a second device) → the old layout itself, which the server converts the same way the client
 *  does; nothing at all → no cookie, new or old (cleared, as before the grid: never a "2:" for
 *  every visitor; and no old cookie left to paint a layout the client no longer has). */
export function mirrorHomeLayoutCookie(mine: string | null, old: string | null): void {
  if (mine !== null) return writeHomeLayoutCookie(mine);
  writeParts(split(current()).facts, old || null);
  // Nothing at all in this browser's storage: an old cookie left behind (local storage dropped on
  // its own) would have the server paint an arrangement the client no longer draws, every load.
  if (!old) setCookie(null, HOME_LAYOUT_OLD_COOKIE);
}

/** The cookie's value as the page received it; null when absent or unreadable.
 *  @test-only the tests decode the cookie as the server does; the product reads through homeLayoutFromCookies. */
export function readHomeLayoutCookie(raw: string | undefined): string | null {
  if (!raw) return null;
  try { return decodeURIComponent(raw).slice(0, 300) || null; } catch { return null; }
}

/** The person's layout the server draws: the new cookie, else (nothing saved under it yet) the old
 *  one, which the page converts for display. */
export function homeLayoutFromCookies(get: (name: string) => string | undefined): string | null {
  return split(readHomeLayoutCookie(get(HOME_LAYOUT_COOKIE))).layout?.slice(0, 256) ?? readHomeLayoutCookie(get(HOME_LAYOUT_OLD_COOKIE))?.slice(0, 256) ?? null;
}

/** The own card's facts the client last wrote for `owner` (the signed-in account's id); null =
 *  unknown (never written here, written for another account, signed out, or malformed — a page size
 *  outside Text › Pages' range included): every one is then assumed. */
export function homeCardFactsFromCookies(get: (name: string) => string | undefined, owner: string | null): HomeCardFacts | null {
  if (!owner) return null;
  const m = FACTS.exec(readHomeLayoutCookie(get(HOME_LAYOUT_COOKIE)) ?? "");
  if (!m || m[5] !== homeFactsOwner(owner)) return null;
  const s = m[4] !== undefined ? Number(m[4]) : null;
  if (s !== null && !(s >= 0.8 && s <= 2)) return null;
  return { bio: m[1] === "b", read: m[2] === "r", scale: s, phoneField: m[3] === "p" ? true : m[3] === "c" ? false : null };
}
