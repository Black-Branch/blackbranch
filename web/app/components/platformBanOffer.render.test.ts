// The offer of a ban made ON a platform, driven in the hold bar (task 112): a moderator sees, where
// they already look during a stream, one line per person — who was banned where — with Ban everywhere
// and Dismiss.
//   • the line names the person and every platform; a YouTube removal says "removed", never "banned";
//   • Ban everywhere is the ORDINARY site ban (POST /api/mod/ban with the person's canonical id, the
//     purge on as every ban) and its result lands in the result box, the platform that banned them
//     already reading "already banned there";
//   • Dismiss closes it (POST /api/mod/platform-bans); a refusal is said in the bar in the server's words;
//   • one press, one answer: the line leaves the bar at once;
//   • the bar shows offers with nothing held; a non-moderator gets no bar and never asks.
// Run: node --test app/components/platformBanOffer.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../lib/testDom.ts";
import "../lib/testTsx.ts";

type Offer = { canonicalId: string; matrixId: string | null; name: string; accounts?: { id: string; name: string }[]; platforms: { platform: string; kind: string; byName: string | null }[]; at: string };
const offer = (n: number, platforms: Offer["platforms"]): Offer => ({ canonicalId: `e1120000000${n}`, matrixId: null, name: `Pell${n}`, platforms, at: new Date().toISOString() });

let offers: Offer[] = [];
let dismissStatus = 200;
/** Every open person (the list shows at most 20). null: the length of the list. */
let total: number | null = null;
/** Held answers (ms): the ban's, and the hold bar's poll (so only the bar's own removal can clear a line). */
let banDelay = 0, pollDelay = 0;
const asked: { url: string; body: unknown }[] = [];
(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
  const u = String(url);
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  if (init?.method === "POST") asked.push({ url: u, body });
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  if (u.endsWith("/api/mod/ban")) {
    if (banDelay) await new Promise((r) => setTimeout(r, banDelay));
    offers = offers.filter((o) => o.canonicalId !== (body as { canonicalId: string }).canonicalId);
    return json({ ok: true, applied: true, batchId: "b-1", platforms: ["twitch", "kick", "youtube"], purged: 2 });
  }
  if (u.endsWith("/api/mod/platform-bans")) {
    if (dismissStatus !== 200) return new Response("That isn't yours to answer.", { status: dismissStatus });
    offers = offers.filter((o) => o.canonicalId !== (body as { canonicalId: string }).canonicalId);
    return json({ ok: true, dismissed: 1 });
  }
  if (u.includes("/api/mod/platform-actions")) {
    return json({ actions: [
      { id: 1, platform: "twitch", action: "ban", ok: true, status: null, detail: "already_banned" },
      { id: 2, platform: "kick", action: "ban", ok: true, status: 200, detail: null },
      { id: 3, platform: "youtube", action: "ban", ok: false, status: null, detail: "waiting_for_stream" },
      { id: 4, platform: "kick", action: "purge", ok: true, status: 200, detail: "deleted 2/2" },
      { id: 5, platform: "youtube", action: "purge", ok: true, status: null, detail: "no_messages" },
    ] });
  }
  if (u.endsWith("/api/mod/automod")) {
    if (pollDelay) await new Promise((r) => setTimeout(r, pollDelay));
    // As the server answers (platformEvents.ts: the newest 20, and the count of all).
    return json({ held: [], automod: null, platformBans: offers.slice(0, 20), platformBansTotal: total ?? offers.length });
  }
  return json({});
};

const { default: AutomodHoldBar } = await import("./AutomodHoldBar.tsx");
const { statusLines, propagationLine } = await import("../lib/modPropagation.ts");
const { createRoot } = await import("react-dom/client");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = () => act(async () => { await sleep(30); });
const mounted = new Set<() => Promise<void>>();
test.afterEach(async () => { for (const u of [...mounted]) await u(); });

