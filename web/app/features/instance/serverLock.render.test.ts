// A value the server's own environment sets is LOCKED (task 101): the row shows its value with a lock
// mark, the same on every card, no control to change it, no yellow sentence — and the save is refused
// on the server too (the owner saved a Patreon token three times that the server's own file then
// overrode). Before: an amber "Set on the server for … — a saved value takes effect there only once
// that server setting is removed." under a live box.
// Run: systemd-run --user --scope -p MemoryMax=4G node --test app/features/instance/serverLock.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as childProcess from "node:child_process";
import { join } from "node:path";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
import { stripComments } from "../../lib/testSource.ts";
import { lockedByServer, lockedValue, lockedInWeb, LOCKED_ERROR } from "../../lib/serverLock.ts";
import { instanceEntry } from "../../lib/instanceSchema.generated.mjs";
const { default: KeyCards } = await import("./KeyCards.tsx");
const { createRoot } = await import("react-dom/client");

type Pkg = "web" | "stream-api" | "stream-ingest";
const pkg = (p: Pkg, display: unknown, env = false) => ({ package: p, known: true, source: env ? "env" : "database", envName: env ? "SOME_ENV" : null, display, error: null, envOverrides: env });
const key = (over: Record<string, unknown>) => ({
  key: "x", label: "X", description: "A sentence about it. And another one.", tier: "instance", kind: "string", secret: false, reload: "live", module: "core",
  defaultValue: null, testable: false, envNames: ["SOME_ENV"], hostApplied: false, stored: null, tests: [], disagree: false,
  packages: [pkg("web", null)], ...over,
});

test("locked: any service that reads it takes it from its own environment", () => {
  assert.equal(lockedByServer({ packages: [pkg("web", "a", true)] }), true);
  assert.equal(lockedByServer({ packages: [pkg("web", "a"), pkg("stream-api", "a", true)] }), true, "one service is enough: a save there would be ignored");
  assert.equal(lockedByServer({ packages: [pkg("web", "a"), pkg("stream-api", "a")] }), false);
  assert.equal(lockedByServer({ packages: [] }), false);
});

test("the writers' refusal is one short line", () => {
  assert.match(LOCKED_ERROR, /^Locked/);
  assert.ok(LOCKED_ERROR.split(/\s+/).length <= 6, `one short line: ${LOCKED_ERROR}`);
  // stream-api's writer says the same words (instance-config.js).
  const api = readFileSync(join(import.meta.dirname, "..", "..", "..", "..", "stream-api", "instance-config.js"), "utf8");
  assert.ok(api.includes(`const LOCKED_ERROR = '${LOCKED_ERROR}';`), "stream-api's LOCKED_ERROR matches");
});

test("a locked row's value is the one in force where the environment sets it", () => {
  assert.equal(lockedValue({ packages: [pkg("web", "saved-here"), pkg("stream-api", "from-env", true)] }), "from-env",
    "not the website's saved value: stream-api's environment is what runs there");
  assert.equal(lockedValue({ packages: [pkg("web", "web-env", true), pkg("stream-api", "api-env", true)] }), "web-env");
  assert.equal(lockedValue({ packages: [pkg("web", "a")] }), null, "not locked: no locked value");
});

test("web's writer: locked when web's own environment sets one of web's keys; never a key no environment can set", () => {
  const fromEnv = (k: string) => ({ source: k === "patreon.creatorRefreshToken" || k === "ai.connection.box.apiKey" || k === "site.origin" ? "env" : "database" });
  assert.equal(lockedInWeb(instanceEntry("patreon.creatorRefreshToken")!, fromEnv), true, "the owner's Patreon token: set on the server, refused");
  assert.equal(lockedInWeb(instanceEntry("streamer.displayName")!, fromEnv), false, "a saved value, free to change");
  assert.equal(lockedInWeb(instanceEntry("ai.connection.box.apiKey")!, fromEnv), false, "a pattern key names no environment variable");
  assert.equal(lockedInWeb(instanceEntry("site.origin")!, fromEnv), false, "install-tier: refused as such, not as locked");
  assert.equal(lockedInWeb(instanceEntry("kofi.verificationToken")!, () => ({ source: "env" })), false, "not one of web's keys: stream-api's writer decides");
});

