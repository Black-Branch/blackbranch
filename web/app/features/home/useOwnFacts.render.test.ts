// What Home's own card draws, as the page knows it (task 102, after the fourth review): the page
// size and the phone flag the page has MEASURED outrank the cookie's seed as soon as they are known;
// the phone flag follows its media query while the page is open; the facts are written for the
// account they describe, and sign-out clears them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dom, mountHook, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

const doc = dom.window.document;
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
const listeners = new Set<() => void>();
let coarse = false;
const mq = { get matches() { return coarse; }, media: "", addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f), addListener() {}, removeListener() {} };
let asked = "";
(dom.window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => { asked = q; return mq; };
(globalThis as unknown as { matchMedia: unknown }).matchMedia = (dom.window as unknown as { matchMedia: unknown }).matchMedia;
const { useOwnFacts, PHONE_FIELD_QUERY } = await import("./useOwnFacts.ts");
const { homeCardFactsFromCookies, clearHomeCardFacts } = await import("../../lib/homeLayoutCookie.ts");
const cookies = () => Object.fromEntries(doc.cookie.split("; ").filter(Boolean).map((c) => { const i = c.indexOf("="); return [c.slice(0, i), c.slice(i + 1)]; }));
const tick = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); };
const ME = "@someone:example.test";

test("the measured page size and phone flag outrank the seed at once, before the card's data", async () => {
  doc.documentElement.style.setProperty("--page-scale", "1.5");
  coarse = true;
  const h = await mountHook(() => useOwnFacts({ bio: false, read: false, scale: 1, phoneField: false }, ME));
  await act(async () => { await tick(); });
  assert.equal(h.current.facts.scale, 1.5, "the page size measured, not the cookie's 1");
  assert.equal(h.current.facts.phoneField, true, "the phone flag measured");
  assert.equal(h.current.facts.bio, false, "the lines stay the seed's until the card reports");
  await h.unmount();
  doc.documentElement.style.removeProperty("--page-scale");
  coarse = false;
});

test("the phone flag follows its media query while the page is open (a rotation, a resize across the breakpoint)", async () => {
  const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
  assert.ok(css.includes(`@media ${PHONE_FIELD_QUERY} {\n  :root { --field-text-min: 16px; }`), "the same query as the field floor in globals.css");
  coarse = false;
  const h = await mountHook(() => useOwnFacts(null, ME));
  await act(async () => { await tick(); });
  assert.equal(asked, PHONE_FIELD_QUERY);
  assert.equal(h.current.facts.phoneField, false);
  coarse = true;
  await act(async () => { listeners.forEach((f) => f()); await tick(); });
  assert.equal(h.current.facts.phoneField, true, "the query changed: the flag follows");
  await h.unmount();
  assert.equal(listeners.size, 0, "the listener goes with the page");
  coarse = false;
});

test("the facts are written for the account they describe; signed out, none; sign-out clears them and keeps the layout", async () => {
  for (const k of Object.keys(cookies())) doc.cookie = `${k}=; path=/; max-age=0`;
  doc.cookie = `home_grid=${encodeURIComponent("2:me,news")}; path=/`;
  const h = await mountHook(() => useOwnFacts(null, ME));
  await act(async () => { h.current.report({ bio: true, read: false }); await tick(); });
  await h.unmount();
  const get = (n: string) => cookies()[n];
  assert.deepEqual(homeCardFactsFromCookies(get, ME), { bio: true, read: false, scale: 1, phoneField: false });
  assert.equal(homeCardFactsFromCookies(get, "@other:example.test"), null, "another account: unknown");
  clearHomeCardFacts();
  assert.equal(homeCardFactsFromCookies(get, ME), null, "cleared");
  assert.equal(decodeURIComponent(cookies().home_grid!), "2:me,news", "the layout part untouched");
  const out = await mountHook(() => useOwnFacts(null, null));
  await act(async () => { out.current.report({ bio: true, read: true }); await tick(); });
  await out.unmount();
  assert.equal(decodeURIComponent(cookies().home_grid!), "2:me,news", "signed out: nothing written");
  const signOut = readFileSync(join(process.cwd(), "app/lib/signOutEverything.ts"), "utf8");
  assert.match(signOut, /clearHomeCardFacts\(\);/, "sign-out clears them");
});
