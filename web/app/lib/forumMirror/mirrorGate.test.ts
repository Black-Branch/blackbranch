// The forum mirror's ONE gate (mirror.ts `gate`): every handler that asks the relay to post, comment
// or edit — either way — passes the gate first, and every handler that asks it to remove something
// first has the removal confirmed by the side it happened on (`removedOnSite` / `goneOnDiscord`; a
// reaction's, task 78: `removedOnSite` / `reactedOnDiscord`).
// A source scan, because the rule is about reachability: a new handler, or a send moved above its
// gate, must fail here. The behaviour of each check is in mirror.db.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../sourceText.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = stripComments(readFileSync(path.join(here, "mirror.ts"), "utf8"));
const SEND = /d\.transport\.(discord|matrix)\(/g;
/** A relay call that removes (a post's or comment's copy, a reaction's), and one that only reads. */
const REMOVAL = /op: "(delete|redact|unreact)"/;
const READ = /op: "reacted"/;

/** Each handler named in HANDLERS, with its body (up to the next function of the factory). */
function handlers(): Map<string, string> {
  const table = /const HANDLERS[^\n]*?> = \{([\s\S]*?)\};/.exec(src)?.[1] ?? "";
  const names = [...new Set([...table.matchAll(/"\w+:\w+":\s*(\w+)/g)].map((m) => m[1]!))];
  const out = new Map<string, string>();
  for (const n of names) {
    const start = src.indexOf(`async function ${n}(`);
    assert.ok(start >= 0, `handler ${n} is defined`);
    const next = src.slice(start + 1).search(/\n {2}(async function |const |function )/);
    out.set(n, src.slice(start, next < 0 ? undefined : start + 1 + next));
  }
  return out;
}

test("every relay call that writes is behind the gate, or behind the other side's confirmation of a removal", () => {
  const hs = handlers();
  assert.equal(hs.size, 12, `the handlers: ${[...hs.keys()].join(", ")}`);
  let sends = 0;
  for (const [name, body] of hs) {
    // ONE gate per handler that writes, so it is on every branch: a gate inside one branch would
    // satisfy "a gate somewhere above" for a send in the other branch.
    const writes = [...body.matchAll(SEND)].filter((m) => !REMOVAL.test(body.slice(m.index, m.index! + 200)) && !READ.test(body.slice(m.index, m.index! + 200)));
    if (writes.length) {
      assert.equal(body.match(/await gate\(/g)?.length ?? 0, 1, `${name}: exactly one gate`);
      assert.ok(body.indexOf("if (stop) return stop;") < writes[0]!.index!, `${name}: the gate comes before the first send`);
      assert.doesNotMatch(body.slice(0, body.indexOf("await gate(")), /\bif \([^)]*kind === "post"\) \{/, `${name}: the gate is not inside a branch`);
    }
    for (const m of body.matchAll(SEND)) {
      sends++;
      const before = body.slice(0, m.index);
      const removal = REMOVAL.test(body.slice(m.index, m.index! + 200));
      // A removal: after the other side's confirmation, or (an erased author's lost send) after the relay found it on Discord.
      if (removal) assert.match(before, /await (removedOnSite|goneOnDiscord|sentBefore|reactedOnDiscord)\(/, `${name}: a removal sent before the other side confirmed it`);
      else assert.match(before, /const stop = await gate\([\s\S]*if \(stop\) return stop;/, `${name}: a ${m[1]} call reachable without the gate`);
    }
  }
  assert.ok(sends >= 10, `only ${sends} relay calls found in the handlers — the scan is reading nothing`);
  // Outside the handlers the only relay calls are READS: goneOnDiscord (Discord's own word on a
  // removal) and sentBefore (what the relay already sent for a key; it never sends).
  const all = [...src.matchAll(SEND)].length;
  // ...and forgetLost, which only drops what the relay keeps for an erased person's lost send.
  const reads = ["goneOnDiscord", "sentBefore", "forgetLost", "reactedOnDiscord"].map((f) => {
    const body = new RegExp(`async function ${f}[\\s\\S]*?\\n {2}\\}`).exec(src)?.[0] ?? "";
    assert.match(body, { goneOnDiscord: /op: "gone"/, sentBefore: /op: "answered"/, forgetLost: /op: "forget"/, reactedOnDiscord: /op: "reacted"/ }[f]!, `${f} only reads (or forgets)`);
    return (body.match(SEND) ?? []).length;
  });
  assert.deepEqual(reads, [1, 1, 1, 1]);
  assert.equal(all, sends + 4, "a relay call outside the handlers");
});

test("the gate checks the ban (failing closed on an unknown bridge account), the word filter, a person's own flood, then the holds and the hourly limit, in that order", () => {
  const g = /async function gate\([\s\S]*?\n {2}\}/.exec(src)?.[0] ?? "";
  const at = (re: RegExp) => { const i = g.search(re); assert.ok(i >= 0, String(re)); return i; };
  assert.ok(at(/a\.ghost === undefined\) return \{ state: "retry"/) < at(/await discordBanned\(a\)/));
  assert.ok(at(/await siteBanned\(who\.author\)/) < at(/filtered\(text\)/));
  assert.ok(at(/filtered\(text\)/) < at(/await floodedWhenWritten\(/));
  // A person's own flood is judged before any hold, so one account cannot fill the queue while held.
  assert.ok(at(/await floodedWhenWritten\(/) < at(/await d\.locked\(\)/));
  assert.ok(at(/await d\.locked\(\)/) < at(/await overHourly\(/));
});

test("every claim picks its jobs ONCE (a MATERIALIZED pick): never `UPDATE … WHERE id IN (SELECT … LIMIT … FOR UPDATE SKIP LOCKED)`, which Postgres may run once per row of the table — quadratic, and able to claim MORE than its limit (measured: 3,000 waiting reactions, 3 s a claim, 25 claimed for 20)", () => {
  // The whole claim statements: from their pick to what they return.
  const claims = src.match(/picked AS MATERIALIZED \([\s\S]*?FOR UPDATE[\s\S]*?SKIP LOCKED\)\s*UPDATE site\.forum_mirror_jobs SET next_at = \$2::timestamptz FROM picked WHERE site\.forum_mirror_jobs\.id = picked\.id/g) ?? [];
  assert.equal(claims.length, 2, "the two claim statements (the others' and the creates'), each picking once");
  // Nowhere a lock taken inside an IN (…) the update re-runs per row.
  assert.doesNotMatch(src, /WHERE id IN \([\s\S]{0,800}?SKIP LOCKED/, "a claim re-run per row");
  // The reviewer's S4: the creates' pick re-checks, on the locked row itself, that it is still waiting
  // and due — a materialized ranking holds those conditions only as of its own reading, and READ
  // COMMITTED's re-check after a concurrent claim re-evaluates only the pick's own WHERE.
  const creates = claims.find((c) => c.includes("ranked r JOIN site.forum_mirror_jobs j"));
  assert.ok(creates, "the creates' pick");
  assert.match(creates!, /JOIN site\.forum_mirror_jobs j ON j\.id = r\.id[\s\S]*?WHERE j\.state = 'waiting' AND j\.next_at <= \$1::timestamptz[\s\S]*?FOR UPDATE OF j SKIP LOCKED/);
  // The pick is the only place FOR UPDATE … SKIP LOCKED appears.
  assert.equal((src.match(/SKIP LOCKED/g) ?? []).length, 2);
});

test("vacuity: the scan read the whole of mirror.ts", () => {
  assert.match(src.trimEnd(), /export type ForumMirror = ReturnType<typeof createForumMirror>;$/);
});
