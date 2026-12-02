// A panel window that opens in the SAME flush as a pane change opens in the NEW pane (task 90's
// phone return). The real sequence, measured on the throwaway pair at 390 px: a return address
// (`/?signin_way=…` after adding a way to sign in, `/?linked=…` after linking a platform) makes
// UserMenu open the account card from its mount effect, in the same flush as StreamView's visit
// rule turning the phone's pager to Home (a layout effect). The window captures its pane in its
// first render; ChatSidebar used to publish the active pane in a passive effect — one commit
// late — so the card read "live" and opened in the Live pane, inert and off screen beside Home
// (dialog at x=376, its pane slot inert, Home selected).
//   This file runs that sequence with the real Window, WindowLayerTarget and windowLayer store.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dom, React, act } from "../testDom.ts";
import "../testTsx.ts";
import { stripComments } from "../testSource.ts";
import { usePublishActivePane, getActiveTarget, _resetWindowLayerForTests } from "./windowLayer.ts";
const { WindowLayerTarget } = await import("@/app/components/chrome/WindowLayerTarget");
const { Window } = await import("@/app/components/chrome/Window");
const { createRoot } = await import("react-dom/client");
const h = React.createElement;

beforeEach(() => _resetWindowLayerForTests());

/** A pane host shaped like ChatSidebar: it publishes its pane; the visit rule turns it to Home in a
 *  LAYOUT effect; a return address opens a panel window from a PASSIVE mount effect. */
function Host({ turnToHome }: { turnToHome: boolean }) {
  const [pane, setPane] = React.useState("live");
  const [open, setOpen] = React.useState(false);
  usePublishActivePane(pane);
  React.useLayoutEffect(() => { if (turnToHome) setPane("home"); }, [turnToHome]);
  React.useEffect(() => { setOpen(true); }, []);
  return h("div", null,
    h("div", { id: "pane-live" }, h(WindowLayerTarget, { pane: "live" })),
    h("div", { id: "pane-home" }, h(WindowLayerTarget, { pane: "home" })),
    open ? h(Window, { presentation: "panel", kind: "task", name: "Devices & Security", onClose: () => {}, children: h("p", null, "Ways to sign in") }) : null);
}

async function mount(turnToHome: boolean) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(h(Host, { turnToHome })); });
  const dlg = host.querySelector('[role="dialog"]') as HTMLElement | null;
  const paneOf = (el: Element | null) => el?.closest('[id^="pane-"]')?.id ?? null;
  return { dlg, paneOf, unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}

test("a window opened by a return address, in the flush where the phone turns to Home, opens IN Home (on screen)", async () => {
  const m = await mount(true);
  assert.ok(m.dlg, "the window opened");
  assert.equal(m.paneOf(m.dlg), "pane-home", "the card must open in the pane now on screen, not the one before the turn");
  await m.unmount();
});

test("no turn: the window opens in the pane that was on screen (Live), as before", async () => {
  const m = await mount(false);
  assert.equal(m.paneOf(m.dlg), "pane-live");
  await m.unmount();
});

test("restart: unmounting the host leaves no active pane; mounting again publishes its pane again", async () => {
  let m = await mount(true);
  await m.unmount();
  assert.equal(getActiveTarget(), null, "the host's cleanup cleared the pane");
  m = await mount(true);
  assert.equal(m.paneOf(m.dlg), "pane-home");
  await m.unmount();
});

const read = (...p: string[]) => stripComments(readFileSync(join(process.cwd(), "app", ...p), "utf8"));
test("wiring: ChatSidebar publishes its pane through usePublishActivePane, never a passive effect of its own; both return addresses open from UserMenu's mount effect", () => {
  const cs = read("features", "chat", "ChatSidebar.tsx");
  assert.match(cs, /usePublishActivePane\(activePane\);/);
  assert.doesNotMatch(cs, /setWindowLayerPane|setActivePane/, "no second, later publish");
  const um = read("components", "UserMenu.tsx");
  assert.match(um, /if \(p\.get\("linked"\) \|\| \(p\.get\("error"\) && p\.get\("platform"\)\)\) open\(PAGES\.accounts\);/);
  assert.match(um, /else if \(p\.get\("signin_way"\)\) open\(PAGES\.security\);/);
});

// Vacuity anchor (END of file): the scanned files exist and are non-trivial.
test("vacuity anchor: scanned sources exist", () => {
  assert.ok(read("features", "chat", "ChatSidebar.tsx").length > 1000);
  assert.ok(read("components", "UserMenu.tsx").length > 1000);
});
