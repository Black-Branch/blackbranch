// The one door to the announcements' token (announceAuth.ts authorize), table-driven: every kind ×
// who asks × the state of the settings, token-or-refusal for each. "Replaced" = the kept session
// was replaced after the snapshot was read: the token handed out is the snapshot's, never the new
// one. The rows' real-Postgres half is announcer.db.test.ts ("the table, against real rows").
import test from "node:test";
import assert from "node:assert/strict";
import { authorize, makeSnapshot, type Action, type SnapshotView } from "./announceAuth.ts";
import type { PostRow } from "./announceMe.ts";

const ANA = "@ana:site.test", BO = "@bo:site.test", ROOM = "!alerts:site.test";
const SINCE = "2026-11-10T12:00:00.000Z", LATER = "2026-11-10T13:00:00.000Z";
const clean: SnapshotView = {
  mode: "me", me: { userId: ANA, sessionId: "01S1", deviceId: "BBANNOUNCEAAAAAAAAAA", since: SINCE }, meName: "Ana", meAdmin: true,
  accountId: null, accountTokenSet: false, roomSetting: ROOM, pingSetting: true,
  authors: { "announce.template": ANA, "announce.ping": ANA, "announce.roomId": ANA }, envKeys: [],
  template: null, streamer: { value: "Casey", by: ANA, env: false }, titleSets: [],
};
const STATES: Record<string, SnapshotView> = {
  clean,
  "template foreign": { ...clean, authors: { ...clean.authors, "announce.template": BO } },
  "room foreign": { ...clean, authors: { ...clean.authors, "announce.roomId": BO } },
  replaced: clean,
};
const KINDS = ["golive", "manual", "test", "join", "check"] as const;
const CALLERS: Record<string, string | null> = { enrolled: ANA, "second admin": BO, "no caller": null };

/** The row a queued post carries: made by the caller (a press), or by the site (go-live). */
function rowFor(kind: (typeof KINDS)[number], caller: string | null): PostRow | undefined {
  if (kind === "join" || kind === "check") return undefined;
  return { kind, createdBy: kind === "golive" ? null : caller, createdAt: LATER, roomId: ROOM, ping: kind === "golive" };
}
/** What the rules say should happen. */
function expected(kind: (typeof KINDS)[number], caller: string, state: string): "token" | RegExp {
  if (caller === "second admin") return kind === "manual" || kind === "test" ? /made by someone other than Ana/ : /Only Ana can do this/;
  if (kind === "join" && caller === "no caller") return /pressed by a person/;
  if ((kind === "manual" || kind === "test") && caller === "no caller") return /made by someone other than Ana/;
  if (state === "room foreign" && kind !== "check") return /the room was last set by someone other than Ana/;
  if (state === "template foreign" && kind === "golive") return /the go-live message was last set by someone other than Ana/;
  return "token";
}

test("the table: every kind × who asks × the settings' state → the token of the snapshot, or a final refusal", () => {
  let cases = 0;
  for (const [state, view] of Object.entries(STATES)) {
    const snap = makeSnapshot(view, { me: "mpt_session1", account: null });
    // "replaced": the kept session changes after the snapshot was read; a new snapshot has the new token.
    if (state === "replaced") {
      const next = makeSnapshot({ ...view, me: { ...view.me!, sessionId: "01S2", since: LATER } }, { me: "mpt_session2", account: null });
      assert.equal((authorize(next, { kind: "check" }) as { token: string }).token, "mpt_session2", "not vacuous: the new snapshot carries the new token");
    }
    for (const kind of KINDS) for (const [caller, id] of Object.entries(CALLERS)) {
      // A post by the site itself has no caller; a person's press is asked with its caller.
      // At send time a post by hand or a test speaks through its row's maker; the rest through the caller.
      const action: Action = { kind, caller: kind === "manual" || kind === "test" ? undefined : id, row: rowFor(kind, id) };
      const got = authorize(snap, action);
      const want = expected(kind, caller, state);
      const label = `${kind} · ${caller} · ${state}`;
      if (want === "token") {
        assert.deepEqual(got, { ok: true, token: "mpt_session1", userId: ANA }, label);
      } else {
        assert.equal(got.ok, false, label);
        if (!got.ok) { assert.match(got.error, want, label); assert.equal(got.final, true, `${label}: final`); }
      }
      cases++;
    }
  }
  assert.equal(cases, 4 * 5 * 3, "vacuity: the whole table ran");
});

