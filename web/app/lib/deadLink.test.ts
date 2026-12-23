// A linked account whose platform stopped honouring the link (task 83, read on prod
// 2026-11-17: a Kick link refused since 10-21 and a Twitch link since 11-13 were still
// aimed at on every line, each answering `not_linked`), and YouTube's own "you may not
// post in this chat" (25 answers, every one `youtube.liveChat` / `forbidden`, on links
// that all hold the `youtube` scope).
//
// What the sender used to see: "Posted here — your Kick account isn't linked." (false:
// it is linked) at most every 3 minutes all night, a ⊘ on every line, no button; and
// for YouTube the platform's raw sentence the same way. What they see now: ONE note per
// session in words, a Reconnect button to Linked accounts for the dead link, and the
// platform left out of later sends (nothing marked, nothing nagged).
//
// Run: node --test app/lib/deadLink.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mountHook } from "./testDom.ts";
import { stripComments } from "./testSource.ts";

await import("./testTsx.ts");
const {
  deliveryFailureKind, describeDelivery, youtubeErrorOutcome, noTokenFailure, NEEDS_RECONNECT, NO_CHAT_PERMISSION,
} = await import("./sendDelivery.ts");
const { refusalNoteForms, refusalState, OPEN_LINKED_ACCOUNTS_EVENT } = await import("./crossPostCopy.ts");
const { recordFailures, skippedPlatforms, recordDelivered, useRefusalNote, useSkippedPlatforms, resetRefusals, refusalAction } = await import("./platformRefusals.ts");
const { useUserMenuEvents } = await import("./useUserMenuEvents.ts");
const { dom } = await import("./testDom.ts");
const { useSendChatMessage } = await import("./useSendChatMessage.ts");
const { useUndelivered } = await import("./undeliveredLines.ts");

test.beforeEach(() => resetRefusals());

// The body prod logged 25 times (11-10 → 11-17): Google's shape, no person in it.
const YT_FORBIDDEN = JSON.stringify({ error: { code: 403, message: "The message could not be created because of insufficient permissions.",
  errors: [{ message: "The message could not be created because of insufficient permissions.", domain: "youtube.liveChat", reason: "forbidden" }] } });
const dead = { platform: "twitch", error: NEEDS_RECONNECT };

test("a link the platform refused answers needs_reconnect, not not_linked; no link at all is still not_linked", () => {
  assert.deepEqual(noTokenFailure({ refreshFailed: true }), { error: NEEDS_RECONNECT });
  assert.deepEqual(noTokenFailure({ refreshFailed: false }), { error: "not_linked" });
  assert.deepEqual(noTokenFailure(undefined), { error: "not_linked" });
});

test("a dead link is PERSISTENT: explained once, skipped — never a transient note every 3 minutes", () => {
  assert.equal(deliveryFailureKind(dead), "persistent");
});

test("YouTube's liveChat 'forbidden' is a standing refusal of THIS account in the chat — persistent, not a missing scope", () => {
  const out = youtubeErrorOutcome(403, YT_FORBIDDEN);
  assert.deepEqual(out, { error: "refused", reason: NO_CHAT_PERMISSION });
  assert.equal(deliveryFailureKind({ platform: "youtube", ...out }), "persistent");
  // The real missing-scope answer still says re-link (the consent box unticked).
  const scope = JSON.stringify({ error: { code: 403, status: "PERMISSION_DENIED", details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }], errors: [{ reason: "insufficientPermissions" }] } });
  assert.deepEqual(youtubeErrorOutcome(403, scope), { error: "missing_scope" });
  // Other liveChat 403s keep YouTube's own words (chat disabled / ended are not about the sender).
  const ended = JSON.stringify({ error: { errors: [{ domain: "youtube.liveChat", reason: "liveChatEnded", message: "The live chat is no longer live." }] } });
  assert.notDeepEqual(youtubeErrorOutcome(403, ended), { error: "refused", reason: NO_CHAT_PERMISSION });
});