async function mount(isMod = true) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(AutomodHoldBar, { isMod })); });
  await settle();
  const unmount = async () => {
    if (!mounted.delete(unmount)) return;
    await act(async () => { root.unmount(); });
    host.remove();
  };
  mounted.add(unmount);
  return { host, unmount };
}
const offerRows = (host: HTMLElement) => [...host.querySelectorAll("[data-platform-ban]")] as HTMLElement[];
const button = (el: Element, label: string) => [...el.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement | undefined;
const click = (el: Element) => act(async () => { el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })); });

test("an offer names who was banned where, with Ban everywhere and Dismiss, with nothing held", async () => {
  offers = [offer(1, [{ platform: "twitch", kind: "ban", byName: null }, { platform: "kick", kind: "ban", byName: "Gadget" }]), offer(2, [{ platform: "youtube", kind: "removed", byName: null }])];
  const m = await mount();
  // Two fold to the newest (task 113): one press shows both.
  await click(button(m.host, "Show all")!);
  const rows = offerRows(m.host);
  assert.equal(rows.length, 2, "one line per person");
  assert.match(rows[0]!.textContent ?? "", /Pell1/);
  assert.match(rows[0]!.textContent ?? "", /Banned on Twitch, Kick/);
  assert.match(rows[1]!.textContent ?? "", /Removed on YouTube/, "a YouTube removal is never called a ban");
  assert.ok(button(rows[0]!, "Ban everywhere"), "Ban everywhere is offered");
  assert.ok(button(rows[0]!, "Dismiss"), "Dismiss is offered");
});

test("Ban everywhere is the ordinary site ban, and its result reads 'already banned there' for the platform that did it", async () => {
  offers = [offer(1, [{ platform: "twitch", kind: "ban", byName: null }])];
  asked.length = 0;
  const m = await mount();
  await click(button(offerRows(m.host)[0]!, "Ban everywhere")!);
  await settle();
  const ban = asked.filter((a) => a.url.endsWith("/api/mod/ban"));
  assert.deepEqual(ban.map((a) => a.body), [{ canonicalId: "e11200000001", purge: true }], "the ordinary ban, by the person's canonical id, purge on");
  assert.equal(offerRows(m.host).length, 0, "answered: off the bar at once");
  // The result box: the ban's words and each platform's answer.
  for (let i = 0; i < 20 && !statusLines()[0]?.outcomes; i++) await act(async () => { await sleep(50); });
  const line = statusLines()[0]!;
  assert.match(line.label, /^Banned · Pell1$/, "the result names the person the offer was about");
  assert.equal(propagationLine(line.outcomes ?? []), "Twitch: already banned there · Kick: done · YouTube: waiting for the next stream");
});

