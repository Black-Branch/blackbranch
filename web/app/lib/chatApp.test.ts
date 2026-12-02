// The pop-out chat (/chat) installs as an app of its own, beside the site's (ROADMAP 37).
//
// A browser keys an installed app by its manifest `id`; two manifests on one origin with different
// ids are two apps. Before this, /chat linked the site's manifest (id "/"), so installing from the
// chat window installed the SITE, and opened at "/". These pin: /chat links its own manifest with
// its own id, name and icons, launching at /chat; the site's manifest is exactly as it was; the
// icons are drawn for real (PNG, the right size, not the site's own bytes).
//
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/lib/chatApp.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

process.env.INSTALL_VALUES = JSON.stringify({ "site.name": "Example Stream", "site.origin": "https://example.tv" });
import "./testTsx.ts";

const webRoot = join(fileURLToPath(new URL(".", import.meta.url)), "../..");
const { chatAppManifest, CHAT_APP_MANIFEST, CHAT_APP_SCOPE, CHAT_APP_ICONS, chatAppIconUrl } = await import("./chatApp.ts");
const siteManifest = (await import("../manifest.ts")).default;
const { GET: manifestRoute } = await import("../chat/app.webmanifest/route.ts");
const { GET: iconRoute } = await import("../chat/app-icon/[kind]/route.ts");
const { generateMetadata: chatMetadata } = await import("../chat/page.tsx");

const BASE = "https://example.tv/chat/app.webmanifest";
const at = (u: unknown, base = BASE) => new URL(String(u), base).href;
/** The manifest spec's "within scope": same origin, and the path starts with the scope's path. */
const within = (url: string, scope: string) => new URL(url).origin === new URL(scope).origin && new URL(url).pathname.startsWith(new URL(scope).pathname);

test("the chat app's manifest: its own id, launching at /chat, in a scope that holds it", () => {
  const m = chatAppManifest();
  assert.equal(at(m.id), "https://example.tv/chat");
  assert.equal(at(m.start_url), "https://example.tv/chat");
  assert.equal(at(m.scope), "https://example.tv/chat");
  assert.ok(within(at(m.start_url), at(m.scope)), "a start_url outside the scope makes the browser drop the scope");
  assert.equal(m.display, "standalone", "no browser bars");
  assert.notEqual(at(m.id), at(siteManifest().id, "https://example.tv/manifest.webmanifest"), "the same id is the same app — one would replace the other");
});

test("its name is this install's site name and \"Chat\" — no install's literal; the short name follows the site's", () => {
  assert.equal(chatAppManifest().name, "Example Stream Chat");
  assert.equal(chatAppManifest().short_name, "Example Stream Chat");
  const before = process.env.INSTALL_VALUES;
  process.env.INSTALL_VALUES = JSON.stringify({ "site.name": "Other Place", "site.shortName": "Other" });
  try {
    assert.equal(chatAppManifest().name, "Other Place Chat");
    assert.equal(chatAppManifest().short_name, "Other Chat");
  } finally { process.env.INSTALL_VALUES = before; }
});

test("RESTART: the manifest is made per request, so a site renamed in settings reaches it at the next restart", async () => {
  const first = await (manifestRoute() as Response).json() as { name: string };
  const before = process.env.INSTALL_VALUES;
  process.env.INSTALL_VALUES = JSON.stringify({ "site.name": "Renamed" });
  try {
    const second = await (manifestRoute() as Response).json() as { name: string };
    assert.deepEqual([first.name, second.name], ["Example Stream Chat", "Renamed Chat"]);
  } finally { process.env.INSTALL_VALUES = before; }
  const src = readFileSync(join(webRoot, "app/chat/app.webmanifest/route.ts"), "utf8");
  assert.match(src, /export const dynamic = "force-dynamic";/, "a prerendered manifest would carry the build's values");
});

