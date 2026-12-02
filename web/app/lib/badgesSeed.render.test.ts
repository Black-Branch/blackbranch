// Task 65 follow-up: a chat row's badges used to arrive after load (the page's own /api/badges read)
// at 0 px wide and then at their real width, pushing the row's text onto a second line — on prod a
// wave of one-line growths above the fold moved the visible chat by 0.17 layout shift on every phone
// reload. Now the server render carries the badges of the rows it seeds, with each badge's shape,
// and the provider's later read with the same answer changes nothing.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/lib/badgesSeed.render.test.ts
import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import "./testTsx.ts";
import { stripComments } from "./testSource.ts";

const { buildBadgesBody, badgesSeed } = await import("./badgesBody.ts");
const React = (await import("react")).default;
const { renderToString } = await import("react-dom/server");
const { BadgesProvider, BadgesSeed, useBadges, badgesForMatrixId } = await import("./BadgesContext.tsx");
const { BadgeImg } = await import("../features/chat/BadgeImg.tsx");

// A 74×64 PNG header as a data URI: the badge's own shape, read from its bytes.
const png = (w: number, h: number) => {
  const b = Buffer.alloc(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return `data:image/png;base64,${b.toString("base64")}`;
};
const SNAP = {
  cat: [
    { id: 7, name: "Wide", image_url: png(74, 64), is_subscriber: false, is_mod: false, unlock_criteria: null },
    { id: 8, name: "Outside", image_url: "https://badges.example/b.png", is_subscriber: false, is_mod: false, unlock_criteria: null },
  ],
  slots: [
    { matrix_id: "@ann:site.test", base_slots: 2, equipped: [7, 8] },
    { matrix_id: "@bob:site.test", base_slots: 1, equipped: [7] },
  ],
  unlocks: [{ matrix_id: "@ann:site.test", badge_id: 7 }, { matrix_id: "@ann:site.test", badge_id: 8 }, { matrix_id: "@bob:site.test", badge_id: 7 }],
  mods: [], subs: [], gifts: [],
};

test("the builder gives each stored badge its shape from its own header; an outside URL has none", () => {
  const body = buildBadgesBody(SNAP as never, { me: null, staff: new Set() });
  assert.deepEqual(body.catalog.map((c) => [c.id, c.ar]), [[7, 1.156], [8, null]]);
  assert.match(body.catalog[0]!.imageUrl, /^\/api\/badges\/image\/7\/[0-9a-f]{16}\.png$/, "never the inline data URI");
  assert.deepEqual(Object.keys(body.perUser).sort(), ["@ann:site.test", "@bob:site.test"]);
});

test("the page's seed carries the catalog and only the people named", () => {
  const body = buildBadgesBody(SNAP as never, { me: null, staff: new Set() });
  const seed = badgesSeed(body, ["@bob:site.test", null, undefined, "@nobody:site.test"]);
  assert.deepEqual(Object.keys(seed.perUser), ["@bob:site.test"]);
  assert.equal(seed.catalog.length, 2);
});

test("the route and the page build the map with the same function", () => {
  const route = stripComments(readFileSync(join(process.cwd(), "app/api/badges/route.ts"), "utf8"));
  const page = stripComments(readFileSync(join(process.cwd(), "app/(main)/page.tsx"), "utf8"));
  assert.match(route, /const body = JSON\.stringify\(buildBadgesBody\(await getBadgeSnapshot\(\), \{ me, staff: staffMatrixIds\(\) \}\)\);/);
  assert.match(page, /badgesSeed\(buildBadgesBody\(snap, \{ me, staff: staffMatrixIds\(\) \}\), \[me, \.\.\.rows\.map\(\(m\) => m\.matrixId\)\]\)/);
  assert.match(page, /<BadgesSeed initial=\{badges\}>/);
});

function Row({ who }: { who: string }) {
  const state = useBadges();
  const badges = badgesForMatrixId(state, who);
  return React.createElement("p", { "data-who": who }, ...badges.map((b) => React.createElement(BadgeImg, { key: b.id, badge: b, still: false })), who);
}
const page = (seed: unknown) => React.createElement(BadgesProvider, null,
  React.createElement(BadgesSeed, { initial: seed as never }, React.createElement(Row, { who: "@ann:site.test" })));

test("server render: the seeded row has its badges, each wide one with its box reserved", () => {
  const body = buildBadgesBody(SNAP as never, { me: null, staff: new Set() });
  const g = globalThis as unknown as Record<string, unknown>;
  const lifted = { window: g.window, document: g.document };
  delete g.window; delete g.document;
  const withSeed = renderToString(page(badgesSeed(body, ["@ann:site.test"])));
  const without = renderToString(page(null));
  Object.assign(g, lifted);
  assert.equal((withSeed.match(/<img/g) ?? []).length, 2, "both of Ann's badges are in the HTML");
  assert.match(withSeed, /width:calc\(var\(--chat-row-basis, 1\.352rem\) \* 1\.10 \* var\(--chat-badge-scale, 1\) \* 1\.156\)/, "the 74×64 badge reserves its width (explicit: a loading image is otherwise as wide as its name)");
  assert.equal((without.match(/<img/g) ?? []).length, 0, "no seed: no badges until the read (as before)");
});

test("hydration agrees, and the provider's read with the same answer changes nothing (restart: a fresh load does the same)", async () => {
  const body = buildBadgesBody(SNAP as never, { me: null, staff: new Set() });
  const seed = badgesSeed(body, ["@ann:site.test"]);
  const g = globalThis as unknown as Record<string, unknown>;
  const lifted = { window: g.window, document: g.document };
  delete g.window; delete g.document;
  const html = renderToString(page(seed));
  Object.assign(g, lifted);
  const { dom, act } = await import("./testDom.ts");
  const { hydrateRoot } = await import("react-dom/client");
  for (const run of [1, 2]) {
    // The provider's /api/badges read answers with the full map (same badges for Ann), /api/me with nothing.
    (globalThis as unknown as { fetch: unknown }).fetch = async (url: string) => ({
      ok: true, status: 200, headers: new Headers(),
      json: async () => (String(url).includes("/api/badges") ? JSON.parse(JSON.stringify(body)) : {}),
    });
    const shell = dom.window.document.createElement("div");
    shell.innerHTML = html;
    dom.window.document.body.replaceChildren(shell);
    // The server's HTML as this DOM serialises it, so the comparison is about content, not quoting.
    const drawn = shell.innerHTML;
    const errors: unknown[] = [];
    let root: ReturnType<typeof hydrateRoot> | null = null;
    try {
      await act(async () => { root = hydrateRoot(shell, page(seed), { onRecoverableError: (e) => { errors.push(e); } }); });
      assert.deepEqual(errors, [], `run ${run}: hydration reported a mismatch`);
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
      const p = shell.querySelector("p")!;
      assert.equal(p.querySelectorAll("img").length, 2);
      assert.equal(shell.innerHTML.replace(/ /g, ""), drawn.replace(/ /g, ""), `run ${run}: the read landed and the row is exactly what the server drew`);
    } finally {
      // The provider polls every 60 s: unmount or the test process never ends.
      await act(async () => { root?.unmount(); });
    }
  }
});
