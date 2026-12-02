// Edit profile names its badge row once (task 109: "BADGES" printed twice — the editor's own label
// above the row and BadgeSlots' label inside it). A real mount of the editor.
//
// Run: node --test app/components/profileEditorBadges.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../lib/testDom.ts";
import "../lib/testTsx.ts";

// Each read the editor makes, answered as a fresh account would see it.
const BODIES: Record<string, unknown> = {
  "/api/me/style": { style: null, unlocked: [] },
  "/api/me/pronouns": { pronouns: null },
  "/api/me": { displayName: "LookOne", bio: "" },
};
(globalThis as unknown as { fetch: unknown }).fetch = (url: string) => {
  const path = new URL(String(url), "https://example.org").pathname;
  return Promise.resolve(path in BODIES
    ? new Response(JSON.stringify(BODIES[path]), { status: 200, headers: { "content-type": "application/json" } })
    : new Response("{}", { status: 404 }));
};
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle ??= dom.window.getComputedStyle.bind(dom.window);

const { default: ProfileEditor } = await import("./ProfileEditor.tsx");
const { createRoot } = await import("react-dom/client");

test("the badge row is labeled once", async () => {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(ProfileEditor, { matrixId: "@lookone:site.test", onBack: () => {}, onAvatarChanged: () => {} }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const labels = [...host.querySelectorAll("label, span, h3, div")].filter((e) => e.children.length === 0 && /^badges$/i.test((e.textContent ?? "").trim()));
  assert.ok(host.textContent!.includes("store"), "vacuity: the badge section rendered (its store link)");
  assert.equal(labels.length, 1, `"Badges" appears ${labels.length} times`);
  assert.equal(labels[0]!.tagName, "LABEL", "the one left is the section's label, like every section above it");
  await act(async () => { root.unmount(); });
  host.remove();
});