test("the manifest route answers as a manifest", async () => {
  const res = manifestRoute() as Response;
  assert.equal(res.headers.get("content-type"), "application/manifest+json");
  assert.deepEqual(await res.json(), JSON.parse(JSON.stringify(chatAppManifest())));
});

test("the icons Chromium needs to offer an install: 192, 512 and a maskable one, all the chat app's own", () => {
  const icons = chatAppManifest().icons as { src: string; sizes: string; purpose?: string }[];
  assert.ok(icons.some((i) => i.sizes === "192x192"));
  assert.ok(icons.some((i) => i.sizes === "512x512" && !i.purpose));
  assert.ok(icons.some((i) => i.purpose === "maskable"));
  const site = new Set((siteManifest().icons ?? []).map((i) => i.src));
  for (const i of icons) {
    assert.ok(i.src.startsWith(`${CHAT_APP_SCOPE}/app-icon/`), i.src);
    assert.ok(!site.has(i.src), "the site's icon file would make the two apps look the same");
  }
});

const png = (b: Uint8Array) => ({
  sig: Buffer.from(b.subarray(0, 8)).toString("hex"),
  w: Buffer.from(b).readUInt32BE(16), h: Buffer.from(b).readUInt32BE(20),
});
const call = (kind: string) => iconRoute(new Request(`https://example.tv/chat/app-icon/${kind}`), { params: Promise.resolve({ kind }) });

test("each icon is drawn for real: a PNG of its size, not the site icon's own bytes", async () => {
  const sizes = { "192": 192, "512": 512, maskable: 512, apple: 180 } as const;
  const siteBytes = readFileSync(join(webRoot, "public/brand/icon-512.png"));
  for (const kind of CHAT_APP_ICONS) {
    const res = await call(kind);
    assert.equal(res.status, 200, kind);
    assert.equal(res.headers.get("content-type"), "image/png");
    const b = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual(png(b), { sig: "89504e470d0a1a0a", w: sizes[kind], h: sizes[kind] }, kind);
    assert.ok(!siteBytes.equals(Buffer.from(b)), `${kind} is the site's own icon`);
  }
  assert.equal((await call("../../etc/passwd")).status, 404);
  assert.equal((await call("1024")).status, 404);
});

test("RETRY: the same icon asked twice draws the same bytes (a browser's update check sees no change)", async () => {
  const a = Buffer.from(await (await call("192")).arrayBuffer());
  const b = Buffer.from(await (await call("192")).arrayBuffer());
  assert.ok(a.equals(b));
});

test("/chat links the chat app's manifest, and iPhone's home-screen icon and name, in place of the site's", () => {
  const md = chatMetadata();
  assert.equal(md.manifest, CHAT_APP_MANIFEST);
  assert.deepEqual(md.appleWebApp, { capable: true, title: "Example Stream Chat", statusBarStyle: "black-translucent" });
  assert.equal((md.icons as { apple: string }).apple, chatAppIconUrl("apple"));
  assert.ok(((md.icons as { icon: unknown[] }).icon).length > 0, "the tab keeps the site's icon");
});

test("the site's own manifest is unchanged: id \"/\", launching at \"/\", no narrowed scope", () => {
  const m = siteManifest();
  assert.equal(m.id, "/");
  assert.equal(m.start_url, "/");
  assert.equal(m.scope, undefined, "the site's app keeps every page it had (its scope defaults to \"/\")");
  assert.equal(m.name, "Example Stream");
});

test("the root layout links no manifest of its own (Next links app/manifest.ts, which /chat overrides)", () => {
  const src = readFileSync(join(webRoot, "app/layout.tsx"), "utf8");
  assert.doesNotMatch(src, /\bmanifest:\s/, "a manifest in the root's metadata would be the one /chat inherits too");
  // The read is whole: the file ends with the root layout's closing.
  assert.match(src.slice(-200), /<\/html>\s*\);\s*}\s*$/, "app/layout.tsx did not end as expected — the scan above is vacuous");
});
