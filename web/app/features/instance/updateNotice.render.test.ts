// The Admin Panel's first screen says when the last update did not end as "updated" (task 72):
// before, a nightly update that could not run (no room on the disk) showed on the Updates page alone.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/instance/updateNotice.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { default: UpdateNotice, updateNoticeText } = await import("./UpdateNotice.tsx");
const { createRoot } = await import("react-dom/client");

const at = new Date().toISOString();
const lastOf = (result: string, message = "") => ({
  at, started: at, from: "1.1.0", to: "1.2.0", result, ok: result === "updated", message, snapshot: "", health: null, rollbackHealth: null,
}) as never;
let current: Record<string, unknown> = {};
globalThis.fetch = (async () => new Response(JSON.stringify(current), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;

async function mount(onOpen = () => {}) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(UpdateNotice as never, { onOpen } as never)); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return { el, unmount: () => act(async () => { root.unmount(); el.remove(); }) };
}

test("an update that could not run (no room on the disk) is said on the panel's first screen, with the box's own reason and a way to Updates", async () => {
  current = { bundle: true, state: { state: "idle" }, last: lastOf("not-applied", "only 3 GB free where Docker keeps its data; an update needs about 5 GB (docker image prune -a removes unused images)") };
  let opened = 0;
  const { el, unmount } = await mount(() => { opened++; });
  const box = el.querySelector("[data-update-notice]");
  assert.ok(box, "the notice is shown");
  assert.equal(box.getAttribute("data-update-notice"), "amber");
  assert.match(box.textContent ?? "", /The last update \(to 1\.2\.0\) could not run, so nothing was changed\. only 3 GB free where Docker keeps its data/);
  const b = [...el.querySelectorAll("button")].find((x) => x.textContent === "Open it");
  assert.ok(b);
  await act(async () => { b.click(); });
  assert.equal(opened, 1);
  await unmount();
});

test("nothing to say: a good update, no update yet, an update running, a site that is not a bundle install", async () => {
  for (const v of [
    { bundle: true, state: { state: "idle" }, last: lastOf("updated") },
    { bundle: true, state: null, last: null },
    { bundle: true, state: { state: "running" }, last: lastOf("not-applied", "x") },
    { bundle: false, state: null, last: lastOf("not-applied", "x") },
  ]) {
    current = v;
    const { el, unmount } = await mount();
    assert.equal(el.querySelector("[data-update-notice]"), null, JSON.stringify(v));
    await unmount();
  }
});

test("each way an update can end badly has its own plain line; the ones that may leave the site closed are red", () => {
  assert.equal(updateNoticeText(lastOf("rolled-back"))?.tone, "amber");
  assert.match(updateNoticeText(lastOf("rolled-back"))!.text, /^The update to 1\.2\.0 failed its check, and the site went back to 1\.1\.0 with its data from just before it\.$/);
  assert.equal(updateNoticeText(lastOf("rollback-failed"))?.tone, "red");
  assert.match(updateNoticeText(lastOf("rollback-failed"))!.text, /the site may still show "Updating"/);
  assert.equal(updateNoticeText(lastOf("interrupted"))?.tone, "red");
  assert.equal(updateNoticeText(lastOf("updated")), null);
});
