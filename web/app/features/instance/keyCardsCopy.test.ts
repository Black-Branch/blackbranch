// The Admin Panel's rows, read as source: no explainer text (task 101) — a locked value is its lock
// mark, a pending restart its state word and button; the anchor at the top reads to the end.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(import.meta.dirname, "KeyCards.tsx"), "utf8");

test("read to the end (anchor)", () => {
  // Re-pinned by task 88: the card is its own component (KeyCard); KeyCards ends by drawing one per group.
  // Re-pinned by task 103: a card no longer takes the place's name (its head never hides).
  // Re-pinned by the subtitle translation job: a card may carry a figure that is not a setting (extras).
  assert.match(src, /return <KeyCard key=\{g\.id\} g=\{g\} keys=\{keys\} view=\{view\} guides=\{mine\} onChanged=\{onChanged\} note=\{note\} extra=\{extras\?\.\[g\.id\]\} \/>;\s*\}\)\}\s*<\/>\s*\);\s*\}\s*$/);
});

// Re-pinned by task 101 (no explainer text in the product): a locked value is its name, its value
// and the lock mark — no line on where it is changed, no "?" with server instructions.
test("a locked value says nothing about the server: no instructions, no blackbranch, no environment names", () => {
  assert.doesNotMatch(src, /Set on the server/);
  assert.doesNotMatch(src, /blackbranch (set|restart)/);
  assert.doesNotMatch(src, /&apos;s environment/);
  assert.doesNotMatch(src, /LockedHelp/);
  assert.match(src, /const locked = \(k: KeyView\) => k\.tier === "install" \|\| !!g\.readOnly \|\| lockedByServer\(k\);/, "an env-set value is locked like an install value");
});

test("a pending restart is a state word and the Restart button — never a list of when each service applies", () => {
  assert.doesNotMatch(src, /at its next restart/);
  assert.doesNotMatch(src, /at once \(the next page load\)/);
  assert.match(src, /<StateLabel tone="warn">Waiting for a restart<\/StateLabel>/);
  assert.match(src, /postJson\("\/api\/admin\/restart", \{ service \}\)/);
  assert.match(src, /<PendingRestart pending=\{pend\} canRestart=\{view\.canRestart === true\}/);
});

test("a row is its name and its control: no hint, no \"?\", no help content; a disagreement is a state word", () => {
  assert.doesNotMatch(src, /HelpButton|hintShown|const more = \(/);
  assert.doesNotMatch(src, /ServiceChips|Where each service gets it/);
  assert.match(src, /<StateLabel tone="warn"><span data-disagree>Not the same everywhere<\/span><\/StateLabel>/);
  assert.doesNotMatch(src, /Pending restart — saved settings/);
});