test("before a post is queued, the press itself: only the enrolled person (a second admin and nobody are refused)", () => {
  const snap = makeSnapshot(clean, { me: "mpt_session1", account: null });
  for (const kind of ["manual", "test"] as const) {
    assert.equal(authorize(snap, { kind, caller: ANA }).ok, true);
    assert.match((authorize(snap, { kind, caller: BO }) as { error: string }).error, /Only Ana/);
    assert.match((authorize(snap, { kind }) as { error: string }).error, /pressed by a person/);
  }
});

test("the row's own facts: queued before the session, another room, another ping, another maker", () => {
  const snap = makeSnapshot(clean, { me: "mpt_session1", account: null });
  const go: PostRow = { kind: "golive", createdBy: null, createdAt: LATER, roomId: ROOM, ping: true };
  assert.match((authorize(snap, { kind: "golive", row: { ...go, createdAt: SINCE } }) as { error: string }).error, /queued before/);
  assert.match((authorize(snap, { kind: "golive", row: { ...go, roomId: "!other" } }) as { error: string }).error, /room is not the room Ana chose/);
  assert.match((authorize(snap, { kind: "golive", row: { ...go, ping: false } }) as { error: string }).error, /ping is not the one Ana set/);
  assert.match((authorize(snap, { kind: "manual", row: { ...go, kind: "manual", createdBy: BO } }) as { error: string }).error, /made by someone other/);
  assert.equal(authorize(snap, { kind: "manual", row: { ...go, kind: "golive" } }).ok, false, "a row of another kind than asked");
});

test("not an admin any more, no session, a setting from a server variable; and a separate account: everyone's token, as before", () => {
  const demoted = makeSnapshot({ ...clean, meAdmin: false }, { me: "mpt_session1", account: null });
  assert.match((authorize(demoted, { kind: "check" }) as { error: string }).error, /no longer an admin/);
  assert.equal(authorize(makeSnapshot({ ...clean, meAdmin: null }, { me: "mpt_session1", account: null }), { kind: "check" }).ok, false, "an unreadable flag never posts");
  assert.match((authorize(makeSnapshot({ ...clean, me: null }, { me: "mpt_x", account: "acct" }), { kind: "check" }) as { error: string }).error, /no account is chosen/, "no fallback to the separate account's token");
  const env = makeSnapshot({ ...clean, envKeys: ["announce.ping"] }, { me: "mpt_session1", account: null });
  assert.match((authorize(env, { kind: "golive", row: { kind: "golive", createdBy: null, createdAt: LATER, roomId: ROOM, ping: true } }) as { error: string }).error, /the ping was last set/);
  const acct = makeSnapshot({ ...clean, mode: "account", me: null, accountId: "@ann:site.test", accountTokenSet: true }, { me: null, account: "acct" });
  for (const kind of KINDS) assert.deepEqual(authorize(acct, { kind, caller: BO, row: rowFor(kind, BO) }), { ok: true, token: "acct", userId: "@ann:site.test" }, kind);
  assert.deepEqual(authorize(makeSnapshot({ ...clean, mode: "account", me: null }, { me: null, account: null }), { kind: "check" }), { ok: false, error: "no token is set for the announcements account", final: false });
  // A session read without its token (a damaged setting) posts nothing.
  assert.match((authorize(makeSnapshot(clean, { me: null, account: "acct" }), { kind: "check" }) as { error: string }).error, /no account is chosen/);
  // A snapshot not made by makeSnapshot holds no token.
  assert.equal(authorize(Object.freeze({ ...clean }), { kind: "check" }).ok, false);
});

// ── The go-live words (compose): made HERE, from the snapshot, with only the enrolled person's values ──
const GO: PostRow = { kind: "golive", createdBy: null, createdAt: LATER, roomId: ROOM, ping: true };
const FACTS = { streamer: "IGNORED: the snapshot's setting is the streamer's name", title: "News night", titles: [{ platform: "twitch", title: "News night" }], platforms: ["Twitch"], link: "https://site.test", site: "Casey's place" };
const words = (view: SnapshotView, facts = FACTS) => {
  const r = authorize(makeSnapshot(view, { me: "mpt_session1", account: "acct" }), { kind: "golive", row: GO, compose: facts });
  assert.ok(r.ok, JSON.stringify(r));
  return r.text;
};

