// Active threads with pictures: a thread whose opening post has one shows it beside its words; a
// thread without one is drawn as before (no picture box); the card's Pictures switch off shows
// none; a picture the media proxy refuses this viewer (a signed-out visitor, a site account's
// upload) takes itself out, and the row is the row without.
// Run: systemd-run --user --scope -p MemoryMax=4G node --test app/features/home/threadsPicture.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
const { createRoot } = await import("react-dom/client");
(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
const { ThreadsWidget } = await import("./widgets/ThreadsWidget.tsx");

const PIC = "/api/matrix/media/thumbnail/site.test/AbC123?width=256&height=256&method=crop";
const threads = [
  { roomId: "!r", roomName: "Content", eventId: "$pic", title: "With a picture", replyCount: 2, lastTs: 0, picture: PIC },
  { roomId: "!r", roomName: "Content", eventId: "$txt", title: "Words only", replyCount: 0, lastTs: 0, picture: null },
];

async function render(pictures: boolean) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(ThreadsWidget, { threads, loading: false, nowMs: 0, count: 2, pictures })); });
  const rows = [...host.querySelectorAll("ul.home-lines > li")];
  return { rows, done: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}

test("a thread with a picture shows it; a thread without has no picture box", async () => {
  const { rows, done } = await render(true);
  try {
    const img = rows[0]!.querySelector("img");
    assert.equal(img?.getAttribute("src"), PIC);
    assert.equal(rows[1]!.querySelector("img"), null);
    assert.equal(rows[1]!.querySelector("button")!.children.length, 1, "only its words");
    // Refused by the proxy for this viewer: it takes itself out of the row.
    await act(async () => { img!.dispatchEvent(new dom.window.Event("error")); });
    assert.equal(img!.style.display, "none");
  } finally { await done(); }
});

test("Pictures off: no thread shows one", async () => {
  const { rows, done } = await render(false);
  try {
    assert.equal(rows.flatMap((r) => [...r.querySelectorAll("img")]).length, 0);
  } finally { await done(); }
});
