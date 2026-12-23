// Guards for the shared broadcast WebSocket. One connection per page,
// ref-counted, fanned out — otherwise a live mobile viewer holds THREE
// sockets to the same endpoint, each parsing every frame.
//
// Run: node --test app/lib/wsSocketShare.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./testSource.ts";

const APP = join(process.cwd(), "app");

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name)) yield p;
  }
}

test("exactly three files construct a WebSocket: the shared client hook, the server-side eventsub and the rig page", () => {
  // The whole point of the shared connection is that no OTHER client code
  // opens its own socket to the BROADCAST feed. twitchEventSub.ts is server-side
  // (its sessions start from instrumentation.ts) and out of scope. RigOverlay.tsx opens a
  // different socket — /rig, keyed, two-way, one per OBS browser source — and
  // never the broadcast feed.
  const files: string[] = [];
  for (const p of walk(APP)) {
    if (stripComments(readFileSync(p, "utf8")).includes("new WebSocket(")) files.push(p.slice(APP.length + 1));
  }
  assert.deepEqual(files.sort(), ["components/RigOverlay.tsx", "lib/twitchEventSub.ts", "lib/useChatSocket.ts"],
    "a new WebSocket() constructor appeared outside useChatSocket — client code " +
    "must subscribe to the shared connection, not open its own socket");
});

// A component mounted more than once (a chat row, a list item) must never open its own
// `useChatSocket` subscription: every mount would receive every frame type. Pinned by
// enumerating every DIRECT `useChatSocket(` caller by name, so a new one is a named diff here.
test("useChatSocket is called directly only by page-scoped hooks — never by a per-row component", () => {
  const callers: string[] = [];
  for (const p of walk(APP)) {
    if (/\buseChatSocket\(/.test(stripComments(readFileSync(p, "utf8")))) {
      callers.push(p.slice(APP.length + 1));
    }
  }
  // Vacuity anchors — this assertion is otherwise NEGATIVE ("no per-row
  // caller"), and a negative assertion goes green over a broken/empty scan
  // (feedback: "a truncated scan is vacuous only if the assertion is
  // negative"). Prove the scan actually walked real files and found the one
  // caller that must always be there (the hook's own definition, which
  // matches the same `useChatSocket(` substring in its signature).
  assert.ok(callers.length > 0, "vacuity anchor: the scan found NO useChatSocket callers at all — broken scan");
  assert.ok(callers.includes("lib/useChatSocket.ts"),
    "vacuity anchor: useChatSocket's own definition is missing from the scan");

  assert.deepEqual(
    callers.sort(),
    [
      "features/chat/ChatOverlay.tsx",
      // One mounted section (the mod panel's place, or its pop-out); its frames feed "Follow new
      // messages" only while that switch is on.
      "features/moderation/sections/ChatHistorySection.tsx",
      "features/player/Captions.tsx", // useCaptionsFeed, called ONCE, from StreamView; the overlays read its store
      "lib/useChatMessages.ts",
      "lib/useChatSocket.ts", // the definition itself, not a call site
      "lib/useLiveFavicon.ts", // called ONCE, from LiveFavicon in the root layout (liveFavicon.render.test.ts pins that)
      "lib/usePlatformStates.ts", // called ONCE, from StreamView (livePlatforms.test.ts pins that)
      "lib/useSponsorState.ts", // called ONLY from CreditOverlay (the test below pins that)
      "lib/useStreamTimer.ts",
      "lib/useUserLiveMessages.ts",
    ],
    "a new (or moved) direct useChatSocket() caller appeared — if it is a " +
    "component mounted more than once (a per-row leaf, a list item, …), hoist " +
    "the subscription into a Provider (BadgesContext.tsx is the " +
    "reference shape) instead of subscribing per mount"
  );
});

// The same for the sponsor pool's wrapper hook, whose call sites carry no `useChatSocket(`
// substring for the scan above to find.
test("useSponsorState is called directly only by the credit overlay, mounted once per page", () => {
  const callers: string[] = [];
  for (const p of walk(APP)) {
    if (/\buseSponsorState\(/.test(stripComments(readFileSync(p, "utf8")))) {
      callers.push(p.slice(APP.length + 1));
    }
  }
  // Vacuity anchors, same reasoning as the useChatSocket scan above: this
  // assertion is otherwise NEGATIVE, and a negative assertion goes green over
  // a broken/empty scan.
  assert.ok(callers.length > 0, "vacuity anchor: the scan found NO useSponsorState callers at all — broken scan");
  assert.ok(callers.includes("lib/useSponsorState.ts"),
    "vacuity anchor: useSponsorState's own definition is missing from the scan");

  assert.deepEqual(
    callers.sort(),
    [
      "components/CreditOverlay.tsx", // the credit line, mounted once on its overlay page
      "lib/useSponsorState.ts",       // the definition itself, not a call site
    ],
    "a new (or moved) direct useSponsorState() caller appeared — a component mounted " +
    "more than once must read the pool from a Provider, never call the hook itself"
  );
});

test("the shared connection keeps its documented semantics", () => {
  const src = stripComments(readFileSync(join(APP, "lib", "useChatSocket.ts"), "utf8"));
  assert.match(src, /if \(c\.open\) sub\.onOpen\?\.\(\);/,
    "the synthetic onOpen for late subscribers is gone — a consumer mounting " +
    "after connect (a gated `live &&` subscriber, e.g.) would never see connected=true");
  assert.match(src, /if \(c\.subs\.size === 0 && conn === c\) \{\n\s*conn = null;/,
    "last-unsubscriber teardown lost its conn-clear-first ordering — onclose " +
    "would schedule a reconnect for a connection nobody holds");
  assert.match(src, /for \(const s of Array\.from\(c\.subs\)\) \{\n\s*try \{\n\s*s\.onEvent\(data\);\n\s*\} catch \{\}/,
    "per-subscriber try/catch around fan-out is gone — one throwing handler " +
    "starves every other consumer of the frame");
});
