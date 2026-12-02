// The per-tab refusal store, RUN through its hooks: what a
// persistent refusal and a transient failure each leave behind — the note, the
// skip list, the Send-to menu's state.
//
// Run: node --test app/lib/platformRefusals.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { mountHook } from "./testDom.ts";

await import("./testTsx.ts");
const {
  recordFailures, skippedPlatforms, retryDestination, dismissRefusalNote, recordDelivered,
  useRefusalNote, useSkippedPlatforms, resetRefusals, TRANSIENT_WINDOW_MS, FOLLOW_RETRY_MS,
} = await import("./platformRefusals.ts");

test.beforeEach(() => resetRefusals());

const followers = { platform: "kick", error: "refused", reason: "followers-only" };
const notLive = { platform: "twitch", error: "not_live" };

/** The composer's view of the store: the note and the menu's skip map, re-rendered per change. */
async function view() {
  return mountHook(() => ({ note: useRefusalNote(), skips: useSkippedPlatforms() }));
}

/** Read through a function: after `assert.equal(note, null)` TypeScript narrows the property to `null` for good. */
function noteText(v: { current: { note: { text: string } | null } }): string | undefined {
  return v.current.note?.text;
}

test("a persistent refusal: one note, the platform skipped, nothing to mark on the line", async () => {
  const v = await view();
  let out: { marked: string[] } = { marked: ["unset"] };
  await v.act(() => { out = recordFailures([followers], 1_000); });
  assert.deepEqual(out.marked, [], "a persistent refusal is explained by the note, not on the line");
  assert.deepEqual(skippedPlatforms(1_000), ["kick"]);
  assert.equal(v.current.note?.kind, "persistent");
  assert.equal(v.current.note?.platform, "kick");
  assert.equal(v.current.note?.text, "Kick only lets followers chat here — Follow on Kick, then send again.");
  assert.deepEqual(v.current.note?.forms, ["Kick only lets followers chat here — Follow on Kick, then send again.", "Kick: followers only — tap Send to", "Follow on Kick"],
    "longest first; the composer shows the longest that fits");
  await v.unmount();
});

test("a transient note has a short form too", async () => {
  const v = await view();
  await v.act(() => { recordFailures([notLive, { platform: "kick", error: "send_failed" }], 1_000); });
  assert.deepEqual(v.current.note?.forms, ["Posted here — Twitch isn't live; couldn't reach Kick.", "Missed Twitch, Kick"]);
  await v.unmount();
});

test("the same platform+reason is explained once per session — a dismissed note stays dismissed", async () => {
  const v = await view();
  await v.act(() => { recordFailures([followers], 1_000); });
  await v.act(() => dismissRefusalNote());
  assert.equal(v.current.note, null);
  await v.act(() => { recordFailures([followers], 2_000); });
  assert.equal(v.current.note, null, "the second identical refusal does not bring the note back");
  // A different reason on the same platform IS new information.
  await v.act(() => { recordFailures([{ platform: "kick", error: "refused", reason: "you're banned there" }], 3_000); });
  assert.equal(noteText(v), "You're banned on Kick, so your messages post here only. Change Send to to stop trying Kick.");
  await v.unmount();
});

test("the Send-to menu reads each skipped platform's state", async () => {
  const v = await view();
  assert.equal(v.current.skips.size, 0);
  await v.act(() => { recordFailures([followers], 1_000); });
  assert.equal(v.current.skips.get("kick"), "followers-only");
  await v.unmount();
});

test("re-selecting the platform clears its skip (and its note); picking All clears every skip", async () => {
  const v = await view();
  await v.act(() => { recordFailures([followers, { platform: "twitch", error: "refused", reason: "subscribers-only" }], 1_000); });
  assert.deepEqual(skippedPlatforms(1_000).sort(), ["kick", "twitch"]);
  await v.act(() => retryDestination("twitch"));
  assert.deepEqual(skippedPlatforms(1_000), ["kick"]);
  assert.equal(v.current.skips.has("twitch"), false, "the menu stops showing the state");
  await v.act(() => retryDestination(null));
  assert.deepEqual(skippedPlatforms(1_000), ["kick"], "the site holds no skip to clear");
  await v.act(() => retryDestination("all"));
  assert.deepEqual(skippedPlatforms(1_000), []);
  assert.equal(v.current.note, null, "a retried platform's note goes with its skip");
  await v.unmount();
});

