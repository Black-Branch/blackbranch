// The subtitle languages forwarded to stream-api (captionsWant.ts): each language at most once per
// 30 s however many tabs ask, only the four it translates into, and a failed forward retried by the
// next poll. stream-api forgets a language 2 minutes after it was last asked for, so a forward every
// 30 s keeps one alive while anyone wants it.
// Run: node --test app/lib/captionsWant.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCaptionsWant } from "./captionsWant.ts";

const tick = () => new Promise((r) => setImmediate(r));

test("each language is forwarded at most once per 30 s; English, nothing and junk are never forwarded", async () => {
  const sent: string[] = [];
  const note = createCaptionsWant(async (l) => { sent.push(l); });
  const t0 = 1_000_000;
  for (let i = 0; i < 50; i++) note("es", t0 + i * 100); // fifty tabs within 5 s
  note("fr", t0);
  note("en", t0); note(null, t0); note("", t0); note("es&x", t0); note("ES", t0);
  await tick();
  assert.deepEqual(sent, ["es", "fr"]);
  note("es", t0 + 29_999);
  note("es", t0 + 30_000);
  await tick();
  assert.deepEqual(sent, ["es", "fr", "es"]);
});

test("only the install's translation languages are forwarded: spoken Spanish into English and Italian", async () => {
  const sent: string[] = [];
  let targets: readonly string[] = ["en", "it"];
  const note = createCaptionsWant(async (l) => { sent.push(l); }, () => targets);
  for (const l of ["es", "en", "it", "de", "pt"]) note(l, 0);
  await tick();
  assert.deepEqual(sent, ["en", "it"], "Spanish is spoken, German and Portuguese are not chosen");
  targets = ["de"];
  note("de", 1000);
  await tick();
  assert.deepEqual(sent, ["en", "it", "de"], "read at each poll: a change applies at once");
});

test("a failed forward is tried again by the next poll that asks", async () => {
  let fail = true;
  const sent: string[] = [];
  const note = createCaptionsWant(async (l) => { sent.push(l); if (fail) throw new Error("down"); });
  note("de", 0);
  await tick();
  fail = false;
  note("de", 1000);
  await tick();
  assert.deepEqual(sent, ["de", "de"]);
  note("de", 2000);
  await tick();
  assert.equal(sent.length, 2, "a success holds for 30 s");
});
