// A setup list page saves only what the person changed (task 101, second review item 4): a value the
// server's environment sets is pre-filled on the page, and re-saving it unchanged used to make the
// page fail for good ("is set on the server and was not changed"), "skip for now" included.
// Run: node --test app/lib/setup/setupWrites.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listPageWrites, shownValue, saveRefusalWords, SaidError, caughtWords, UNASKED_WORDS, SAVE_FALLBACK, writeThenRecord, logLine } from "./setupWrites.ts";
import { stripComments } from "../testSource.ts";

const now: Record<string, unknown> = { "platform.twitch.channel": "casey", "platform.kick.slug": "", "site.donateUrl": "https://ko-fi.test/casey" };
const current = (k: string) => shownValue(now[k]);
const secret = (k: string) => k.endsWith("Secret");

test("a page with one server-set value (unchanged) and one changed value writes only the changed one", () => {
  assert.deepEqual(listPageWrites({ "platform.twitch.channel": "casey", "platform.kick.slug": "casey_kick" }, current, secret),
    [{ key: "platform.kick.slug", value: "casey_kick" }]);
});

test("nothing changed: nothing written (the page passes)", () => {
  assert.deepEqual(listPageWrites({ "platform.twitch.channel": " casey ", "platform.kick.slug": "" }, current, secret), []);
});

test("emptied is a change (cleared); a blank secret keeps what is stored; a typed secret is written", () => {
  assert.deepEqual(listPageWrites({ "site.donateUrl": "  " }, current, secret), [{ key: "site.donateUrl", value: null }]);
  assert.deepEqual(listPageWrites({ "kick.clientSecret": "" }, current, secret), []);
  assert.deepEqual(listPageWrites({ "kick.clientSecret": "s3cret" }, current, secret), [{ key: "kick.clientSecret", value: "s3cret" }]);
});

test("the page is shown exactly what it is compared against", () => {
  assert.equal(shownValue("x"), "x");
  assert.equal(shownValue(true), "true");
  assert.equal(shownValue(null), "");
  assert.equal(shownValue(["a"]), "");
});

// Third review, item 2: a refusal the writer gives is said in words on the setup page — never raw
// JSON — whatever its status, and the page keeps what was typed (the form is not reset on an error).
test("a refused save is a sentence: the grace window's own words, the writer's words, or a plain fallback", () => {
  const unasked = "Could not check this setting on every service. Try again in a moment.";
  assert.equal(saveRefusalWords("Your Twitch channel", { status: 503, body: { error: unasked } }), unasked);
  assert.equal(saveRefusalWords("Your Twitch channel", { status: 409, body: { error: "Locked: set on the server.", locked: true } }),
    "Your Twitch channel is set on the server and was not changed.");
  assert.equal(saveRefusalWords("Donate link", { status: 400, body: { error: "not a web address" } }), "Donate link: not a web address");
  for (const body of [{ weird: { nested: true } }, null, "x", { error: 42 }, { error: "{\"raw\":1}" }]) {
    const w = saveRefusalWords("Donate link", { status: 500, body });
    assert.equal(w, "Donate link could not be saved. Try again.", JSON.stringify(body));
    assert.doesNotMatch(w, /[{}]/, "nothing raw");
  }
});

// Fourth review, item 5: nothing on a setup page is raw thrown text. Only sentences written for a
// person are shown (locked, try again in a moment, the server not answering, a value's own problem);
// anything else is a plain fallback and the real error goes to the server log.
test("a refusal not written for a person is the plain fallback: no environment variable name, no service text", () => {
  const masterKey = saveRefusalWords("Kick secret", { status: 503, body: { error: "INSTANCE_MASTER_KEY is not set on stream-api — credentials cannot be stored" } });
  assert.equal(masterKey, "Kick secret could not be saved. Try again.");
  assert.doesNotMatch(masterKey, /INSTANCE_MASTER_KEY|stream-api/);
  assert.equal(saveRefusalWords("Donate link", { status: 500, body: { error: "saved, but stream-api could not re-read the settings — it is retrying; check its journal" } }), "Donate link could not be saved. Try again.");
  // Kept: the sentences that ARE for a person.
  assert.equal(saveRefusalWords("Donate link", { status: 503, body: { error: UNASKED_WORDS } }), UNASKED_WORDS);
  assert.equal(saveRefusalWords("Donate link", { status: 502, body: { error: "Couldn't reach the server. Try again." } }), "Donate link: Couldn't reach the server. Try again.");
  // The grace words are stream-api's own, word for word.
  const api = readFileSync(join(import.meta.dirname, "..", "..", "..", "..", "stream-api", "instance-config.js"), "utf8");
  assert.ok(api.includes(`const UNASKED_ERROR = '${UNASKED_WORDS}';`), "the same words as stream-api's");
});

