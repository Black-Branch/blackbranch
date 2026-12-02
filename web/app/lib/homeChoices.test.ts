import { test } from "node:test";
import assert from "node:assert/strict";

test("third review F4: choicesAnswer — known lists narrow unknown values to the defaults; UNKNOWN lists (the read failed) keep the person's choices as they are and say so, so no list of every forum is served under their choice", async () => {
  const { choicesAnswer } = await import("./homeChoices.ts");
  const asked = { sort: "n" as const, forum: "abc123", source: "def456" };
  const known = choicesAnswer(asked, { forums: [{ id: "abc123" }], feeds: [] });
  assert.deepEqual(known, { c: { sort: "n", forum: "abc123", source: "all" }, chosen: "?to=n&tf=abc123", known: true });
  const unknown = choicesAnswer(asked, undefined);
  assert.equal(unknown.known, false);
  assert.deepEqual(unknown.c, asked, "the saved choices kept, not read as All");
  assert.equal(unknown.chosen, "?to=n&tf=abc123&nf=def456");
});