test("a transient failure: shown at most once per platform per window, every such line marked", async () => {
  const v = await view();
  const notes = new Set<number>();
  for (let i = 0; i < 10; i++) {
    let out: { marked: string[] } = { marked: [] };
    await v.act(() => { out = recordFailures([notLive], 1_000 + i * 1_000); });
    assert.deepEqual(out.marked, ["twitch"], "each line that missed a platform carries the zero-height marker");
    if (v.current.note) notes.add(v.current.note.id);
  }
  assert.equal(notes.size, 1, "ten failures inside the window show ONE note");
  assert.equal(v.current.note?.kind, "transient");
  assert.equal(v.current.note?.text, "Posted here — Twitch isn't live.");
  assert.deepEqual(skippedPlatforms(1_000), [], "a transient failure never skips the platform");
  await v.act(() => dismissRefusalNote());
  await v.act(() => { recordFailures([notLive], 1_000 + TRANSIENT_WINDOW_MS - 1); });
  assert.equal(v.current.note, null, "still inside the window: quiet");
  await v.act(() => { recordFailures([notLive], 1_000 + TRANSIENT_WINDOW_MS); });
  assert.equal(noteText(v), "Posted here — Twitch isn't live.", "past the window it shows again");
  await v.unmount();
});

test("a transient failure never replaces an unread persistent note (one note at a time)", async () => {
  const v = await view();
  await v.act(() => { recordFailures([followers], 1_000); });
  await v.act(() => { recordFailures([notLive], 2_000); });
  assert.equal(v.current.note?.kind, "persistent");
  // ...and its window was not spent while it could not be seen.
  await v.act(() => dismissRefusalNote());
  await v.act(() => { recordFailures([notLive], 3_000); });
  assert.equal(v.current.note?.kind, "transient");
  await v.unmount();
});

test("dismissing by id leaves a newer note alone", async () => {
  const v = await view();
  await v.act(() => { recordFailures([notLive], 1_000); });
  const first = v.current.note!;
  await v.act(() => dismissRefusalNote());
  await v.act(() => { recordFailures([{ platform: "kick", error: "send_failed" }], 2_000); });
  await v.act(() => dismissRefusalNote(first.id));
  assert.equal(v.current.note?.platform, "kick", "a stale timer for the first note must not close the second");
  await v.unmount();
});

// ── Infrastructure ───────────────────────────────────────────────────────────
// Not viewer-actionable: silent unless the viewer picked that platform ALONE,
// and then ONE plain line per platform per session.

const ytQuota = { platform: "youtube", error: "unavailable", reason: "quota" };
const YT_LINE = "Couldn't reach YouTube chat right now.";

test("infrastructure, line went to several platforms (alone = null): no note, no mark, no skip", async () => {
  const v = await view();
  let out: { marked: string[] } = { marked: ["unset"] };
  for (let i = 0; i < 5; i++) await v.act(() => { out = recordFailures([ytQuota], 1_000 + i, null); });
  assert.equal(v.current.note, null, "nothing in the composer");
  assert.deepEqual(out.marked, [], "no ⊘ on the line");
  assert.deepEqual(skippedPlatforms(1_000), [], "the platform is not skipped — the next copy is tried");
  assert.equal(v.current.skips.size, 0, "the Send-to menu shows no state for it");
  await v.unmount();
});

test("infrastructure beside a transient and a persistent failure: those keep their own outcome", async () => {
  const v = await view();
  let out: { marked: string[] } = { marked: [] };
  await v.act(() => { out = recordFailures([ytQuota, notLive], 1_000, null); });
  assert.deepEqual(out.marked, ["twitch"], "only the transient one is marked");
  assert.equal(noteText(v), "Posted here — Twitch isn't live.", "the note names Twitch alone — YouTube's quota is not in it");
  await v.act(() => dismissRefusalNote());
  await v.act(() => { recordFailures([ytQuota, followers], 2_000, null); });
  assert.equal(noteText(v), "Kick only lets followers chat here — Follow on Kick, then send again.");
  assert.deepEqual(skippedPlatforms(1_000), ["kick"]);
  await v.unmount();
});

