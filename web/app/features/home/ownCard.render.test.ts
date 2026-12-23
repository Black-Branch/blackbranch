import "../../lib/testTsx.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { stripComments } from "../../lib/testSource.ts";

// ProfileCardBody needs a matrix identity from context and the profile cache;
// the render contract is pinned by source scan (the component is the account
// card's own, unchanged), and HomeView's use of it by a render.
test("OwnCard mounts the account card's own ProfileCardBody and routes its rows through the hub", () => {
  const src = stripComments(fs.readFileSync(path.join(process.cwd(), "app/features/home/OwnCard.tsx"), "utf8"));
  assert.match(src, /import ProfileCardBody from "@\/app\/components\/ProfileCardBody"/);
  // The id is handed in by SignedInColumn (the server's answer until the browser's own), so the
  // card is in the server render; the card no longer asks the identity itself (task 65).
  assert.match(src, /export function OwnCard\(\{ matrixId, onEdit, shape \}: \{ matrixId: string; onEdit: \(\) => void; shape\?: OwnSections \}\)/);
  assert.doesNotMatch(src, /useMatrixIdentity/);
  assert.match(src, /<ProfileCardBody\b/);
  for (const [key, event] of [
    ["security", "bb:open-account-settings"],
    ["accounts", "bb:open-linked-accounts"],
    ["appearance", "bb:open-chat-appearance"],
    ["support", "bb:open-support"],
    ["store", "bb:open-store"],
  ]) {
    assert.ok(src.includes(`${key}: "${event}"`), `row ${key} → ${event}`);
  }
  assert.match(src, /if \(key === "edit"\) return onEdit\(\)/);
  assert.match(src, /dispatchClaimable\("bb:open-modpanel"\)/);
  assert.match(src, /foldRows\s+sections=\{shape\?\.sections\}\s+onFold=\{shape\?\.onFold\}\s+onLines=\{shape\?\.onLines\}\s*\/>/);
  assert.ok(src.trimEnd().endsWith("}"), "END anchor");
});

test("HomeView signed in renders the own card in the grid, not the sign-in pitch", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const { HomeView } = await import("./HomeView.tsx");
  const html = renderToStaticMarkup(createElement(HomeView, {
    data: null, loading: true, error: false, active: false, signedIn: true, variant: "grid",
    selectedVodId: null, onPickVod: () => {}, onWatchCommunity: () => {}, onOpenNews: () => {},
  }));
  assert.ok(!html.includes("<header"), "signed in: no pitch header");
  assert.ok(html.includes('data-home-left="card"'), "the left column is the card slot");
  // Task 102: no column beside the cards any more — the own card is a cell of Home's one grid.
  const grid = html.indexOf("data-home-grid");
  assert.ok(grid >= 0 && html.indexOf('data-home-left="card"') > grid, "the card slot is inside the grid of cells");
  assert.ok(!html.includes("@[36.5rem]"), "no side column");
});

// Task 65: on a phone the own card sits above the widgets, and it used to arrive only after the
// browser had asked who it is — pushing every card down by its own height (0.32 layout shift on a
// signed-in phone reload). The server knows the account: its render carries the card.
test("the server render of a signed-in Home already carries the own card, from the server's id", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createElement } = await import("react");
  const { HomeView } = await import("./HomeView.tsx");
  const props = {
    data: null, loading: true, error: false, active: false, signedIn: true, variant: "grid" as const,
    selectedVodId: null, onPickVod: () => {}, onWatchCommunity: () => {}, onOpenNews: () => {},
  };
  const slot = (html: string) => html.slice(html.indexOf('data-home-left="card"'), html.indexOf('data-home-left="card"') + 4000);
  const without = renderToStaticMarkup(createElement(HomeView, props));
  const withId = renderToStaticMarkup(createElement(HomeView, { ...props, signedInAs: "@someone:example.org" }));
  assert.match(without, /data-home-left="card" class="min-w-0 flex-1 flex flex-col"><\/div>/, "no id: the slot is empty until the browser asks (as before)");
  assert.doesNotMatch(slot(withId), /data-home-left="card" class="min-w-0 flex-1 flex flex-col"><\/div>/, "the server's id fills the slot");
  const cell = withId.slice(withId.indexOf('data-widget="me"'), withId.indexOf('data-home-left="card"'));
  assert.match(cell, /class="chrome-card bb-card" data-size="flush" data-fill=""/, "in the Home card's own frame: the Card, flush while open");
});