test("Dismiss closes the offer; a refusal is said in the bar in the server's words", async () => {
  offers = [offer(3, [{ platform: "kick", kind: "ban", byName: null }])];
  dismissStatus = 403;
  asked.length = 0;
  const m = await mount();
  await click(button(offerRows(m.host)[0]!, "Dismiss")!);
  await settle();
  assert.match(m.host.textContent ?? "", /That isn't yours to answer\./);
  assert.equal(offerRows(m.host).length, 1, "a refused Dismiss leaves the offer");
  dismissStatus = 200;
  await click(button(offerRows(m.host)[0]!, "Dismiss")!);
  await settle();
  assert.deepEqual(asked.filter((a) => a.url.endsWith("/api/mod/platform-bans")).map((a) => a.body), [{ canonicalId: "e11200000003" }, { canonicalId: "e11200000003" }]);
  assert.equal(offerRows(m.host).length, 0);
});

test("a non-moderator gets no bar and never asks", async () => {
  offers = [offer(4, [{ platform: "twitch", kind: "ban", byName: null }])];
  const m = await mount(false);
  assert.equal(m.host.innerHTML, "");
});

test("one press, one answer: a second press while Ban everywhere is on its way sends nothing", async () => {
  offers = [offer(5, [{ platform: "twitch", kind: "ban", byName: null }])];
  asked.length = 0;
  banDelay = 300;
  try {
    const m = await mount();
    const row = offerRows(m.host)[0]!;
    await click(button(row, "Ban everywhere")!);
    await click(button(row, "Ban everywhere")!);
    await click(button(row, "Dismiss")!);
    await act(async () => { await sleep(400); });
    assert.deepEqual(asked.map((a) => a.url.replace(/^.*\/api/, "/api")), ["/api/mod/ban"], "a second press while the first was on its way acted again");
  } finally { banDelay = 0; }
});

test("an answered offer leaves the bar at once, not at the next poll", async () => {
  offers = [offer(6, [{ platform: "kick", kind: "ban", byName: null }])];
  const m = await mount();
  pollDelay = 1500;
  try {
    await click(button(offerRows(m.host)[0]!, "Dismiss")!);
    await settle();
    assert.equal(offerRows(m.host).length, 0, "the answered offer stayed on the bar until the next poll (a second press would act twice)");
  } finally {
    pollDelay = 0;
    await act(async () => { await sleep(1600); });
  }
});

test("an offer whose identity two site accounts share says so (Ban everywhere reaches both), in the choices' own words", async () => {
  offers = [{ ...offer(7, [{ platform: "kick", kind: "ban", byName: null }]), accounts: [{ id: "@twin:site.test", name: "Twin" }, { id: "@twin2:site.test", name: "Twin" }] }];
  const m = await mount();
  assert.match(offerRows(m.host)[0]!.textContent ?? "", /Both site accounts: Twin · @twin, Twin · @twin2/, "the offer named one account for two");
});

test("the count is every open person, even past the 20 listed", async () => {
  offers = Array.from({ length: 20 }, (_, i) => offer(i + 10, [{ platform: "twitch", kind: "ban", byName: null }]));
  total = 60;
  try {
    const m = await mount();
    assert.match(m.host.textContent ?? "", /60 to review/, "the count stopped at the list's 20");
  } finally { total = null; }
});

// Task 113: many platform bans at once do not bury the chat. The bar folds its offers the way it folds
// held lines: the newest one shown, the true count in the title, one press to see the rest.
test("many offers fold to the newest one with the true count; one press shows the rest, each answerable; Show less folds them again", async () => {
  offers = Array.from({ length: 3 }, (_, i) => offer(30 + i, [{ platform: "twitch", kind: "ban", byName: null }]));
  const m = await mount();
  assert.equal(offerRows(m.host).length, 1, "collapsed: one offer");
  assert.match(offerRows(m.host)[0]!.textContent ?? "", /Pell30/, "the newest (the list's first)");
  assert.match(m.host.textContent ?? "", /3 to review/);
  const toggle = () => [...m.host.querySelectorAll("button")].find((b) => /^Show (all|less)/.test(b.textContent ?? ""));
  assert.equal(toggle()?.textContent, "Show all");
  assert.equal(toggle()?.getAttribute("aria-expanded"), "false");
  await act(async () => { toggle()!.click(); });
  assert.equal(toggle()?.textContent, "Show less");
  assert.equal(toggle()?.getAttribute("aria-expanded"), "true");
  assert.equal(offerRows(m.host).length, 3, "expanded: every offer");
  assert.match(m.host.querySelector("[data-hold-lines]")!.className, /max-h-60 overflow-y-auto/, "opened, the lines scroll inside a bounded bar");
  for (const row of offerRows(m.host)) {
    const labels = [...row.querySelectorAll("button")].map((b) => b.textContent);
    assert.deepEqual(labels, ["Ban everywhere", "Dismiss"], "every offer stays answerable");
  }
  await act(async () => { toggle()!.click(); });
  assert.equal(offerRows(m.host).length, 1, "Show less folds them again");
});

test("one offer: no fold control; twenty-five open: one shown, the count is all of them", async () => {
  offers = [offer(40, [{ platform: "kick", kind: "ban", byName: null }])];
  let m = await mount();
  assert.equal(offerRows(m.host).length, 1);
  assert.ok(![...m.host.querySelectorAll("button")].some((b) => /^Show /.test(b.textContent ?? "")), "nothing to fold");
  await m.unmount();
  offers = Array.from({ length: 20 }, (_, i) => offer(50 + i, [{ platform: "twitch", kind: "ban", byName: null }]));
  total = 25;
  try {
    m = await mount();
    assert.equal(offerRows(m.host).length, 1, "the bar stays one offer tall");
    assert.match(m.host.textContent ?? "", /25 to review/);
  } finally { total = null; }
});

// Task 113b: the fold's control says nothing a moderator could read as a count. The title is every open
// person; the list holds the newest 20, and an older one takes the place of each one answered.
const toggleOf = (host: HTMLElement) => [...host.querySelectorAll("button")].find((b) => /^Show (all|less)/.test(b.textContent ?? "")) as HTMLButtonElement | undefined;

test("twenty-five open: the title says 25, the control says only Show all, and an older offer arrives as each newest is answered", async () => {
  offers = Array.from({ length: 25 }, (_, i) => offer(100 + i, [{ platform: "twitch", kind: "ban", byName: null }]));
  const m = await mount();
  assert.match(m.host.textContent ?? "", /25 to review/);
  assert.equal(toggleOf(m.host)?.textContent, "Show all", "no number beside the true count");
  await act(async () => { toggleOf(m.host)!.click(); });
  assert.equal(offerRows(m.host).length, 20, "opened: the newest 20");
  assert.ok(!(m.host.textContent ?? "").includes("Pell120"), "the 21st is not listed yet");
  await click(button(offerRows(m.host)[0]!, "Dismiss")!);
  await settle();
  assert.match(m.host.textContent ?? "", /24 to review/);
  assert.equal(offerRows(m.host).length, 20, "the list is full again");
  assert.match(m.host.textContent ?? "", /Pell120/, "the next older offer took the answered one's place");
  assert.equal(toggleOf(m.host)?.textContent, "Show less");
});

test("folding while focus is on an offer's button puts focus on the fold control, not on the page", async () => {
  offers = Array.from({ length: 3 }, (_, i) => offer(200 + i, [{ platform: "kick", kind: "ban", byName: null }]));
  const m = await mount();
  await act(async () => { toggleOf(m.host)!.click(); });
  const inner = button(offerRows(m.host)[2]!, "Dismiss")!;
  inner.focus();
  assert.ok(dom.window.document.activeElement === inner, "precondition: focus is inside the opened list");
  // A pointer press that does not move focus (Safari's buttons), as jsdom's click does not.
  await act(async () => { toggleOf(m.host)!.click(); });
  assert.equal(offerRows(m.host).length, 1, "folded");
  assert.ok(dom.window.document.activeElement === toggleOf(m.host), "focus is on Show all");
  assert.equal(toggleOf(m.host)?.getAttribute("aria-expanded"), "false");
});

test("folding when nothing is left to fold: the control goes and focus lands on the bar's title, not the page", async () => {
  offers = Array.from({ length: 2 }, (_, i) => offer(300 + i, [{ platform: "kick", kind: "ban", byName: null }]));
  const m = await mount();
  await act(async () => { toggleOf(m.host)!.click(); });
  await click(button(offerRows(m.host)[1]!, "Dismiss")!);
  await settle();
  assert.equal(offerRows(m.host).length, 1);
  toggleOf(m.host)!.focus();
  await act(async () => { toggleOf(m.host)!.click(); });
  assert.equal(toggleOf(m.host), undefined, "one offer: nothing to fold, no control");
  const active = dom.window.document.activeElement as HTMLElement | null;
  assert.ok(active !== null && active !== dom.window.document.body && m.host.contains(active), "focus stays in the bar");
  assert.match(active!.textContent ?? "", /1 to review/);
  // A keyboard user sees where focus landed: the title keeps the house focus ring (task 113b).
  assert.match(active!.className, /focus-visible:ring-1/);
  assert.match(active!.className, /focus-visible:ring-edge-bright/);
});