test("infrastructure, YouTube picked alone: exactly one plain line, once per session, never skipped or marked", async () => {
  const v = await view();
  const notes = new Set<number>();
  for (let i = 0; i < 10; i++) {
    let out: { marked: string[] } = { marked: ["unset"] };
    await v.act(() => { out = recordFailures([ytQuota], 1_000 + i * TRANSIENT_WINDOW_MS, "youtube"); });
    assert.deepEqual(out.marked, [], "no ⊘ on the line");
    if (v.current.note) notes.add(v.current.note.id);
    if (i === 0) {
      assert.equal(v.current.note?.text, YT_LINE);
      assert.equal(v.current.note?.kind, "unavailable");
      assert.doesNotMatch(v.current.note!.forms.join(" "), /quota|limit|error|403/i, "no code, no mention of quotas");
      await v.act(() => dismissRefusalNote());
    }
  }
  assert.equal(notes.size, 1, "ten quota-outs across the night: one line, even past the transient window");
  assert.equal(v.current.note, null, "a dismissed line stays dismissed");
  assert.deepEqual(skippedPlatforms(1_000), [], "re-sending to YouTube is allowed");
  await v.unmount();
});

test("infrastructure: the same wording for Twitch or Kick alone, each platform once", async () => {
  const v = await view();
  await v.act(() => { recordFailures([{ platform: "twitch", error: "unavailable", reason: "upstream" }], 1_000, "twitch"); });
  assert.equal(noteText(v), "Couldn't reach Twitch chat right now.");
  await v.act(() => { recordFailures([{ platform: "kick", error: "unavailable", reason: "timeout" }], 2_000, "kick"); });
  assert.equal(noteText(v), "Couldn't reach Kick chat right now.");
  await v.unmount();
});

test("infrastructure, alone, never replaces an unread persistent note — and is not spent while hidden", async () => {
  const v = await view();
  await v.act(() => { recordFailures([followers], 1_000); });
  await v.act(() => { recordFailures([ytQuota], 2_000, "youtube"); });
  assert.equal(v.current.note?.kind, "persistent");
  await v.act(() => dismissRefusalNote());
  await v.act(() => { recordFailures([ytQuota], 3_000, "youtube"); });
  assert.equal(noteText(v), YT_LINE, "shown once the persistent note is gone");
  await v.unmount();
});

test("RETRY: the same failed send again after the line does not show it again or replace it", async () => {
  const v = await view();
  await v.act(() => { recordFailures([ytQuota], 1_000, "youtube"); });
  const first = v.current.note!;
  await v.act(() => { recordFailures([ytQuota], 1_500, "youtube"); });
  assert.equal(v.current.note?.id, first.id, "the line on screen is the same one, not a second");
  await v.unmount();
});

test("RESTART: a fresh page load (a new module instance) shows the line again, at most once", async () => {
  // A reload is a new document: the store is module state, so a new instance IS the restart.
  for (const load of ["first", "second"]) {
    const fresh = await import(`./platformRefusals.ts?restart=${load}`) as typeof import("./platformRefusals.ts");
    const v = await mountHook(() => fresh.useRefusalNote());
    const ids = new Set<number>();
    for (let i = 0; i < 4; i++) {
      await v.act(() => { fresh.recordFailures([ytQuota], 1_000 + i, "youtube"); });
      if (v.current) ids.add(v.current.id);
    }
    assert.equal(ids.size, 1, `${load} load: the line once`);
    assert.equal(v.current?.text, YT_LINE);
    await v.unmount();
  }
});

// ── Followers-only with a Follow button (ADR 0151, task 34) ──────────────────
// The 11-06 sender: every Kick copy refused for followers-only. ONE note with a Follow button
// to the channel page; Kick is skipped silently; one line every FOLLOW_RETRY_MS tries Kick again,
// so a person who followed somewhere else is back on Kick without doing anything here; a copy
// that lands clears it all.