const KEYS = [
  key({ key: "patreon.creatorRefreshToken", label: "Creator refresh token", kind: "secret", secret: true,
    packages: [pkg("web", "…abcd", true)] }),
  key({ key: "modules.webhooks", label: "Webhooks", kind: "bool", packages: [pkg("web", true), pkg("stream-api", true, true)] }),
  key({ key: "streamer.displayName", label: "Streamer name", packages: [pkg("web", "Casey")] }),
  key({ key: "site.origin", label: "Site address", tier: "install", packages: [pkg("web", "https://site.test", true)] }),
  // Locked in stream-api only, with a saved value under it that web still reads: the row shows
  // stream-api's value, says the services differ, and offers to clear the saved one.
  key({ key: "bot.matrixId", label: "Bot account", stored: { display: "@old:site.test", updatedBy: "@a:site.test", updatedAt: "2026-11-01T00:00:00Z" }, disagree: true,
    packages: [pkg("web", "@old:site.test"), pkg("stream-api", "@bot:site.test", true)] }),
  // Second review, item 3: locked in ONE service, the saved value in force in the other, equal values
  // (no "differs" mark): clearing it would change the website's channel, so no Clear saved.
  key({ key: "platform.twitch.channel", label: "Twitch channel", stored: { display: "casey", updatedBy: "@a:site.test", updatedAt: "2026-11-01T00:00:00Z" },
    packages: [pkg("web", "casey"), pkg("stream-ingest", "casey", true)] }),
  // Second review, item 1: inside stream-api's grace window, a key stream-ingest has not reported.
  key({ key: "anthropic.apiKey", label: "Anthropic key", kind: "secret", secret: true, notYet: true,
    packages: [pkg("stream-api", null), { ...pkg("stream-ingest", null), known: false }] }),
  // A switch locked off by the environment while the saved value says on.
  key({ key: "modules.obs", label: "OBS", kind: "bool", stored: { display: true, updatedBy: "@a:site.test", updatedAt: "2026-11-01T00:00:00Z" },
    packages: [pkg("stream-api", false, true)] }),
];
const GROUPS = [{ id: "card", section: "site", sub: "general", title: "Card", keys: KEYS.map((k) => k.key) }];

async function mount() {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => {
    root.render(React.createElement(KeyCards as never, { view: { processes: [], keys: KEYS, botName: null, botSpeakOn: null, canRestart: true, bundle: true, render: null }, groups: GROUPS, onChanged: () => {}, note: () => {} }));
  });
  return { el, unmount: () => act(async () => { root.unmount(); el.remove(); }) };
}
const rowOf = (el: Element, k: string) => el.querySelector(`[data-key="${k}"]`)!;

test("a server-set value shows locked: its value and a lock mark, no box, no switch, no sentence", async () => {
  const { el, unmount } = await mount();
  try {
    for (const k of ["patreon.creatorRefreshToken", "modules.webhooks"]) {
      const row = rowOf(el, k);
      assert.ok(row, `${k} is shown`);
      assert.equal(row.querySelectorAll("input, select, textarea, [role=switch]").length, 0, `${k}: nothing to change`);
      assert.ok(row.querySelector("[data-locked-mark]"), `${k}: the lock mark`);
      assert.ok(row.closest("[data-locked-list]"), `${k}: in the card's locked list, like every locked value`);
    }
    const value = (k: string) => rowOf(el, k).querySelector("[data-locked-value]")?.textContent?.trim();
    assert.equal(value("patreon.creatorRefreshToken"), "…abcd", "its value is shown");
    assert.equal(value("modules.webhooks"), "On", "a switch reads On or Off, as the switch does");
    // The install value wears the same mark (one look for every locked value).
    assert.ok(rowOf(el, "site.origin").querySelector("[data-locked-mark]"));
    // The editable row is unchanged: its box is there.
    assert.ok(rowOf(el, "streamer.displayName").querySelector("input"));
    // No paragraph, no colored alarm, no "?" anywhere on the card.
    const text = el.textContent ?? "";
    assert.doesNotMatch(text, /Set on the server/);
    assert.doesNotMatch(text, /takes effect there only/);
    assert.equal(el.querySelectorAll("[data-help-button]").length, 0);
    // No colored alarm for being locked (the one amber mark is the services-differ state, below).
    assert.equal([...el.querySelectorAll(".text-amber-300")].filter((x) => !x.querySelector("[data-disagree]")).length, 0);
  } finally { await unmount(); }
});

test("a locked row shows the value in force, not a saved value hidden under it, and says when services differ", async () => {
  const { el, unmount } = await mount();
  try {
    const value = (k: string) => rowOf(el, k).querySelector("[data-locked-value] > span:not([data-locked-mark])")?.textContent?.trim();
    assert.equal(value("bot.matrixId"), "@bot:site.test", "stream-api's environment value, not web's saved one");
    assert.equal(value("modules.obs"), "Off", "the environment's off, not the saved on");
    assert.ok(rowOf(el, "bot.matrixId").querySelector("[data-disagree]"), "not the same everywhere: the mark stays on a locked row");
    assert.ok((rowOf(el, "patreon.creatorRefreshToken").querySelector("[data-disagree]")) === null);
  } finally { await unmount(); }
});

