// Admin Panel → Payments → Points and store, mounted with made-up members: the totals name what is
// left out, the list is searched / sorted / paged through the route, the store's period switch asks
// again, and an empty store says so. Nothing on the page can change a balance.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/instance/economyPanel.render.test.ts
import "../../lib/testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { default: EconomyPanel } = await import("./EconomyPanel.tsx");
const { createRoot } = await import("react-dom/client");

const totals = {
  circulation: 1200, earned: 900, bought: 300, owed: 25, participants: 3,
  left: [{ matrixId: "@own:example.test", name: "Made-up Owner", mark: "owner" }, { matrixId: "@bot:example.test", name: "Made-up Bot", mark: "house" }],
};
const member = (i: number) => ({ matrixId: `@m${i}:example.test`, name: `Member ${i}`, balance: 1000 - i, mark: i === 0 ? "owner" : null });
let store: unknown[] = [{ sink: "sticker", item: null, label: "Sticker", times: 3, people: 2, spent: 75, lastAt: new Date().toISOString() }];
let asked: string[] = [];
globalThis.fetch = (async (url: string) => {
  const u = new URL(String(url), "http://x");
  asked.push(u.pathname + u.search);
  const part = u.searchParams.get("part");
  const body = part === "totals" ? totals
    : part === "balances" ? { rows: Array.from({ length: 50 }, (_, i) => member(i + 50 * Number(u.searchParams.get("page")))), total: 120, page: Number(u.searchParams.get("page")), pageSize: 50 }
    : { period: u.searchParams.get("period"), items: store };
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
async function mount() {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(EconomyPanel)); });
  await tick();
  return { el, done: async () => { await act(async () => { root.unmount(); el.remove(); }); } };
}
const click = async (b: Element | null) => { assert.ok(b); await act(async () => { (b as HTMLElement).click(); }); await tick(); };

test("totals: circulation, earned and bought with their shares, what is owed, and every wallet left out by name", async () => {
  asked = [];
  const { el, done } = await mount();
  const t = el.querySelector("[data-economy-totals]")!;
  assert.match(t.querySelector('[data-total="earned"]')!.textContent!, /900[\s\S]*75%/);
  assert.match(t.querySelector('[data-total="bought"]')!.textContent!, /300[\s\S]*25%/);
  assert.match(t.querySelector('[data-total="circulation"]')!.textContent!, /1,200[\s\S]*3 members/);
  assert.match(t.querySelector('[data-total="owed"]')!.textContent!, /25/);
  assert.equal(t.querySelector("[data-left]")!.textContent, "Not counted: Made-up Owner (owner), Made-up Bot (house account).");
  assert.equal(el.querySelectorAll("form, input:not([type=search])").length, 0, "nothing to type a balance into");
  await done();
});

test("balances: a mark beside an owner, sort by name asks the route, a second press flips it, pages move", async () => {
  asked = [];
  const { el, done } = await mount();
  const b = el.querySelector("[data-economy-balances]")!;
  assert.equal(b.querySelectorAll("[data-member]").length, 50);
  assert.equal(b.querySelector('[data-member="@m0:example.test"] [data-mark]')!.textContent, "Owner");
  assert.ok(b.querySelector('[data-member="@m1:example.test"] [data-mark]') === null);
  assert.equal(b.querySelector("[data-range]")!.textContent, "1–50 of 120");
  await click(b.querySelector('[data-sort="name"]'));
  assert.match(asked.at(-1)!, /sort=name&dir=asc&page=0/);
  await click(b.querySelector('[data-sort="name"]'));
  assert.match(asked.at(-1)!, /sort=name&dir=desc/);
  await click([...b.querySelectorAll("button")].find((x) => x.textContent === "Next")!);
  assert.match(asked.at(-1)!, /page=1/);
  assert.equal(b.querySelector("[data-range]")!.textContent, "51–100 of 120");
  await done();
});

test("store: 30 days first; 7 days and All time ask again; an empty period says so", async () => {
  asked = [];
  const { el, done } = await mount();
  const s = el.querySelector("[data-economy-store]")!;
  assert.ok(asked.some((a) => a.includes("part=store&period=30d")));
  const row = s.querySelector('[data-store-item="sticker:"]')!;
  assert.deepEqual([row.querySelector("[data-times]")!.textContent, row.querySelector("[data-people]")!.textContent], ["3 times", "2 people"]);
  store = [];
  await click(s.querySelector('[data-period="7d"]'));
  assert.match(asked.at(-1)!, /period=7d/);
  assert.equal(s.querySelector('[data-period="7d"]')!.getAttribute("aria-pressed"), "true");
  assert.equal(s.querySelector("[data-store-empty]")!.textContent, "Nothing bought");
  await click(s.querySelector('[data-period="all"]'));
  assert.match(asked.at(-1)!, /period=all/);
  await done();
});