const FOLLOW = { url: "https://kick.com/channel", name: "Streamer" };
const followersWithButton = { ...followers, follow: FOLLOW };
const KICK_LONG = "Kick only lets followers chat here — Follow Streamer on Kick, then send again.";

test("followers-only with a channel page: the sentence names the streamer and the note carries a Follow button to it", async () => {
  const v = await view();
  await v.act(() => { recordFailures([followersWithButton], 1_000); });
  assert.equal(v.current.note?.text, KICK_LONG);
  assert.deepEqual(v.current.note?.action, { label: "Follow on Kick", href: "https://kick.com/channel" });
  assert.deepEqual(skippedPlatforms(1_000), ["kick"]);
  await v.unmount();
});

test("once per session, not per line: 58 refused lines show ONE note", async () => {
  const v = await view();
  const ids = new Set<number>();
  for (let i = 0; i < 58; i++) {
    await v.act(() => { recordFailures([followersWithButton], 1_000 + i * 60_000); });
    if (v.current.note) ids.add(v.current.note.id);
  }
  assert.equal(ids.size, 1);
  await v.unmount();
});

test("pressing Follow tries Kick on the very next line (the skip lifts) and closes the note", async () => {
  const v = await view();
  await v.act(() => { recordFailures([followersWithButton], 1_000); });
  await v.act(() => retryDestination("kick"));
  assert.deepEqual(skippedPlatforms(2_000), []);
  assert.equal(v.current.note, null);
  await v.unmount();
});

test("RETRY: a skipped followers-only platform is tried again after FOLLOW_RETRY_MS; refused again it is skipped silently", async () => {
  const v = await view();
  await v.act(() => { recordFailures([followersWithButton], 1_000); });
  await v.act(() => dismissRefusalNote());
  assert.deepEqual(skippedPlatforms(1_000 + FOLLOW_RETRY_MS - 1), ["kick"], "inside the window: skipped");
  assert.deepEqual(skippedPlatforms(1_000 + FOLLOW_RETRY_MS), [], "past it: this line tries Kick");
  await v.act(() => { recordFailures([followersWithButton], 1_000 + FOLLOW_RETRY_MS); });
  assert.equal(v.current.note, null, "the refused retry brings no second note");
  assert.deepEqual(skippedPlatforms(1_000 + FOLLOW_RETRY_MS + 1), ["kick"], "and the window starts again");
  await v.unmount();
});

test("a later copy that lands clears the note and the skip — and a later refusal is explained again", async () => {
  const v = await view();
  await v.act(() => { recordFailures([followersWithButton], 1_000); });
  await v.act(() => recordDelivered(["twitch"]));
  assert.equal(v.current.note?.platform, "kick", "another platform landing changes nothing for Kick");
  await v.act(() => recordDelivered(["kick"]));
  assert.equal(v.current.note, null);
  assert.deepEqual(skippedPlatforms(2_000), []);
  assert.equal(v.current.skips.size, 0, "the Send-to menu no longer says followers-only");
  await v.act(() => { recordFailures([followersWithButton], 3_000); });
  assert.equal(noteText(v), KICK_LONG, "an unfollow later is new information");
  await v.unmount();
});

test("other persistent refusals keep their skip for the session (no retry): a ban is not tried every few minutes", async () => {
  await (async () => { recordFailures([{ platform: "kick", error: "refused", reason: "you're banned there" }], 1_000); })();
  assert.deepEqual(skippedPlatforms(1_000 + 10 * FOLLOW_RETRY_MS), ["kick"]);
});

test("RESTART: a fresh page load shows the followers-only note again, once", async () => {
  for (const load of ["first", "second"]) {
    const fresh = await import(`./platformRefusals.ts?follow=${load}`) as typeof import("./platformRefusals.ts");
    const v = await mountHook(() => fresh.useRefusalNote());
    const ids = new Set<number>();
    for (let i = 0; i < 3; i++) {
      await v.act(() => { fresh.recordFailures([followersWithButton], 1_000 + i); });
      if (v.current) ids.add(v.current.id);
    }
    assert.equal(ids.size, 1, `${load} load: the note once`);
    assert.equal(v.current?.action?.href, FOLLOW.url);
    await v.unmount();
  }
});
