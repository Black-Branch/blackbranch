import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { dom, React, act } from "../../lib/testDom.ts";
import { installResizeObserverStub, installRafStub } from "../../lib/testTsx.ts";
import { stripComments } from "../../lib/testSource.ts";
const { SignedInColumn } = await import("./SignUpSteps.tsx");
const { createRoot } = await import("react-dom/client");
const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");

// Task 100 (k, 2026-11-20): pressing Edit profile on the own card put a person who had finished
// signing up back into the sign-up steps at "Make it yours — Step 2 of 3", and they stayed there
// across reloads: Edit WROTE the sign-up progress (PUT /api/home/me {step: 3}). Real mounts of the
// whole signed-in column, with /api/home/me served from a fake row.

// The card's name fitter reads computed styles and watches its box, as browser globals.
installResizeObserverStub();
installRafStub();
(dom.window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);

const tick = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };

/** A fake server: the stored step, every PUT the page sends, and a 404 for the rest. */
function fakeServer(stored: unknown) {
  const box = { step: stored, puts: [] as unknown[] };
  (globalThis as unknown as { fetch: unknown }).fetch = async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/home/me")) {
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { step: unknown };
        box.puts.push(body);
        box.step = body.step;
        return new Response(JSON.stringify({ ok: true, step: body.step }), { headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ step: box.step }), { headers: { "content-type": "application/json" } });
    }
    if (url.includes("/api/account-links")) {
      return new Response(JSON.stringify({ configuredPlatforms: ["twitch"] }), { headers: { "content-type": "application/json" } });
    }
    // Everything else the card and the editor ask is "not here": they draw their empty states.
    return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "content-type": "application/json" } });
  };
  return box;
}

async function mountColumn() {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() as never }, React.createElement(SignedInColumn, { active: true, serverId: "@someone:site.test" }))); });
  await act(async () => { await tick(); await tick(); });
  return {
    host,
    text: () => host.textContent ?? "",
    button: (label: RegExp) => [...host.querySelectorAll("button")].find((b) => label.test(b.textContent ?? "")) ?? null,
    click: async (el: Element) => { await act(async () => { (el as HTMLElement).click(); await tick(); await tick(); }); },
    unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); },
  };
}

test("finished signing up: Edit profile opens the profile editor in place, Done brings the card back, and no step is written", async () => {
  const server = fakeServer("done");
  const col = await mountColumn();
  const edit = col.button(/Edit profile/);
  assert.ok(edit, "vacuity: the own card is drawn with its Edit profile button");
  await col.click(edit);
  assert.ok(col.host.querySelector("[data-profile-edit]"), "the editor is drawn in the card's place");
  assert.doesNotMatch(col.text(), /Step \d of \d/, "no step counter");
  assert.doesNotMatch(col.text(), /Make it yours|Link your platforms|Secure your DMs|Skip setup|encrypt/i, "nothing of the sign-up walk");
  assert.ok(!col.host.querySelector("[data-signup-step]"), "not a sign-up step");
  const done = col.button(/^Done$/);
  assert.ok(done, "one clear way back: Done");
  await col.click(done);
  assert.ok(col.button(/Edit profile/), "Done: the card is back");
  assert.ok(!col.host.querySelector("[data-profile-edit]"), "and the editor is gone");
  assert.deepEqual(server.puts, [], "the sign-up progress was never written");
  assert.equal(server.step, "done");
  await col.unmount();
});

test("reload after Edit: the card, not the steps (restart)", async () => {
  const server = fakeServer("done");
  const first = await mountColumn();
  await first.click(first.button(/Edit profile/)!);
  assert.ok(first.host.querySelector("[data-profile-edit]"), "vacuity: editing");
  await first.unmount(); // a reload mid-edit
  const again = await mountColumn();
  assert.ok(again.button(/Edit profile/), "the reload draws the card");
  assert.ok(!again.host.querySelector("[data-signup-step]"));
  // A second try: Edit → Done → Edit → Done, still nothing written.
  await again.click(again.button(/Edit profile/)!);
  await again.click(again.button(/^Done$/)!);
  await again.click(again.button(/Edit profile/)!);
  assert.ok(again.host.querySelector("[data-profile-edit]"), "the second Edit opens the editor too");
  await again.click(again.button(/^Done$/)!);
  assert.ok(again.button(/Edit profile/));
  assert.deepEqual(server.puts, []);
  await again.unmount();
});

test("a newcomer still walks the real steps: 2 → 3 → 5 → done, each one written", async () => {
  const server = fakeServer(null);
  const col = await mountColumn();
  const at = () => col.host.querySelector("[data-signup-step]")?.getAttribute("data-signup-step") ?? null;
  assert.equal(at(), "2", "no row: the walk starts at Link your platforms");
  assert.match(col.text(), /Step 1 of 3/);
  await col.click(col.button(/^Next$/)!);
  assert.equal(at(), "3");
  assert.match(col.text(), /Make it yours/);
  assert.match(col.text(), /Step 2 of 3/);
  await col.click(col.button(/^Next$/)!);
  assert.equal(at(), "5");
  await col.click(col.button(/^Done$/)!);
  assert.equal(at(), null, "done: the steps are gone");
  assert.ok(col.button(/Edit profile/), "and the card is drawn");
  assert.deepEqual(server.puts, [{ step: 3 }, { step: 5 }, { step: "done" }]);
  await col.unmount();
});

test("the own card's Edit never reaches the sign-up progress (source pin)", () => {
  const src = stripComments(fs.readFileSync(path.join(process.cwd(), "app/features/home/SignUpSteps.tsx"), "utf8"));
  assert.match(src, /<OwnCard matrixId=\{matrixId\} onEdit=\{\(\) => setEditing\(true\)\} shape=\{shape\} \/>/);
  assert.doesNotMatch(src, /onEdit=\{\(\) => setStep/, "Edit does not move the walk");
  assert.ok(src.trimEnd().endsWith("}"), "END anchor");
});
