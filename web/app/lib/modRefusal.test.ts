// The refusal log (modRefusal.ts): one line per refused moderation attempt, so "it didn't work" can be
// read back — but a flood of signed-out or non-moderator requests must not bury those lines: they are
// counted, one line when the first comes and one count per minute after.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as M from "./modRefusal.ts";

const flush = (M as unknown as { flushRefusalCounts?: (warn: (l: string) => void) => void }).flushRefusalCounts;
const base = { action: "ban", route: "/api/mod/ban", by: null, target: null };

test("a flood of signed-out and non-moderator requests writes one line, then one count", () => {
  const lines: string[] = [];
  const warn = (l: string) => { lines.push(l); };
  for (let i = 0; i < 50; i++) M.logModRefusal({ ...base, status: 403, why: "not_a_mod" }, warn);
  for (let i = 0; i < 30; i++) M.logModRefusal({ ...base, status: 401, why: "not_signed_in" }, warn);
  assert.equal(lines.length, 2, lines.join("\n"));
  assert.match(lines[0]!, /^\[mod-refused\] action=ban route=\/api\/mod\/ban by=- target=- status=403 why=not_a_mod$/);
  assert.ok(typeof flush === "function", "the minute's count is written by flushRefusalCounts");
  flush!(warn);
  const counts = lines.slice(2);
  assert.deepEqual(counts.sort(), [
    "[mod-refused] route=/api/mod/ban why=not_a_mod count=49 window=60s",
    "[mod-refused] route=/api/mod/ban why=not_signed_in count=29 window=60s",
  ]);
  // After the count, the next one is a line again.
  M.logModRefusal({ ...base, status: 403, why: "not_a_mod" }, warn);
  assert.equal(lines.length, 5);
  flush!(warn);
  assert.equal(lines.length, 5, "nothing to count");
});

test("every other refusal (a moderator's) is still one line each", () => {
  const lines: string[] = [];
  for (let i = 0; i < 5; i++) M.logModRefusal({ ...base, by: "@mod:site.test", target: "@x:site.test", status: 403, why: "ceiling" }, (l) => { lines.push(l); });
  assert.equal(lines.length, 5);
});

test("fix 2: a folded count still names each different account that tried that minute (at most 10, then how many more)", () => {
  const lines: string[] = [];
  const warn = (l: string) => { lines.push(l); };
  const who = (i: number) => `@nm${String(i).padStart(2, "0")}:site.test`;
  // The first one writes its line; a second account repeats; thirteen different accounts in all.
  for (let i = 0; i < 13; i++) for (let k = 0; k < 3; k++) M.logModRefusal({ ...base, by: who(i), status: 403, why: "not_a_mod" }, warn);
  assert.equal(lines.length, 1);
  assert.ok(lines[0]!.includes(`by=${who(0)}`));
  flush!(warn);
  assert.equal(lines.length, 2, lines.join("\n"));
  // Every account but the first line's own, in the order they came, bounded at ten.
  assert.equal(lines[1], `[mod-refused] route=/api/mod/ban why=not_a_mod count=38 window=60s by=${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(who).join(",")} more_ids=2`);
  // Something that is not an id (what a person typed) is never written.
  M.logModRefusal({ ...base, by: "@mod:site.test", status: 403, why: "not_a_mod" }, warn);
  M.logModRefusal({ ...base, by: "hello there", status: 403, why: "not_a_mod" }, warn);
  flush!(warn);
  assert.equal(lines.at(-1), "[mod-refused] route=/api/mod/ban why=not_a_mod count=1 window=60s");
});