test("a saved value under the lock can be cleared: one control, only when one exists", async () => {
  const { el, unmount } = await mount();
  const calls: { url: string; method: string }[] = [];
  const g = globalThis as unknown as { fetch: typeof fetch };
  const realFetch = g.fetch;
  g.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: String(init?.method ?? "GET") });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    // Re-pinned by the second review (item 3): Clear saved only where the saved value is in force
    // NOWHERE — every service that reads the key takes it from its environment.
    assert.ok(rowOf(el, "modules.obs").querySelector("[data-clear-under-lock]"), "modules.obs: its one service takes it from its environment");
    for (const k of ["bot.matrixId", "platform.twitch.channel"]) {
      assert.ok(rowOf(el, k).querySelector("[data-locked-mark]"), `${k}: locked`);
      assert.ok((rowOf(el, k).querySelector("[data-clear-under-lock]")) === null, `${k}: the website still reads the saved value, so clearing it would change the website`);
    }
    for (const k of ["patreon.creatorRefreshToken", "modules.webhooks", "site.origin"]) {
      assert.ok((rowOf(el, k).querySelector("[data-clear-under-lock]")) === null, `${k}: nothing saved under it, nothing to clear`);
    }
    const b = rowOf(el, "modules.obs").querySelector<HTMLButtonElement>("[data-clear-under-lock]")!;
    assert.equal(b.getAttribute("aria-label"), "Clear saved OBS");
    await act(async () => { b.click(); });
    assert.deepEqual(calls, [{ url: `/api/admin/instance/${encodeURIComponent("modules.obs")}`, method: "DELETE" }], "the DELETE the route already has");
  } finally { g.fetch = realFetch; await unmount(); }
});

test("inside the grace window, a key stream-ingest has not reported shows Can't change yet, and no control that could only fail", async () => {
  const { el, unmount } = await mount();
  try {
    const row = rowOf(el, "anthropic.apiKey");
    assert.ok(row, "shown");
    assert.equal(row.querySelector("[data-not-yet]")?.textContent, "Can't change yet");
    assert.equal(row.querySelectorAll("input, select, textarea, [role=switch]").length, 0, "nothing to type into");
    assert.equal(row.querySelectorAll("p").length, 0, "a state, not a sentence");
    assert.ok((rowOf(el, "streamer.displayName").querySelector("[data-not-yet]")) === null);
  } finally { await unmount(); }
});

test("every web path that saves a setting goes through the writer that refuses a locked key (wiring)", () => {
  const read = (...p: string[]) => stripComments(readFileSync(join(import.meta.dirname, "..", "..", ...p), "utf8"));
  const server = read("lib", "instanceAdminServer.ts");
  const writer = server.slice(server.indexOf("export async function writeInstanceValue"), server.indexOf("export function webLockRefusal"));
  const lockAt = writer.indexOf("webLockRefusal(key)");
  assert.ok(lockAt > 0, "writeInstanceValue asks web's own environment");
  assert.ok(lockAt < writer.indexOf("forward("), "before it forwards the write");
  // The PUT route asks first too: Post as ends a kept session before it saves.
  const route = read("api", "admin", "instance", "[key]", "route.ts");
  const put = route.slice(route.indexOf("export async function PUT"), route.indexOf("export async function DELETE"));
  assert.ok(put.indexOf("webLockRefusal(name)") > 0 && put.indexOf("webLockRefusal(name)") < put.indexOf("announceAsEdit("));
  assert.equal(put.indexOf("loadInstanceView("), -1, "no whole panel view per save");
  // No other web file reaches stream-api's /config writer itself.
  const hits = childProcess.execFileSync("git", ["grep", "-l", "-E", "streamApiFetch\\([`\"]/config/", "--", "app", ":!*.test.ts"], { cwd: join(import.meta.dirname, "..", "..", ".."), encoding: "utf8" })
    .split("\n").filter(Boolean).sort();
  assert.deepEqual(hits, ["app/lib/doctor/doctorFacts.ts", "app/lib/instanceAdminServer.ts", "app/lib/instanceConfigServer.ts", "app/lib/twitchBot.ts"],
    "only the writer forwards writes (the doctor runs a check, the bot's Twitch account only asks for a reload, the others read)");
  // The side-effect writers say a locked value plainly: the setup pages and the derived ids.
  // Re-pinned by the third review (item 2): the setup pages say every refusal through saveRefusalWords.
  assert.match(read("lib", "setup", "setupServer.ts"), /if \(r\.status !== 200\) throw new SaidError\(saveRefusalWords\(/);
  assert.match(read("lib", "setup", "setupWrites.ts"), /return `\$\{label\} is set on the server and was not changed\.`;/);
  assert.match(server, /locked\(w\) \? "found, but it is set on the server and was not changed"/);
});
