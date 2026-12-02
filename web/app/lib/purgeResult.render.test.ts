// A purge says how far it got and can finish (task 112), driven in the result box:
//   • a purge by itself shows each platform's own result in ONE place — "Twitch: done · Kick: nothing
//     to remove · YouTube: 25 of 61 removed" — with no second line repeating it;
//   • Remove the rest is offered where more remain; a press carries the purge on (POST
//     /api/mod/purge/continue with the purge's batch and platform), then the box reads the new answer;
//     with nothing left, the button is gone;
//   • the Purge form's own result names what it did and who (PurgeSection.tsx), and the purge from a
//     chat line's menu (modQuickActions.ts modPurge) lands in the same box.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/lib/purgeResult.render.test.ts
import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, resetStorage } from "./testDom.ts";
import "./testTsx.ts";

const { default: ModUndoToast } = await import("@/app/components/ModUndoToast");
const { default: PurgeSection } = await import("@/app/features/moderation/sections/PurgeSection");
const { trackPropagation, statusLines, dismissLine } = await import("./modPropagation.ts");
const { modPurge } = await import("./modQuickActions.ts");
const { createRoot } = await import("react-dom/client");

type Row = { id: number; platform: string; action: string; ok: boolean; status: number | null; detail: string | null };
let batch: Row[] = [];
const posts: { url: string; body: unknown }[] = [];
(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
  const u = String(url);
  const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "Content-Type": "application/json" } });
  if (init?.method === "POST") posts.push({ url: u, body: init.body ? JSON.parse(String(init.body)) : null });
  if (u.startsWith("/api/mod/platform-actions")) return json({ actions: batch });
  if (u === "/api/mod/purge/continue") {
    batch = [...batch, { id: 9, platform: "youtube", action: "purge", ok: true, status: 204, detail: "deleted 61/61" }];
    return json({ ok: true });
  }
  if (u === "/api/mod/purge") return json({ ok: true, batchId: "b-2", purged: 3, who: null });
  return json({});
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function mount(el: React.ReactElement) {
  resetStorage();
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(el); });
  return { host, cleanup: () => act(async () => { root.unmount(); host.remove(); }) };
}
const box = () => dom.window.document.querySelector("[data-propagation]") as HTMLElement | null;
const waitFor = async (ok: () => boolean) => { for (let i = 0; i < 60 && !ok(); i++) await act(async () => { await sleep(50); }); };
const buttonIn = (el: Element | null, label: string) => [...(el?.querySelectorAll("button") ?? [])].find((b) => b.textContent === label) as HTMLButtonElement | undefined;

test("a purge by itself: each platform's result in one place, and Remove the rest carries it on", async () => {
  batch = [
    { id: 1, platform: "twitch", action: "purge", ok: true, status: 204, detail: "1s_timeout_clear" },
    { id: 2, platform: "kick", action: "purge", ok: true, status: null, detail: "no_messages" },
    { id: 3, platform: "youtube", action: "purge", ok: false, status: 204, detail: "deleted 25/61 more_left" },
  ];
  posts.length = 0;
  const { cleanup } = await mount(React.createElement(ModUndoToast));
  await act(async () => { trackPropagation("Removed 5 messages", { batchId: "b-1", platforms: [], purged: 5 }); });
  await waitFor(() => /YouTube/.test(box()?.textContent ?? ""));
  const text = box()!.querySelector("[data-propagation-text]")!.textContent ?? "";
  assert.equal(text, "Removed 5 messages · Twitch: done · Kick: nothing to remove · YouTube: 25 of 61 removed",
    "the purge's result, said once: no second line repeating it");
  const rest = buttonIn(box(), "Remove the rest");
  assert.ok(rest, "Remove the rest is offered where more remain");
  await act(async () => { rest!.click(); });
  await waitFor(() => /61 removed/.test(box()?.textContent ?? ""));
  assert.deepEqual(posts.filter((p) => p.url === "/api/mod/purge/continue").map((p) => p.body), [{ batchId: "b-1", platform: "youtube" }]);
  assert.match(box()!.textContent ?? "", /YouTube: 61 removed/);
  assert.equal(buttonIn(box(), "Remove the rest"), undefined, "nothing left: no button");
  for (const l of statusLines()) dismissLine(l.id);
  await cleanup();
});

test("the purge from a chat line lands in the same box, its platforms in words", async () => {
  batch = [{ id: 1, platform: "kick", action: "purge", ok: true, status: 204, detail: "deleted 2/2" },
    { id: 2, platform: "youtube", action: "purge", ok: true, status: null, detail: "no_messages" },
    { id: 3, platform: "twitch", action: "purge", ok: false, status: null, detail: "target_no_twitch_id" }];
  const { cleanup } = await mount(React.createElement(ModUndoToast));
  const r = await modPurge({ id: "7", platform: "kick", canonicalId: "e11200000001" });
  assert.equal(r.ok, true);
  await waitFor(() => /Kick/.test(box()?.textContent ?? ""));
  assert.match(box()!.textContent ?? "", /^Removed 3 messages · Twitch: not on Twitch · Kick: 2 removed · YouTube: nothing to remove/);
  for (const l of statusLines()) dismissLine(l.id);
  await cleanup();
});

test("the Purge form names what it did, in the form, and the box says each platform", async () => {
  batch = [{ id: 1, platform: "kick", action: "purge", ok: true, status: null, detail: "no_messages" },
    { id: 2, platform: "youtube", action: "purge", ok: true, status: null, detail: "no_messages" },
    { id: 3, platform: "twitch", action: "purge", ok: true, status: 204, detail: "1s_timeout_clear" }];
  const { host, cleanup } = await mount(React.createElement(React.Fragment, null,
    React.createElement(PurgeSection, { note: () => {}, initialTarget: "casey" } as never), React.createElement(ModUndoToast)));
  const input = host.querySelector("input") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, "casey");
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  const press = () => [...host.querySelectorAll("button")].find((b) => /^(Purge|Confirm purge\?)$/.test(b.textContent ?? "")) as HTMLButtonElement;
  await act(async () => { press().click(); });
  await act(async () => { press().click(); });
  await waitFor(() => !!host.querySelector("[data-purge-result]"));
  assert.match(host.querySelector("[data-purge-result]")!.textContent ?? "", /^Removed 3 messages · casey/);
  await waitFor(() => /Kick/.test(box()?.textContent ?? ""));
  assert.match(box()!.textContent ?? "", /Kick: nothing to remove/);
  for (const l of statusLines()) dismissLine(l.id);
  await cleanup();
});
