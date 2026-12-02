// What a go-live post under an admin's own account may say (announceWords.ts): each placeholder's
// value only when that admin set it, or neutral by construction; what is left out, and the line
// that says so. The real-Postgres half (the records, the settings' authors, a queued row) is
// announcer.db.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import { byPerson, leftOutLine, sameTitle, wordsFor, type StreamerSetting, type TitleSet } from "./announceWords.ts";
import type { GoLiveFacts } from "./announceText.ts";

const ANA = "@ana:site.test", BO = "@bo:site.test";
const FACTS: GoLiveFacts = {
  streamer: "unused", title: "Twitch words", platforms: ["Twitch", "Kick"], link: "https://site.test", site: "Casey's place",
  titles: [{ platform: "twitch", title: "Twitch words" }, { platform: "kick", title: "Kick words" }],
};
const ANAS: StreamerSetting = { value: "Casey", by: ANA, env: false };
const run = (o: { streamer?: StreamerSetting; titleSets?: TitleSet[] | null; enrolled?: string | null; facts?: GoLiveFacts }) =>
  wordsFor({ enrolled: o.enrolled === undefined ? ANA : o.enrolled, streamer: o.streamer ?? ANAS, titleSets: o.titleSets === undefined ? [] : o.titleSets, facts: o.facts ?? FACTS });

test("{title}: the first platform whose title Ana sent; another admin's, a platform's own and unread records are left out, with the reason", () => {
  assert.equal(run({ titleSets: [{ platform: "twitch", title: "Twitch words", by: ANA }] }).facts.title, "Twitch words");
  const kick = run({ titleSets: [{ platform: "twitch", title: "Twitch words", by: BO }, { platform: "kick", title: "Kick words", by: ANA }] });
  assert.equal(kick.facts.title, "Kick words", "Twitch's is Bo's: Kick's, which is Ana's");
  assert.deepEqual(kick.leftOut, [], "a title went in: nothing to say");
  const bo = run({ titleSets: [{ platform: "twitch", title: "Twitch words", by: BO }] });
  assert.equal(bo.facts.title, null);
  assert.deepEqual(bo.leftOut, [{ placeholder: "title", platform: "twitch", by: BO, unread: false }]);
  assert.deepEqual(run({ titleSets: [] }).leftOut, [{ placeholder: "title", platform: "twitch", by: null, unread: false }]);
  assert.deepEqual(run({ titleSets: null }).leftOut, [{ placeholder: "title", platform: "twitch", by: null, unread: true }]);
  assert.equal(run({ titleSets: null }).facts.title, null);
  // Older words of Ana's do not make Bo's newer send of the same words hers.
  assert.equal(run({ titleSets: [{ platform: "twitch", title: "Twitch words", by: BO }, { platform: "twitch", title: "Twitch words", by: ANA }], facts: { ...FACTS, titles: [FACTS.titles![0]!] } }).facts.title, null);
  // The comparison is the post's own: spacing does not matter, the words do.
  assert.equal(run({ titleSets: [{ platform: "twitch", title: "  Twitch\n words ", by: ANA }] }).facts.title, "Twitch words");
  assert.equal(run({ titleSets: [{ platform: "twitch", title: "Twitch words!", by: ANA }], facts: { ...FACTS, titles: [FACTS.titles![0]!] } }).facts.title, null);
  // No title anywhere: nothing left out, nothing said.
  assert.deepEqual(run({ facts: { ...FACTS, title: null, titles: [] } }).leftOut, []);
  // Only a bare title (no platform): nobody's.
  assert.equal(run({ titleSets: [{ platform: "twitch", title: "Twitch words", by: ANA }], facts: { ...FACTS, titles: undefined } }).facts.title, null);
});

test("{streamer}: another person's save → the site's name, said; Ana's, a server variable, the server's own write or unset → as set", () => {
  const bo = run({ streamer: { value: "Bo's words", by: BO, env: false } });
  assert.equal(bo.facts.streamer, "Casey's place");
  assert.deepEqual(bo.leftOut.filter((l) => l.placeholder === "streamer"), [{ placeholder: "streamer", by: BO }]);
  // A server variable wins over a row Bo saved: the value posted is the variable's, not his.
  for (const s of [ANAS, { value: "Casey", by: null, env: true }, { value: "Casey", by: BO, env: true }, { value: "Casey", by: "seed:black-branch-step1", env: false }, { value: "Casey", by: "setup", env: false }]) {
    const r = run({ streamer: s });
    assert.equal(r.facts.streamer, "Casey", JSON.stringify(s));
    assert.ok(!r.leftOut.some((l) => l.placeholder === "streamer"), JSON.stringify(s));
  }
  assert.equal(run({ streamer: { value: null, by: null, env: false } }).facts.streamer, "Casey's place", "unset: the site's name, as always");
  assert.equal(byPerson("@x:y"), true);
  assert.equal(byPerson("seed:x"), false);
  assert.equal(byPerson(null), false);
});

test("{site} {link} {platforms} are never touched; a separate account (no one enrolled) posts every value as before", () => {
  const r = run({ streamer: { value: "Bo's words", by: BO, env: false }, titleSets: null });
  assert.deepEqual([r.facts.site, r.facts.link, r.facts.platforms], [FACTS.site, FACTS.link, FACTS.platforms]);
  const site = run({ enrolled: null, streamer: { value: "Bo's words", by: BO, env: false }, titleSets: null });
  assert.deepEqual([site.facts.streamer, site.facts.title, site.leftOut], ["Bo's words", "Twitch words", []]);
});

test("the lines say what is left out and why, naming the admin as the panel does (their name, else their id)", () => {
  const o = { names: { [BO]: "Bo" }, yours: "your account", site: "Casey's place" };
  assert.equal(leftOutLine({ placeholder: "title", platform: "twitch", by: BO, unread: false }, o),
    "The stream title on Twitch was last set by Bo in Stream info, so it is left out of posts under your account. Send a title from Stream info on that account to include one.");
  assert.equal(leftOutLine({ placeholder: "title", platform: "kick", by: null, unread: false }, { ...o, yours: "Ana's account" }),
    "The stream title on Kick was not sent from Stream info, so it is left out of posts under Ana's account. Send it from Stream info on that account to include it.");
  assert.equal(leftOutLine({ placeholder: "title", platform: "", by: null, unread: true }, o), "Who set the stream title could not be read, so it is left out of posts under your account.");
  assert.equal(leftOutLine({ placeholder: "streamer", by: "@cy:site.test" }, o),
    "The streamer's name was last saved by @cy:site.test, so posts under your account say \"Casey's place\" in its place. Save it again from that account (Site › General › Streamer) to use it.");
  assert.equal(sameTitle(" a \t b "), "a b");
});
