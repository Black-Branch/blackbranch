// The mod panel's automod queue, mounted (ticket #262, "same for remove"): a
// line the mod allows or denies stays in its slot for the fade, its buttons
// dead, so the line below does not slide up under a reflex second click.
//
// Run: node --test app/features/moderation/sections/automodSection.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../../lib/testDom.ts";
import "../../../lib/testTsx.ts";

const row = (id: number) => ({
  id, msgId: null, userLogin: `viewer${id}`, userName: `viewer${id}`, text: `held line ${id}`,
  category: null, level: null, heldAt: new Date().toISOString(), source: "blocklist", status: "pending",
});
let queue: (ReturnType<typeof row> & { siteMsgId?: number; platform?: string })[] = [row(1), row(2)];
const resolves: { id: number; action: string }[] = [];
(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
  if (String(url).endsWith("/api/mod/automod/resolve")) {
    const b = JSON.parse(String(init?.body)) as { id: number; action: string };
    resolves.push(b);
    queue = queue.filter((r) => r.id !== b.id);
    return new Response("{}", { status: 200 });
  }
  return new Response(JSON.stringify({ held: queue, automod: null }), { status: 200, headers: { "Content-Type": "application/json" } });
};

const { default: AutomodSection } = await import("./AutomodSection.tsx");
const { LEAVE_MS } = await import("../../../lib/useAutomodQueue.ts");
const { createRoot } = await import("react-dom/client");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("Deny in the panel: the line fades in place, its buttons dead, then the next one moves up", async () => {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(React.createElement(AutomodSection, { note: () => {} })); });
    await act(async () => { await sleep(20); });
    const li = () => [...host.querySelectorAll("li")] as HTMLLIElement[];
    const first = () => { const r = li()[0]; assert.ok(r, "a row rendered"); return r; };
    const btn = (el: Element, label: string) => [...el.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;
    assert.equal(li().length, 2);
    await act(async () => { btn(first(), "Deny").dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
    assert.equal(li().length, 2, "line 1 keeps its slot while it fades");
    assert.match(first().textContent ?? "", /held line 1/);
    assert.ok(first().hasAttribute("data-leaving"));
    assert.match(first().className, /opacity-0/);
    assert.ok(btn(first(), "Allow").disabled && btn(first(), "Deny").disabled, "its buttons are dead");
    await act(async () => { btn(first(), "Allow").dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
    assert.deepEqual(resolves, [{ id: 1, action: "deny" }], "the second click resolved nothing");
    await act(async () => { await sleep(LEAVE_MS + 60); });
    assert.equal(li().length, 1);
    assert.match(first().textContent ?? "", /held line 2/);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

test("a cross-post hold's Deny says, on the button itself, that it deletes the posted original too (task 104 fix 1)", async () => {
  queue = [row(3), { ...row(4), siteMsgId: 99, platform: "twitch" }];
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(React.createElement(AutomodSection, { note: () => {} })); });
    await act(async () => { await sleep(20); });
    const rows = [...host.querySelectorAll("li")];
    const labels = (el: Element) => [...el.querySelectorAll("button")].map((b) => b.textContent);
    assert.deepEqual(labels(rows[0]!), ["Allow", "Deny"], "a plain hold keeps Deny");
    assert.deepEqual(labels(rows[1]!), ["Allow", "Deny and delete original"], "a cross-post hold names what Deny deletes");
    assert.ok(!rows[1]!.querySelector("[title]"), "never a hover-only warning");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});