test("the words: the dead link names the platform and the fix; YouTube's says it is that account in that chat", () => {
  const [long, ...short] = refusalNoteForms("kick", NEEDS_RECONNECT);
  assert.equal(long, "Your Kick link stopped working — reconnect it to post there again.");
  assert.ok(short.length >= 1 && short.every((s) => s.length < long.length), "shorter forms for a phone, longest first");
  assert.doesNotMatch([long, ...short].join(" "), /isn't linked/);
  const [yt] = refusalNoteForms("youtube", NO_CHAT_PERMISSION);
  assert.equal(yt, "YouTube won't let your account post in this chat, so your messages post here only. Change Send to to stop trying YouTube.");
  assert.doesNotMatch(yt, /reconnect|re-link/i, "relinking would not fix it — the scope is already granted");
  assert.equal(refusalState(NEEDS_RECONNECT), "reconnect needed");
  assert.equal(refusalState(NO_CHAT_PERMISSION), "no permission");
  // Where it is still a clause (a single destination's 409 with nothing posted), it is true too.
  assert.equal(describeDelivery({ posted: true, failed: [dead] }), "Posted here — your Twitch link stopped working (reconnect it in Settings → Linked accounts).");
});

test("the store: one note with a Reconnect button to Linked accounts, the platform skipped; a landed copy clears it", async () => {
  const v = await mountHook(() => ({ note: useRefusalNote(), skips: useSkippedPlatforms() }));
  await v.act(() => { recordFailures([dead], 1_000); });
  const note = v.current.note!;
  assert.equal(note.kind, "persistent");
  assert.equal(note.text, "Your Twitch link stopped working — reconnect it to post there again.");
  assert.deepEqual(note.action, { label: "Reconnect Twitch", event: OPEN_LINKED_ACCOUNTS_EVENT });
  assert.equal(OPEN_LINKED_ACCOUNTS_EVENT, "bb:open-linked-accounts", "the hub's own event (useUserMenuEvents.ts)");
  assert.deepEqual(skippedPlatforms(1_000), ["twitch"]);
  // SendToButton shows `refusalState(skips.get(p))` beside the name: "Twitch: reconnect needed".
  assert.equal(refusalState(v.current.skips.get("twitch")!), "reconnect needed");
  const { marked } = recordFailures([dead], 2_000);
  assert.deepEqual(marked, [], "no ⊘ on the line");
  assert.equal(v.current.note?.id, note.id, "no second note");
  // After reconnecting, the next copy lands: skip, note and mark are gone.
  await v.act(() => { recordDelivered(["twitch"]); });
  assert.equal(v.current.note, null);
  assert.deepEqual(skippedPlatforms(3_000), []);
  // YouTube's refusal: the same once-per-session treatment, and no Reconnect (it would not help).
  await v.act(() => { recordFailures([{ platform: "youtube", error: "refused", reason: NO_CHAT_PERMISSION }], 4_000); });
  // Read through a function: the earlier `assert.equal(note, null)` narrowed the property for good.
  const noteNow = () => v.current.note;
  assert.equal(noteNow()?.action, undefined);
  assert.deepEqual(skippedPlatforms(4_000), ["youtube"]);
  await v.unmount();
});

test("Reconnect opens Linked accounts IN PLACE through the user-menu hub: no navigation, no address, no re-pick", async () => {
  // A mounted hub, as the UserMenu beside the composer mounts it.
  let opened = 0;
  const hub = await mountHook(() => useUserMenuEvents({ onLinkedAccounts: () => { opened++; } }));
  recordFailures([dead], 1_000);
  const before = dom.window.location.href;
  const v = await mountHook(() => useRefusalNote());
  const action = refusalAction(v.current!.action!, "twitch");
  assert.equal(action.href, undefined, "a button, not a link: nothing opens a tab or leaves the page");
  await v.act(() => { action.onClick(); });
  assert.equal(opened, 1, "the card opened at Linked accounts, once");
  assert.equal(dom.window.location.href, before, "the address is untouched — no param left behind");
  assert.deepEqual(skippedPlatforms(2_000), ["twitch"], "not re-picked: the dead link is not tried again before reconnecting");
  // Follow keeps its link and its re-pick.
  const follow = refusalAction({ label: "Follow", href: "https://kick.com/x" }, "kick");
  assert.equal(follow.href, "https://kick.com/x");
  await v.unmount();
  await hub.unmount();
});

test("a dead link picked ALONE: the site line posted, the route's 409 report carries needs_reconnect, and the sender gets the one note — no thrown error", async () => {
  globalThis.fetch = (async () => Response.json(
    { error: NEEDS_RECONNECT, platform: "twitch", posted: true, id: 7, failed: [dead] }, { status: 409 })) as typeof fetch;
  const v = await mountHook(() => useRefusalNote());
  await v.act(async () => { await useSendChatMessage(() => {})("hi", null, "twitch"); });
  assert.equal(v.current?.text, "Your Twitch link stopped working — reconnect it to post there again.");
  assert.equal(v.current?.action?.label, "Reconnect Twitch");
  await v.unmount();
  // And the route sends it there: only a missing link (`not_linked`) takes the 403 branch.
  const route = stripComments(readFileSync(new URL("../api/chat/send/route.ts", import.meta.url), "utf8"));
  assert.match(route, /if \(result\.error === "not_linked"\) \{\s*return Response\.json\(\{ error: "not_linked", platform: platformTarget \}, \{ status: 403 \}\);\s*\}\s*const singleReport = \{ posted: singlePosted, failed: \[failureOf\(platformTarget, result\)\]/);
  assert.match(route.trimEnd(), /\n\}$/, "END anchor");
});

// The send route as far as a dead Twitch link is concerned (route.ts's "all" fan-out:
// Kick takes it, Twitch answers needs_reconnect unless the sender skips it).
const realFetch = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = realFetch; });
function deadTwitch() {
  let id = 0;
  const twitchAsked: number[] = [];
  globalThis.fetch = (async (_u: unknown, init?: { body?: string }) => {
    const b = JSON.parse(init?.body ?? "{}") as { skip_platforms?: string[] };
    id++;
    const targets = ["kick", "twitch"].filter((p) => !(b.skip_platforms ?? []).includes(p));
    const failed = targets.includes("twitch") ? [dead] : [];
    if (failed.length) twitchAsked.push(id);
    return Response.json({ sentTo: "all", platforms: targets.filter((p) => p !== "twitch"), posted: true, id, failed });
  }) as typeof fetch;
  return twitchAsked;
}