test("a thrown error: a sentence written for a person is said; anything else is the fallback, and goes to the log", () => {
  const logged: unknown[] = [];
  assert.equal(caughtWords(new SaidError("Your Twitch channel is set on the server and was not changed."), (e) => logged.push(e)), "Your Twitch channel is set on the server and was not changed.");
  assert.equal(logged.length, 0);
  const pg = new Error("connect ECONNREFUSED 192.0.2.7:5432");
  const said = caughtWords(pg, (e) => logged.push(e));
  assert.equal(said, SAVE_FALLBACK);
  assert.doesNotMatch(said, /ECONNREFUSED|192\.0\.2|5432/);
  assert.equal(logged[0], "Error: connect ECONNREFUSED 192.0.2.7:5432", "the real error goes to the server log, as its name and message");
  assert.equal(caughtWords("weird", () => {}), SAVE_FALLBACK);
  assert.match(SAVE_FALLBACK, /^[A-Z][^{}]*\.$/, "a plain sentence");
});

// Fourth review, item 6: EXECUTED — a refused save (503, stream-api's first minute) does not mark the
// step done; the same Continue goes through once the save is allowed.
test("a 503 does not mark the step done; a second Continue with the same values goes through once allowed", async () => {
  let saved: Record<string, unknown> = {};
  let recorded: { step: string } = { step: "module:youtube" };
  let refusing = true;
  // The writer as writeSetting meets it: a 503 is thrown as the sentence (SaidError), nothing stored.
  const write = async (key: string, value: string | null) => {
    if (refusing) throw new SaidError(saveRefusalWords("YouTube channel", { status: 503, body: { error: UNASKED_WORDS } }));
    saved = { ...saved, [key]: value };
  };
  const writes = listPageWrites({ "platform.youtube.channelId": "UCabcdefghijklmnopqrstuv" }, () => "", () => false);
  const step = () => writeThenRecord(writes, write, async () => {}, async () => { recorded = { step: "community" }; });
  await assert.rejects(step(), (e: unknown) => caughtWords(e, () => {}) === UNASKED_WORDS, "the page is told the sentence");
  assert.deepEqual(recorded, { step: "module:youtube" }, "the step's saved state is unchanged");
  assert.deepEqual(saved, {}, "nothing stored");
  refusing = false;
  await step();
  assert.deepEqual(saved, { "platform.youtube.channelId": "UCabcdefghijklmnopqrstuv" });
  assert.deepEqual(recorded, { step: "community" }, "the same Continue went through");
});

test("what follows the writes runs on every Continue, also when nothing changed: a lookup that failed is tried again", async () => {
  let lookups = 0, recorded = 0, fail = true;
  const after = async () => { lookups++; if (fail) throw new Error("the platform did not answer"); };
  const noWrites: { key: string; value: string | null }[] = [];
  await assert.rejects(writeThenRecord(noWrites, async () => {}, after, async () => { recorded++; }));
  assert.equal(recorded, 0, "a failed lookup does not record the step");
  fail = false;
  await writeThenRecord(noWrites, async () => {}, after, async () => { recorded++; });
  assert.equal(lookups, 2, "the same Continue with nothing changed looked again");
  assert.equal(recorded, 1);
});

test("the journal line for a caught error is its name and message, with no user part of a URL", () => {
  const lines: string[] = [];
  const e = new Error("connect ECONNREFUSED postgres://streamer:hunter2@192.0.2.7:5432/stream");
  assert.equal(caughtWords(e, (l) => lines.push(l)), SAVE_FALLBACK);
  assert.equal(lines.length, 1);
  assert.equal(lines[0], "Error: connect ECONNREFUSED postgres://192.0.2.7:5432/stream");
  assert.equal(logLine({ password: "hunter2" }), "object: [object Object]");
});

test("wiring: no setup catch shows a thrown message itself", () => {
  const src = stripComments(readFileSync(join(import.meta.dirname, "setupServer.ts"), "utf8"));
  assert.doesNotMatch(src, /e\.message/, "never a raw message");
  assert.ok((src.match(/caughtWords\(e/g) ?? []).length >= 5, "every catch says it through caughtWords");
  assert.match(src, /throw new SaidError\(saveRefusalWords\(/);
  // The real saveStep commits a list page through writeThenRecord, with the real writer and saveState.
  assert.match(src, /await writeThenRecord\(pendingWrites, writeSetting, afterWrites, \(\) => saveState\(next\)\);/);
  const list = src.slice(src.indexOf("} else if (listPage(step)) {"), src.indexOf('} else if (step === "community") {'));
  assert.doesNotMatch(list, /await writeSetting\(/, "the list page writes only through writeThenRecord");
});

test("wiring: the list page's save writes through listPageWrites, against the same shownValue the page was filled from", () => {
  const src = stripComments(readFileSync(join(import.meta.dirname, "setupServer.ts"), "utf8"));
  assert.match(src, /values\[f\.key\] = shownValue\(r\.value\)/, "the page is filled with shownValue");
  assert.match(src, /listPageWrites\(values as Record<string, string>, \(k\) => shownValue\(instanceResolve\(k\)\.value\)/, "the save compares against it");
  assert.match(src, /throw new SaidError\(saveRefusalWords\(/, "writeSetting says a refusal through saveRefusalWords");
  assert.doesNotMatch(src, /JSON\.stringify\(r\.body\)/, "never the raw answer");
  assert.match(src.trimEnd(), /\}$/, "vacuity anchor: the file was read to its end");
});
