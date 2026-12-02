// The Platforms card's per-platform change (task 85, item 4): each row whose platform takes a write
// changes THAT platform's own title (and category where it has one) in its row, through the Stream
// info route with only that platform ticked; the result, a refusal or the reason nothing could be
// written is said on that row alone. A platform with no write says so; nothing is offered on a row
// that is not set up.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/stream/streamPlatformsChange.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
// next/link's prefetch schedules through `self.requestIdleCallback`; jsdom's globals have no `self`.
(globalThis as unknown as { self: unknown }).self ??= globalThis;
const { StreamPlatforms } = await import("./StreamPlatforms.tsx");
const { createRoot } = await import("react-dom/client");

const platforms = { platforms: [
  { key: "twitch", label: "Twitch", setUp: true, embed: null, title: "A stream title", category: "Just Chatting", titleNote: "From Twitch", manageUrl: "https://dashboard.twitch.tv/", setupHref: "/admin/platforms?sub=twitch" },
  { key: "youtube", label: "YouTube", setUp: true, embed: null, title: "Old YT title", category: null, titleNote: "", manageUrl: "https://studio.youtube.com/", setupHref: "/admin/platforms?sub=youtube" },
  { key: "kick", label: "Kick", setUp: true, embed: null, title: "Kick title", category: "Politics", titleNote: "", manageUrl: null, setupHref: "/admin/platforms?sub=kick" },
  { key: "native", label: "Site player", setUp: true, embed: null, title: null, category: null, titleNote: "Plays the Streamplace stream", manageUrl: null, setupHref: "/admin/platforms?sub=streamplace" },
  { key: "streamplace", label: "Streamplace", setUp: false, embed: null, title: null, category: null, titleNote: "Not set up", manageUrl: null, setupHref: "/admin/platforms?sub=streamplace" },
] };

type Post = { form: Record<string, unknown>; send: unknown };
let posts: Post[] = [];
let answer: unknown = { plans: [], results: [] };
/** The readers' health answer's liveness (review D's YouTube row). */
let liveness: Record<string, unknown> = {};
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const u = String(url);
  let body: unknown = {};
  if (u.startsWith("/api/admin/stream/platforms")) body = platforms;
  else if (u.startsWith("/api/admin/stream/readers")) body = { reachable: true, health: { ok: true, bot: "off", readers: {}, liveness } };
  else if (u === "/api/admin/stream/info" && init?.method === "POST") {
    const fd = init.body as FormData;
    posts.push({ form: JSON.parse(String(fd.get("form"))), send: JSON.parse(String(fd.get("send"))) });
    body = answer;
  }
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
async function mount() {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(StreamPlatforms, { active: true })); });
  await settle();
  return { el, done: async () => { await act(async () => { root.unmount(); }); el.remove(); } };
}
const row = (el: Element, k: string) => el.querySelector(`[data-platform="${k}"]`)!;
const click = (b: Element) => act(async () => { (b as HTMLElement).click(); });
async function type(i: HTMLInputElement, v: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(i, v);
    i.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
}
const submit = (f: Element) => act(async () => { f.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });

test("a platform with a write changes ITS title and category in its row: only that platform is sent, the rest of the form left as it is, and the result is on that row", async () => {
  posts = [];
  answer = { plans: [], results: [{ key: "twitch", label: "Twitch", outcome: "sent", words: "Twitch has the new title." }] };
  const { el, done } = await mount();
  const tw = row(el, "twitch");
  assert.doesNotMatch(tw.textContent ?? "", /Change the title on Twitch/, "no longer only a link away");
  const open = tw.querySelector(".chrome-fold-summary")!;
  assert.ok(open, "a Change button on the row");
  await click(open);
  const title = tw.querySelector<HTMLInputElement>('input[data-change-field="title"]')!;
  const cat = tw.querySelector<HTMLInputElement>('input[data-change-field="category"]')!;
  assert.equal(title.value, "A stream title", "starts from what the platform has");
  assert.equal(cat.value, "Just Chatting");
  await type(title, "Tonight: the news");
  await submit(tw.querySelector("form[data-change]")!);
  await settle();
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0]!.send, ["twitch"], "only this platform");
  assert.deepEqual(posts[0]!.form, { title: "Tonight: the news", category: "Just Chatting", tags: [], description: "", scheduledStart: null },
    "tags, description and the start are left as they are (an empty field writes nothing)");
  assert.match(row(el, "twitch").querySelector("[data-change-result]")?.textContent ?? "", /Sent.*Twitch has the new title\./);
  assert.ok((row(el, "kick").querySelector("[data-change-result]")) === null, "said on Twitch's row alone");
  await done();
});