test("ACCEPTANCE: a night of 30 lines with a dead Twitch link — one note, no marks, Twitch asked once", async () => {
  const asked = deadTwitch();
  const ids = Array.from({ length: 30 }, (_, i) => i + 1);
  const v = await mountHook(() => ({ note: useRefusalNote(), marks: ids.map((i) => useUndelivered(i)) }));
  const notes = new Set<number>();
  for (let i = 0; i < 30; i++) {
    await v.act(async () => { await useSendChatMessage(() => {})(`line ${i}`, null, "all"); });
    if (v.current.note) notes.add(v.current.note.id);
  }
  assert.equal(notes.size, 1, "one note all night");
  assert.equal(v.current.note?.action?.label, "Reconnect Twitch");
  assert.equal(v.current.marks.filter((m) => m != null).length, 0, "no line marked");
  assert.deepEqual(asked, [1], "the dead link is tried once; the other 29 lines leave it out");
  await v.unmount();
});

test("restart: a fresh session (reload) tries the link once again — a reconnect made elsewhere is noticed", async () => {
  const asked = deadTwitch();
  const v = await mountHook(() => useRefusalNote());
  await v.act(async () => { await useSendChatMessage(() => {})("a", null, "all"); });
  resetRefusals();                       // what a reload is: a new module store
  await v.act(async () => { await useSendChatMessage(() => {})("b", null, "all"); });
  assert.deepEqual(asked, [1, 2]);
  await v.unmount();
});

test("the three senders answer a missing token by asking whether the link was refused", () => {
  const chat = stripComments(readFileSync(new URL("./platformChat.ts", import.meta.url), "utf8"));
  // Twitch's request (the server's and the one handed to the browser) is built in twitchSend.ts.
  const twitch = stripComments(readFileSync(new URL("./twitchSend.ts", import.meta.url), "utf8"));
  for (const [p, src] of [["twitch", twitch], ["kick", chat], ["youtube", chat]] as const) {
    const re = new RegExp(`const token = await getAccessToken\\(matrixId, "${p}", acct\\.accountId\\);\\s*if \\(!token\\) return \\{ ok: false, \\.\\.\\.noTokenFailure\\(\\(await linkedAccounts\\(matrixId, "${p}"\\)\\)\\[0\\]\\) \\};`);
    assert.match(src, re, `${p}: a refused link must not read as "not linked"`);
  }
  // END anchor: the scan read the whole of each file.
  assert.match(chat.trimEnd(), /\n\}$/);
  assert.match(twitch.trimEnd(), /\n\}$/);
});
