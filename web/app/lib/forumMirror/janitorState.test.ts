// The media janitor's one verdict (janitorState.ts): what the Forum card and the Doctor row both show.
// Run: node --test app/lib/forumMirror/janitorState.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { janitorState, janitorWords } from "./janitorState.ts";
import { DOCTOR } from "../doctor.generated.mjs";
import type { JanitorView } from "./mirror.ts";

const zero = { deleted: 0, gone: 0, notOurs: 0, limited: 0, notAllowed: 0, unsupported: 0, unreachable: 0, off: 0 };
const NOW = 1_800_000_000_000;
const v = (o: Partial<JanitorView> = {}): JanitorView => ({ ready: true, matches: true, accountsProblem: null, cap: 30, capHitAt: null, hour: zero, day: { ...zero, deleted: 3, gone: 1, notOurs: 2 }, ...o });

test("each state, in its order: no answer, no janitor, a refused accounts file, accounts that differ from the bridge's, a cap hit in the last day, no token, working", () => {
  assert.deepEqual(janitorState(false, v(), NOW), { state: "none" });
  assert.deepEqual(janitorState(true, null, NOW), { state: "off" });
  assert.deepEqual(janitorState(true, v({ accountsProblem: "p", matches: false, capHitAt: NOW }), NOW), { state: "refused", problem: "p" }, "a refusal says first");
  assert.deepEqual(janitorState(true, v({ matches: false, capHitAt: NOW }), NOW), { state: "mismatch" });
  assert.deepEqual(janitorState(true, v({ capHitAt: NOW - 3_600_000, hour: { ...zero, limited: 5 } }), NOW), { state: "capHit", capHitAt: NOW - 3_600_000, cap: 30, hourLimited: 5 });
  assert.equal(janitorState(true, v({ capHitAt: NOW - 86_400_001 }), NOW).state, "ok", "a hit older than a day is past");
  assert.deepEqual(janitorState(true, v({ ready: false }), NOW), { state: "noToken" });
  assert.deepEqual(janitorState(true, v(), NOW), { state: "ok", cap: 30, dayDeleted: 4, dayRefused: 2 });
});

test("the card's words: a warning for a refusal, a mismatch and a cap hit; plain words otherwise; nothing without an answer", () => {
  assert.equal(janitorWords({ state: "none" }, true), null);
  for (const s of [{ state: "refused", problem: "p" }, { state: "mismatch" }, { state: "capHit", capHitAt: NOW, cap: 30, hourLimited: 1 }] as const) assert.equal(janitorWords(s, false)!.warn, true, s.state);
  for (const s of [{ state: "off" }, { state: "noToken" }, { state: "ok", cap: 30, dayDeleted: 1, dayRefused: 0 }] as const) assert.equal(janitorWords(s, false)!.warn, false, s.state);
  assert.match(janitorWords({ state: "mismatch" }, true)!.text, /out of date/);
});

test("card_janitor_warns_while_the_mirror_is_on (the look at 390/1280, round 5): no janitor, or one without a usable token, is a warning while the mirror is on — copied files are waiting — and plain words while it is off; working stays plain either way", () => {
  for (const s of [{ state: "off" }, { state: "noToken" }] as const) {
    assert.equal(janitorWords(s, true)!.warn, true, `${s.state}, mirror on`);
    assert.equal(janitorWords(s, false)!.warn, false, `${s.state}, mirror off`);
  }
  assert.equal(janitorWords({ state: "ok", cap: 30, dayDeleted: 1, dayRefused: 0 }, true)!.warn, false);
});

test("card_janitor_refusal_reads_once (the look, round 5): the refusal's reason, a whole sentence of the janitor's own (it names the accounts file itself), is not nested in a second pair of brackets after the same words", () => {
  for (const problem of ["the accounts file may be written by others (group or world)", "no accounts file", "the accounts file's namespace is not one prefix (@<prefix>.*:<server>)"]) {
    const t = janitorWords({ state: "refused", problem }, true)!.text;
    assert.ok(t.includes(problem), "the reason as the janitor says it");
    assert.equal(t.split("accounts file").length - 1, problem.split("accounts file").length - 1 + 1, "the card names the file once, the reason its own way");
    assert.doesNotMatch(t, /\([^)]*\(/, "no bracket inside a bracket");
  }
});

test("the Doctor's row judges the same verdict: amber exactly where the card is, grey without a door or with the mirror off", () => {
  const judge = (enabled: boolean, view: JanitorView | null, answered = true) => {
    const rows = DOCTOR.evaluate({ host: null, hostState: "none", site: { forumJanitor: { enabled, janitor: janitorState(answered, view, NOW) } }, siteError: null }) as { id: string; status: string; open?: string }[];
    const row = rows.find((r) => r.id === "discord.janitor");
    assert.ok(row, "the row exists");
    assert.equal(row.open, "discord", "its fix opens the Discord page");
    return row.status;
  };
  assert.equal(judge(true, v(), false), "grey");
  assert.equal(judge(false, null), "grey");
  assert.equal(judge(true, null), "warn", "the mirror on, no janitor: files wait");
  for (const view of [v({ accountsProblem: "p" }), v({ matches: false }), v({ capHitAt: NOW - 60_000 })]) {
    assert.equal(judge(true, view), "warn");
    assert.equal(janitorWords(janitorState(true, view, NOW), true)!.warn, true, "the card agrees");
  }
  assert.equal(judge(true, v()), "ok");
  // Every state the card shows, the mirror on and off: the card is amber exactly where the Doctor is.
  for (const enabled of [true, false]) {
    for (const view of [null, v(), v({ ready: false }), v({ accountsProblem: "p" }), v({ matches: false }), v({ capHitAt: NOW - 60_000 })]) {
      const words = janitorWords(janitorState(true, view, NOW), enabled)!;
      assert.equal(words.warn, judge(enabled, view) === "warn", `mirror ${enabled ? "on" : "off"}, ${JSON.stringify(view && { ready: view.ready, matches: view.matches, accountsProblem: view.accountsProblem, capHitAt: view.capHitAt })}`);
    }
  }
});