test("compose, as Me: the title goes in only when Ana sent it; another admin's title or a platform's own is left out — the post still goes", () => {
  assert.equal(words({ ...clean, titleSets: [{ platform: "twitch", title: "News night", by: ANA }] }), "Casey is live: News night\nOn Twitch\nhttps://site.test");
  assert.equal(words({ ...clean, titleSets: [{ platform: "twitch", title: "News night", by: BO }, { platform: "twitch", title: "News night", by: ANA }] }), "Casey is live\nOn Twitch\nhttps://site.test", "the NEWEST row with those words decides: Bo's");
  assert.equal(words({ ...clean, titleSets: [] }), "Casey is live\nOn Twitch\nhttps://site.test", "set on the platform itself: nobody's words here");
  assert.equal(words({ ...clean, titleSets: null }), "Casey is live\nOn Twitch\nhttps://site.test", "the records unread: left out");
  assert.equal(words({ ...clean, titleSets: [{ platform: "kick", title: "News night", by: ANA }] }), "Casey is live\nOn Twitch\nhttps://site.test", "Ana's words on another platform are not this platform's");
});

test("compose, as Me: the streamer's name saved by another admin → the site's name; Ana's, a server variable's, the server's own or unset → as set", () => {
  const titled = { titleSets: [{ platform: "twitch", title: "News night", by: ANA }] };
  assert.match(words({ ...clean, ...titled, streamer: { value: "Bo's words", by: BO, env: false } })!, /^Casey's place is live: News night/);
  assert.match(words({ ...clean, ...titled, streamer: { value: "Casey", by: ANA, env: false } })!, /^Casey is live/);
  assert.match(words({ ...clean, ...titled, streamer: { value: "Casey", by: null, env: true } })!, /^Casey is live/);
  assert.match(words({ ...clean, ...titled, streamer: { value: "Casey", by: "seed:black-branch-step1", env: false } })!, /^Casey is live/);
  assert.match(words({ ...clean, ...titled, streamer: { value: null, by: null, env: false } })!, /^Casey's place is live/);
});

test("compose: the snapshot's own template (never a fresh read); a separate account posts every value as before; only a queued go-live post is composed", () => {
  assert.equal(words({ ...clean, template: "{title} by {streamer}" }), "by Casey", "the snapshot's template, the title left out");
  const acct: SnapshotView = { ...clean, mode: "account", me: null, accountId: "@ann:site.test", accountTokenSet: true, streamer: { value: "Bo's words", by: BO, env: false }, titleSets: null };
  const r = authorize(makeSnapshot(acct, { me: null, account: "acct" }), { kind: "golive", row: GO, compose: FACTS });
  assert.deepEqual(r, { ok: true, token: "acct", userId: "@ann:site.test", text: "Bo's words is live: News night\nOn Twitch\nhttps://site.test" });
  const snap = makeSnapshot(clean, { me: "mpt_session1", account: null });
  for (const a of [{ kind: "manual", row: { ...GO, kind: "manual", createdBy: ANA } }, { kind: "golive" }, { kind: "check" }] as Action[]) {
    assert.deepEqual(authorize(snap, { ...a, compose: FACTS }), { ok: false, error: "only a queued go-live post is composed", final: true }, a.kind);
  }
  // A refusal composes nothing.
  assert.equal(authorize(makeSnapshot({ ...clean, authors: { ...clean.authors, "announce.template": BO } }, { me: "mpt_session1", account: null }), { kind: "golive", row: GO, compose: FACTS }).ok, false);
});

test("TOCTOU: a snapshot's words are its own — a title Bo sends after it was read changes nothing in it; the next snapshot leaves it out", () => {
  const sets = [{ platform: "twitch", title: "News night", by: ANA }];
  const snap = makeSnapshot({ ...clean, titleSets: sets }, { me: "mpt_session1", account: null });
  sets.unshift({ platform: "twitch", title: "News night", by: BO }); // the source changes after the read
  const first = authorize(snap, { kind: "golive", row: GO, compose: FACTS });
  assert.ok(first.ok && first.text === "Casey is live: News night\nOn Twitch\nhttps://site.test", "sealed at the read");
  const next = authorize(makeSnapshot({ ...clean, titleSets: sets }, { me: "mpt_session1", account: null }), { kind: "golive", row: GO, compose: FACTS });
  assert.ok(next.ok && next.text === "Casey is live\nOn Twitch\nhttps://site.test", "the next read sees Bo's");
});
