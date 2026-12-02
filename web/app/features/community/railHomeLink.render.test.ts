// Task 62 — the full-page Community's way home: the rail's first control is a plain link to the
// front page, wearing the site's own icon and name, above Home (which is the DM list, not the site).
// A link, not a button: the browser's own navigation (and a long press's "open in new tab").
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/community/railHomeLink.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

process.env.SITE_NAME ??= "Test Site";
const STUBS: Record<string, string> = {
  "@/app/lib/useEncryptionStatus": "export function useEncryptionStatus(){ return { verdict: null, pendingVerification: false, dotClass: null }; }",
  "@/app/lib/useUserMenuEvents": "export function useUserMenuEvents(){}",
  // next/link needs the app router; its output is an <a href> (the real one is driven in the browser look).
  "next/link": `import React from ${JSON.stringify(new URL("../../../node_modules/react/index.js", import.meta.url).href)};
    export default function Link({ href, ...p }) { return React.createElement("a", { href, ...p }); }`,
};
(nodeModule as unknown as {
  registerHooks: (h: { resolve: (s: string, c: unknown, n: (s: string, c: unknown) => unknown) => unknown }) => void;
}).registerHooks({
  resolve(specifier, context, next) {
    const body = STUBS[specifier];
    if (body) return { url: `data:text/javascript,${encodeURIComponent(body)}`, format: "module", shortCircuit: true };
    return next(specifier, context);
  },
});

const { SpacesRail } = await import("./SpacesRail.tsx");
const { siteName } = await import("../../lib/siteName.ts");
const { siteIcon } = await import("../../lib/siteIcons.ts");
const { createRoot } = await import("react-dom/client");
const doc = dom.window.document;

async function render(homeHref?: string) {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  const props = {
    servers: [], activeId: "home" as const, homeUnreads: { total: 0, highlight: 0 }, canAddSpace: false,
    onSelectHome: () => {}, onSelectServer: () => {}, onAddSpace: () => {}, rooms: [], myUserId: "@me:site.test",
    onOpenRoomThreads: () => {}, onOpenSettings: () => {}, homeHref,
  };
  await act(async () => { root.render(React.createElement(SpacesRail, props)); });
  return { host, unmount: async () => { await act(async () => root.unmount()); host.remove(); } };
}

test("with a way home, the rail's first control links to the front page, named and pictured as the site", async () => {
  const m = await render("/");
  try {
    const first = m.host.querySelector("a, button");
    assert.ok(first && first.tagName === "A", "the first control is the link");
    assert.equal(first.getAttribute("href"), "/");
    const name = `Back to ${siteName()}`;
    assert.equal(first.getAttribute("aria-label"), name);
    assert.equal(first.getAttribute("title"), name);
    assert.equal(first.querySelector("img")?.getAttribute("src"), siteIcon("icon-192.png"), "the site's own icon");
    // Home (the DM list) is still there, after it.
    const home = m.host.querySelector('button[title="Home — Direct Messages"]');
    assert.ok(home, "Home stays");
    assert.ok(first.compareDocumentPosition(home) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING, "the way home comes first");
  } finally { await m.unmount(); }
});

test("without one (the chat column, the /chat app), the rail has no link at all", async () => {
  const m = await render(undefined);
  try {
    assert.ok(m.host.querySelector('button[title="Home — Direct Messages"]'), "vacuity: the rail rendered");
    assert.equal(m.host.querySelectorAll("a").length, 0);
  } finally { await m.unmount(); }
});
