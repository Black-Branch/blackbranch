// The how-to lives on the wiki: an Admin Panel setup guide (Payments › Connections' Stripe, PayPal
// and donation services among them) shows each step's title, the provider's links and the values to
// paste, and ONE link to its wiki page at its head — no step paragraph, no fold of explanations.
// Devices & Security's one wiki link is here too.
// Run: systemd-run --user --scope -p MemoryMax=8G env -u DATABASE_URL node --test app/features/instance/setupGuideLinks.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "../../lib/testTsx.ts";
const { SetupGuide } = await import("./SetupGuides.tsx");
const { EncryptionGuideLink } = await import("../../components/MatrixSettings/EncryptionGuideLink.tsx");
const { moduleSetupPage, coreSetupPage } = await import("../../lib/setup/setupPages.ts");
const { MODULES, SETUP_CORE } = await import("../../lib/instanceSchema.generated.mjs");

const addr = { origin: "https://example.test", apiOrigin: "https://api.example.test", matrixOrigin: "https://matrix.example.test", serverName: "example.test" };
type RawList = { id: string; steps?: { explain: string }[]; setup?: { explain: string }[] };
const explanations = (id: string) => {
  const l = [...(MODULES as unknown as RawList[]), ...(SETUP_CORE as unknown as RawList[])].find((x) => x.id === id)!;
  return (l.setup ?? l.steps)!.map((s) => s.explain);
};
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#x27;");
const guideLinks = (out: string) => [...out.matchAll(/<a [^>]*data-guide-docs[^>]*>([^<]*)<\/a>/g)];

for (const [list, page, slug] of [
  ["module:stripe", moduleSetupPage("stripe", addr)!, "platforms/stripe"],
  ["module:paypal", moduleSetupPage("paypal", addr)!, "platforms/paypal"],
  ["core:donations", coreSetupPage("donations", addr)!, "platforms/donations"],
  ["core:twitch", coreSetupPage("twitch", addr)!, "platforms/twitch"],
] as const) {
  test(`${list}: the guide shows its steps' titles, links and paste values, one wiki link, and no how-to`, () => {
    const out = renderToStaticMarkup(createElement(SetupGuide, { guide: { list, page, on: true }, keys: [] }));
    assert.ok(page.steps.length >= 1, "vacuity: the guide has steps");
    for (const s of page.steps) {
      assert.ok(out.includes(`>${esc(s.title)}</h3>`), `the title "${s.title}"`);
      for (const l of s.links) assert.ok(out.includes(`href="${esc(l.url)}"`), `the link ${l.url}`);
      for (const p of s.paste) assert.ok(out.includes(esc(p.value)), `the value for ${p.label}`);
    }
    const links = guideLinks(out);
    assert.equal(links.length, 1, "one wiki link for the guide");
    assert.match(links[0]![0], new RegExp(`href="https://blackbranch\\.app/docs/${slug}/"`));
    assert.equal(links[0]![1], `${page.label} setup guide ↗`);
    assert.ok(out.indexOf("data-guide-docs") < out.indexOf("<h3"), "the link heads the guide, above its first step");
    for (const e of explanations(list.split(":")[1]!)) assert.ok(!out.includes(esc(e.slice(0, 40))), `an explanation is still shown: ${e.slice(0, 40)}`);
    assert.doesNotMatch(out, /How, step by step|Which (value|key) goes where|Test keys or live keys|Sandbox or live/);
  });
}

test("Stripe's keys step keeps its one warning: the full secret key can do anything on the account", () => {
  const out = renderToStaticMarkup(createElement(SetupGuide, { guide: { list: "module:stripe", page: moduleSetupPage("stripe", addr)!, on: true }, keys: [] }));
  assert.equal((out.match(/data-step-warning/g) ?? []).length, 1);
  assert.match(out, /Never paste the full secret key \(sk_…\)/);
});

test("every Admin Panel guide: its only wiki link is the guide's own, at its head — no step links the wiki", async () => {
  const { SETUP_GUIDES } = await import("../../lib/setup/setupGuideMap.ts");
  const { DOCTOR } = await import("../../lib/doctor.generated.mjs");
  let drawn = 0;
  for (const g of SETUP_GUIDES) {
    const [kind, id] = g.list.split(":") as [string, string];
    const page = kind === "module" ? moduleSetupPage(id, addr, { ownerPlugin: true }) : coreSetupPage(id, addr);
    assert.ok(page, `${g.list}: a guide the Admin Panel places has a page`);
    const out = renderToStaticMarkup(createElement(SetupGuide, { guide: { list: g.list, page, on: true }, keys: [] }));
    const hrefs = [...out.matchAll(/<a ([^>]*)>/g)].map((m) => ({ own: m[1]!.includes("data-guide-docs"), href: /href="([^"]*)"/.exec(m[1]!)?.[1] ?? "" }));
    assert.equal(hrefs.filter((h) => h.own).length, 1, `${g.list}: one guide link`);
    for (const h of hrefs.filter((x) => !x.own)) assert.ok(!h.href.startsWith(DOCTOR.HELP.docs), `${g.list}: a step links the wiki (${h.href})`);
    drawn++;
  }
  assert.ok(drawn >= 10, `vacuity: ${drawn} guides drawn`);
});

test("Stream › Webhooks draws no setup guide: the switch and the endpoints panel are the page", async () => {
  const { guidesFor } = await import("./adminLayout.ts");
  const { default: SetupGuides } = await import("./SetupGuides.tsx");
  assert.deepEqual(guidesFor("webhooks"), []);
  assert.equal(moduleSetupPage("webhooks", addr, { ownerPlugin: true }), null);
  assert.equal(renderToStaticMarkup(createElement(SetupGuides, { guides: [{ list: "module:webhooks", page: null, on: true }], keys: [] })), "", "no empty guide shell");
  assert.ok(guidesFor("obs").length === 1, "vacuity: another Stream place still has its guide");
});

test("Devices & Security: one link to the viewers' encryption page, in a new tab", () => {
  const out = renderToStaticMarkup(createElement(EncryptionGuideLink));
  assert.match(out, /<a href="https:\/\/blackbranch\.app\/docs\/viewers\/encryption-keys\/" target="_blank" rel="noopener noreferrer"[^>]*>Encryption and your recovery key ↗<\/a>/);
});