test("a platform's refusal is shown on its own row; YouTube's row asks for a title only (it has no category)", async () => {
  posts = [];
  answer = { plans: [], results: [{ key: "kick", label: "Kick", outcome: "refused", words: "Kick refused it: reconnect Kick." }] };
  const { el, done } = await mount();
  await click(row(el, "youtube").querySelector(".chrome-fold-summary")!);
  assert.ok(row(el, "youtube").querySelector('input[data-change-field="title"]'));
  assert.ok((row(el, "youtube").querySelector('input[data-change-field="category"]')) === null);
  await click(row(el, "kick").querySelector(".chrome-fold-summary")!);
  await type(row(el, "kick").querySelector<HTMLInputElement>('input[data-change-field="title"]')!, "New Kick title");
  await submit(row(el, "kick").querySelector("form[data-change]")!);
  await settle();
  assert.deepEqual(posts[0]!.send, ["kick"]);
  const said = row(el, "kick").querySelector("[data-change-result]")!;
  assert.equal(said.getAttribute("data-outcome"), "refused");
  assert.match(said.textContent ?? "", /Refused.*reconnect Kick/);
  assert.ok((row(el, "youtube").querySelector("[data-change-result]")) === null);
  await done();
});

test("nothing written (signed out, unlinked, no stream to edit): the row says the plan's own reason, never 'sent'", async () => {
  posts = [];
  answer = { plans: [{ key: "youtube", label: "YouTube", blocked: "YouTube has no scheduled stream to edit.", notes: [], changes: [], request: null }], results: [] };
  const { el, done } = await mount();
  await click(row(el, "youtube").querySelector(".chrome-fold-summary")!);
  await type(row(el, "youtube").querySelector<HTMLInputElement>('input[data-change-field="title"]')!, "x");
  await submit(row(el, "youtube").querySelector("form[data-change]")!);
  await settle();
  const said = row(el, "youtube").querySelector("[data-change-result]")!;
  assert.equal(said.getAttribute("data-outcome"), "blocked");
  assert.match(said.textContent ?? "", /no scheduled stream to edit/);
  assert.doesNotMatch(said.textContent ?? "", /Sent/);
  await done();
});

test("no Change where there is no write: the site player row says the site cannot change it there, and a row not set up offers nothing", async () => {
  const { el, done } = await mount();
  assert.ok((row(el, "native").querySelector(".chrome-fold-summary")) === null);
  assert.match(row(el, "native").querySelector("[data-no-write]")?.textContent ?? "", /can't change/);
  assert.ok((row(el, "streamplace").querySelector(".chrome-fold-summary")) === null);
  assert.ok((row(el, "streamplace").querySelector("[data-no-write]")) === null, "not set up: its set-up link is the row's word");
  await done();
});

// Task 101 review D: where the site cannot write a platform's title, the row keeps its one way there
// (a link is the action); a YouTube broadcast left open after the stream stopped is said by its chip.
test("no write, with the platform's own page: the row's one link is the action", async () => {
  const native = platforms.platforms.find((p) => p.key === "native")!;
  native.manageUrl = "https://player.site.test/manage";
  try {
    const { el, done } = await mount();
    const a = row(el, "native").querySelector<HTMLAnchorElement>("[data-no-write] a");
    assert.ok(a, "a link");
    assert.equal(a.textContent, "Change the title on Site player ↗");
    assert.equal(a.getAttribute("href"), "https://player.site.test/manage");
    assert.equal(a.getAttribute("target"), "_blank");
    // Rows the site can write keep no link out, though the server gave them a page.
    for (const k of ["twitch", "youtube"]) assert.equal(row(el, k).querySelectorAll('a[target="_blank"]').length, 0, k);
    await done();
  } finally { native.manageUrl = null; }
});

test("YouTube still live after every other platform went offline: its chip says Still live; otherwise it says Live", async () => {
  liveness = { twitch: { state: "offline" }, kick: { state: "offline" }, youtube: { state: "live" } };
  try {
    let m = await mount();
    const chip = (el: Element) => row(el, "youtube").querySelector("[data-live]");
    assert.equal(chip(m.el)?.textContent, "Still live");
    assert.ok(chip(m.el)?.hasAttribute("data-still-live"));
    assert.equal(row(m.el, "youtube").querySelectorAll("p[data-youtube-note], [data-live-note]").length, 0, "no note");
    await m.done();
    liveness = { twitch: { state: "live" }, kick: { state: "offline" }, youtube: { state: "live" } };
    m = await mount();
    assert.equal(chip(m.el)?.textContent, "Live", "another platform is live: the stream is on");
    await m.done();
    liveness = { youtube: { state: "live" } };
    m = await mount();
    assert.equal(chip(m.el)?.textContent, "Live", "YouTube alone: nothing to tell it by");
    await m.done();
  } finally { liveness = {}; }
});
