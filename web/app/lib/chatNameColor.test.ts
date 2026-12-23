// Whose own name color a platform chat line shows: the admin's choice per platform (Everyone ·
// Subs and members · Nobody; stream.place Everyone or Nobody), read off the line's own sub/member
// flag. A refused name answers null, which the chat paints with the viewer's "Names with no color"
// choice. The site's own lines are not touched by it.
// Run: systemd-run --user --scope -p MemoryMax=6G node --test app/lib/chatNameColor.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { chatNameColor } from "./chatNameColor.ts";
import { NAME_COLOR_SERVER_READER, parseNameColorPolicy } from "./nameColorPolicy.ts";
import { nameColorPolicyAttribute } from "./nameColorPolicyServer.ts";
import { readableColor } from "./colors.ts";

const RED = "#ff3030";
const line = (platform: string, isMember: boolean, usernameColor: string | null = RED) => ({ platform, isMember, usernameColor });

test("unset (everyone): every platform name wears its own color, sub or not, as before", () => {
  for (const p of ["twitch", "kick", "youtube", "streamplace"]) {
    assert.equal(chatNameColor(line(p, false), {}), readableColor(RED), p);
    assert.equal(chatNameColor(line(p, true), {}), readableColor(RED), p);
    assert.equal(chatNameColor(line(p, false, null), {}), null, `${p}: a name with no color still has none`);
  }
});

test("subs: only a line carrying the platform's sub or member flag keeps its color", () => {
  const policy = parseNameColorPolicy(JSON.stringify({ twitch: "subs", kick: "subs", youtube: "subs" }));
  for (const p of ["twitch", "kick", "youtube"]) {
    assert.equal(chatNameColor(line(p, true), policy), readableColor(RED), `${p} subscriber`);
    assert.equal(chatNameColor(line(p, false), policy), null, `${p} non-subscriber: the viewer's fallback paints it`);
  }
  assert.equal(chatNameColor(line("streamplace", false), policy), readableColor(RED), "another platform's choice is its own");
});

test("nobody: no name on that platform keeps its own color; the other platforms are untouched", () => {
  const policy = parseNameColorPolicy(JSON.stringify({ kick: "nobody", streamplace: "nobody" }));
  assert.equal(chatNameColor(line("kick", true), policy), null);
  assert.equal(chatNameColor(line("streamplace", false), policy), null);
  assert.equal(chatNameColor(line("twitch", false), policy), readableColor(RED));
});

test("the site's own lines keep their color or member tint whatever the platforms' choices", () => {
  const policy = parseNameColorPolicy(JSON.stringify({ twitch: "nobody", kick: "nobody", youtube: "nobody", streamplace: "nobody" }));
  assert.equal(chatNameColor(line("native", false), policy), readableColor(RED));
  assert.ok(chatNameColor(line("native", true, null), policy), "a site member's tint");
});

test("the page carries only the choices that differ from everyone, and only known ones", () => {
  const saved: Record<string, string> = { "chat.ownNameColor.twitch": "subs", "chat.ownNameColor.kick": "everyone", "chat.ownNameColor.youtube": "nobody" };
  assert.deepEqual(JSON.parse(nameColorPolicyAttribute((k) => saved[k] ?? null)), { twitch: "subs", youtube: "nobody" });
  assert.equal(nameColorPolicyAttribute(() => null), "{}");
  assert.deepEqual(parseNameColorPolicy('{"twitch":"sometimes","kick":"nobody","tiktok":"nobody"}'), { kick: "nobody" });
  assert.deepEqual(parseNameColorPolicy("not json"), {});
});

test("a row drawn on the server reads the saved choices, so the page arrives already right", () => {
  // The chat page renders its history on the server and hydration keeps that style: the server's
  // own read (put in place by nameColorPolicyServer.ts, imported above) is what decides there.
  assert.equal(typeof document, "undefined", "this runs as the server does");
  const g = globalThis as Record<symbol, (() => string) | undefined>;
  const before = g[NAME_COLOR_SERVER_READER];
  assert.equal(typeof before, "function", "the server module put its reader in place");
  try {
    let saved: Record<string, string> = { "chat.ownNameColor.twitch": "subs" };
    g[NAME_COLOR_SERVER_READER] = () => nameColorPolicyAttribute((k) => saved[k] ?? null);
    assert.equal(chatNameColor(line("twitch", false)), null, "a non-sub's name takes the fallback on the server");
    assert.equal(chatNameColor(line("twitch", true)), readableColor(RED));
    saved = {};
    assert.equal(chatNameColor(line("twitch", false)), readableColor(RED), "a cleared choice shows at the next render");
  } finally {
    g[NAME_COLOR_SERVER_READER] = before;
  }
});
