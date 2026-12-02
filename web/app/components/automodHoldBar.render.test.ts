// The inline automod bar, mounted (ticket #262): when a mod allows or denies a
// held line, the line does not vanish under the cursor. It stays in its place,
// fading out over the slow-motion token (500 ms), and swallows clicks while it
// fades — the mod's next click must not land on the NEXT held line's Allow, or
// on the chat underneath once the bar collapses. Reduced motion drops the fade,
// never the guard.
//
// Run: node --test app/components/automodHoldBar.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../lib/testDom.ts";
import "../lib/testTsx.ts";

type Row = { id: number; msgId: null; userLogin: string; userName: string; text: string; category: null; level: null; heldAt: string; source: string; status: string };
const row = (id: number): Row => ({
  id, msgId: null, userLogin: `viewer${id}`, userName: `viewer${id}`, text: `held line ${id}`,
  category: null, level: null, heldAt: new Date().toISOString(), source: "blocklist", status: "pending",
});

// The server's queue, and every resolve the bar sends.
let queue: Row[] = [];
let resolveStatus = 200;
const resolves: { id: number; action: string }[] = [];
(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
  if (String(url).endsWith("/api/mod/automod/resolve")) {
    const b = JSON.parse(String(init?.body)) as { id: number; action: string };
    resolves.push(b);
    if (resolveStatus === 200) queue = queue.filter((r) => r.id !== b.id);
    return new Response("{}", { status: resolveStatus });
  }
  return new Response(JSON.stringify({ held: queue, automod: null }), { status: 200, headers: { "Content-Type": "application/json" } });
};

const { default: AutomodHoldBar } = await import("./AutomodHoldBar.tsx");
const { LEAVE_MS } = await import("../lib/useAutomodQueue.ts");
const { createRoot } = await import("react-dom/client");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = () => act(async () => { await sleep(20); });

// Every mount is unmounted after its test, pass or fail: a mounted bar keeps the
// queue's 5 s poll alive, and a test that failed before its own unmount would
// otherwise hold the process open.
const mounted = new Set<() => Promise<void>>();
test.afterEach(async () => { for (const u of [...mounted]) await u(); });

async function mount() {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(AutomodHoldBar, { isMod: true })); });
  await settle();
  const unmount = async () => {
    if (!mounted.delete(unmount)) return;
    await act(async () => { root.unmount(); });
    host.remove();
  };
  mounted.add(unmount);
  return { host, unmount };
}
const rows = (host: HTMLElement) => [...host.querySelectorAll("li")] as HTMLLIElement[];
function at(host: HTMLElement, i: number): HTMLLIElement {
  const r = rows(host)[i];
  assert.ok(r, `row ${i} rendered`);
  return r;
}
const button = (li: Element, label: string) =>
  [...li.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;
const click = (el: Element) => act(async () => { el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })); });

test("the leave window is the slow-motion token, 500 ms", () => {
  assert.equal(LEAVE_MS, 500);
});

test("Allow: the line stays in place, fading, and the next held line does not slide under the cursor", async () => {
  queue = [row(1), row(2)];
  resolves.length = 0;
  const m = await mount();
  assert.equal(rows(m.host).length, 1, "collapsed: one line shown");
  assert.match(at(m.host, 0).textContent ?? "", /held line 1/);

  await click(button(at(m.host, 0), "Allow"));
  assert.deepEqual(resolves, [{ id: 1, action: "allow" }]);

  const ghost = at(m.host, 0);
  assert.match(ghost.textContent ?? "", /held line 1/, "the resolved line is still where it was");
  assert.equal(rows(m.host).length, 1, "line 2 does not take its place while it fades");
  assert.ok(ghost.hasAttribute("data-leaving"), "marked as leaving");
  assert.match(ghost.className, /opacity-0/, "fading out");
  assert.match(ghost.className, /transition-opacity/);
  assert.match(ghost.className, /duration-\(--anim-slower\)/, "over the 500 ms token");
  assert.match(ghost.className, /motion-reduce:transition-none/, "reduced motion: no fade");

  // A second click on the same spot — the mod's reflex double-click — does nothing.
  const again = button(ghost, "Allow");
  assert.ok(again.disabled, "its buttons are dead while it fades");
  await click(again);
  await click(ghost);
  assert.deepEqual(resolves, [{ id: 1, action: "allow" }], "no second resolve, and not line 2's");

  await act(async () => { await sleep(LEAVE_MS + 60); });
  assert.equal(rows(m.host).length, 1);
  assert.match(at(m.host, 0).textContent ?? "", /held line 2/, "after the fade, line 2 shows");
  assert.ok(!at(m.host, 0).hasAttribute("data-leaving"));
  await m.unmount();
});

test("Deny on the LAST line: the bar does not vanish at once — it holds for the fade, then goes", async () => {
  queue = [row(3)];
  resolves.length = 0;
  const m = await mount();
  await click(button(at(m.host, 0), "Deny"));
  assert.deepEqual(resolves, [{ id: 3, action: "deny" }]);
  assert.ok(m.host.firstElementChild, "the bar is still on screen while the line fades");
  assert.ok(at(m.host, 0).hasAttribute("data-leaving"));
  assert.doesNotMatch(m.host.textContent ?? "", /\b0 to review/, "no '0 to review' header during the fade");
  await act(async () => { await sleep(LEAVE_MS + 60); });
  await settle();
  assert.equal(m.host.firstElementChild, null, "then the bar is gone");
  await m.unmount();
});

test("retry: a resolve that FAILS brings the line back live, not stuck faded", async () => {
  queue = [row(4)];
  resolves.length = 0;
  resolveStatus = 500;
  const m = await mount();
  await click(button(at(m.host, 0), "Allow"));
  await settle();
  await act(async () => { await sleep(LEAVE_MS + 60); });
  await settle();
  const li = rows(m.host);
  const li0 = at(m.host, 0);
  assert.equal(li.length, 1, "the line is back");
  assert.ok(!li0.hasAttribute("data-leaving"), "and live");
  assert.ok(!button(li0, "Allow").disabled, "its Allow can be clicked again");
  assert.match(m.host.textContent ?? "", /try again/);
  resolveStatus = 200;
  await click(button(at(m.host, 0), "Allow"));
  assert.equal(resolves.length, 2, "the retry is sent");
  await act(async () => { await sleep(LEAVE_MS + 60); });
  await m.unmount();
});

test("restart: unmounting mid-fade leaves no ghost and no stray timer for the next mount", async () => {
  queue = [row(5), row(6)];
  resolves.length = 0;
  const m = await mount();
  await click(button(at(m.host, 0), "Allow"));
  await m.unmount();                          // the chat closes mid-fade
  const again = await mount();                // and opens again
  assert.equal(rows(again.host).length, 1);
  assert.match(at(again.host, 0).textContent ?? "", /held line 6/, "the resolved line is not resurrected");
  assert.ok(!at(again.host, 0).hasAttribute("data-leaving"));
  await act(async () => { await sleep(LEAVE_MS + 60); });
  assert.match(at(again.host, 0).textContent ?? "", /held line 6/);
  await again.unmount();
});
