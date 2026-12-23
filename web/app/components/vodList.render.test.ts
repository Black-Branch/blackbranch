// The past-stream list's rows: a still where the stream has one (a row without keeps a block of the
// same size), and the marks of the platforms holding a recording (a platform the site draws no mark
// for is named). Its text is the pages' scale (text-sm / text-xs under .page-text-scope), never the
// message text size: no row text is sized by --chat-font-size.
// Run: systemd-run --user --scope -p MemoryMax=4G node --test app/components/vodList.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../lib/testDom.ts";
import "../lib/testTsx.ts";
import type { Vod } from "../lib/vods.ts";
const { createRoot } = await import("react-dom/client");
const { default: VodList } = await import("./VodList.tsx");

const vods: Vod[] = [
  { id: "stream:s1", streamId: "s1", youtubeId: "ytvideo0001", platforms: ["peertube", "youtube"], title: "Both", duration: "1:00:00", when: "2 days ago" },
  { id: "stream:s2", streamId: "s2", youtubeId: null, platforms: ["peertube"], title: "PeerTube only", duration: "0:45:00", when: "3 days ago" },
  { id: "ytolder0001", title: "From the playlist", duration: "2:00:00", when: "1 month ago" },
];

test("each row: its still or a same-sized block, and its platforms", async () => {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(React.createElement(VodList, { vods, activeId: null, onPick: () => {} })); });
    const rows = [...host.querySelectorAll("li")];
    assert.equal(rows.length, 3);
    const still = (li: Element) => li.querySelector("[data-vod-still]")!;
    assert.equal(still(rows[0]!).getAttribute("src"), "https://i.ytimg.com/vi/ytvideo0001/mqdefault.jpg");
    assert.equal(still(rows[1]!).tagName, "SPAN", "no still: an empty block");
    assert.equal(still(rows[1]!).className, still(rows[0]!).className.replace(" object-cover", ""), "the same box");
    assert.equal(still(rows[2]!).getAttribute("src"), "https://i.ytimg.com/vi/ytolder0001/mqdefault.jpg");
    const marks = (li: Element) => [...li.querySelectorAll("[data-vod-platform]")].map((m) => [m.getAttribute("data-vod-platform"), !!m.querySelector("svg")]);
    assert.deepEqual(marks(rows[0]!), [["peertube", false], ["youtube", true]]);
    assert.deepEqual(marks(rows[1]!), [["peertube", false]]);
    assert.deepEqual(marks(rows[2]!), [["youtube", true]]);
    assert.ok(!host.innerHTML.includes("chat-font-size") && !host.innerHTML.includes("text-chat"), "the message text size does not reach the list");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});
