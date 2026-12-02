// Task 89 item 5 (seen in round 6): the Admin rail's group headings opened and closed with no motion,
// unlike every other fold. A group's places now sit in FoldRegion (chrome/Fold.tsx), the one moving
// region; the heading is its trigger (aria-expanded + aria-controls). What must NOT change: which
// places show (railFold.ts), the selected group always open, a never-opened group renders nothing
// (lazy), a closed group is out of the tab order and the accessibility tree (inert), arrow keys move
// only over the places shown, and the remembered open groups.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/chrome/railFoldMotion.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dom, React, act } from "../testDom.ts";
import "../testTsx.ts";
import { stripComments } from "../testSource.ts";
const { Rail } = await import("../../components/chrome/Rail.tsx");
const { createRoot } = await import("react-dom/client");

const items = [
  { key: "ai/models", label: "Models", group: "AI" },
  { key: "ai/bot", label: "Chat Bot", group: "AI" },
  { key: "utility/obs", label: "OBS", group: "Utility" },
  { key: "utility/timer", label: "Timer", group: "Utility" },
];

function mount(value = "ai/models", onChange: (k: string) => void = () => {}) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  const render = (v: string) => act(() => root.render(React.createElement(Rail, { items, value: v, onChange, label: "Places", fold: true, foldKey: "t89_rail" })));
  render(value);
  const heading = (g: string) => [...host.querySelectorAll("button.chrome-rail-group-toggle")].find((b) => b.textContent?.includes(g)) as HTMLButtonElement;
  return { host, heading, render, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

test("each group heading controls a FoldRegion; the selected group's region is open", () => {
  dom.window.localStorage.clear();
  const m = mount();
  try {
    const ai = m.heading("AI");
    const id = ai.getAttribute("aria-controls");
    assert.ok(id, "the heading names its region");
    const region = m.host.ownerDocument.getElementById(id!) as HTMLElement;
    assert.ok(region?.classList.contains("chrome-fold-region"), "the group's places sit in the one moving region");
    assert.equal(region.getAttribute("aria-labelledby"), ai.id, "the region is named by its heading");
    assert.ok(region.hasAttribute("data-fold-open"));
    assert.equal(region.querySelectorAll('[role="tab"]').length, 2);
  } finally { m.unmount(); }
});

test("a never-opened group renders no places (lazy) — unchanged from before", () => {
  dom.window.localStorage.clear();
  const m = mount();
  try {
    assert.equal(m.heading("Utility").getAttribute("aria-expanded"), "false");
    assert.equal(m.host.textContent?.includes("OBS"), false);
  } finally { m.unmount(); }
});

test("opening then closing a group keeps its places mounted, inert and out of the tab sequence, so the close can move", () => {
  dom.window.localStorage.clear();
  const m = mount();
  try {
    act(() => m.heading("Utility").click());
    const region = m.host.ownerDocument.getElementById(m.heading("Utility").getAttribute("aria-controls")!) as HTMLElement;
    assert.ok(region.hasAttribute("data-fold-open"), "opened");
    assert.equal(region.querySelectorAll('[role="tab"]').length, 2);
    act(() => m.heading("Utility").click());
    assert.equal(m.heading("Utility").getAttribute("aria-expanded"), "false");
    assert.equal(region.hasAttribute("data-fold-open"), false, "closed");
    assert.ok(region.hasAttribute("inert"), "a closed group is out of the tab order and the accessibility tree");
    assert.ok(m.host.textContent?.includes("OBS"), "the places stay mounted while the region closes");
    for (const t of region.querySelectorAll('[role="tab"]')) {
      assert.equal(t.getAttribute("tabindex"), "-1");
      assert.equal(t.getAttribute("aria-selected"), "false");
    }
  } finally { m.unmount(); }
});

test("arrow keys move only over the places shown — a closed group's stand-ins are not in the list", () => {
  dom.window.localStorage.clear();
  const picked: string[] = [];
  const m = mount("ai/models", (k) => picked.push(k));
  try {
    act(() => m.heading("Utility").click());
    act(() => m.heading("Utility").click());
    const list = m.host.querySelector('[role="tablist"]') as HTMLElement;
    const first = list.querySelector('[role="tab"][aria-selected="true"]') as HTMLElement;
    first.focus();
    act(() => { list.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "End", bubbles: true })); });
    act(() => { list.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    assert.deepEqual(picked, ["ai/bot"], "End lands on the last SHOWN place, not on Timer in the closed group");
  } finally { m.unmount(); }
});

test("restart: the remembered open groups still open their regions on a fresh mount", () => {
  dom.window.localStorage.clear();
  const a = mount();
  act(() => a.heading("Utility").click());
  a.unmount();
  const b = mount();
  try {
    const region = b.host.ownerDocument.getElementById(b.heading("Utility").getAttribute("aria-controls")!) as HTMLElement;
    assert.ok(region.hasAttribute("data-fold-open"), "Utility was remembered open");
  } finally { b.unmount(); }
});

test("Rail.tsx imports FoldRegion and is whole — vacuity anchor", () => {
  const raw = readFileSync(join(process.cwd(), "app/components/chrome/Rail.tsx"), "utf8");
  assert.match(stripComments(raw), /<FoldRegion\b/);
  assert.ok(raw.trimEnd().endsWith("}"), "Rail.tsx truncated");
});
