// `/poll`, driven through the REAL command runner: it opens the poll dialog and sends nothing.
// Run: node --test app/lib/commands/pollCommand.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import "../testTsx.ts"; // resolves run.ts's extensionless and "@/" imports

const { createCommandRunner } = await import("./run.ts");

const viewer = { isMod: false, isAdmin: false };

function runner(withDialog: boolean) {
  const out = { opened: 0, errors: [] as (string | null)[], fetches: 0 };
  globalThis.fetch = (async () => { out.fetches++; return new Response("{}"); }) as typeof fetch;
  const { runCommand } = createCommandRunner({
    setSendError: (m) => out.errors.push(m),
    showNotice: () => {},
    openPoll: withDialog ? () => { out.opened++; } : undefined,
  });
  return { runCommand, out };
}

test("/poll opens the poll dialog for a plain viewer, sends no chat line and calls no route", async () => {
  const { runCommand, out } = runner(true);
  const outcome = await runCommand("/poll", viewer);
  assert.deepEqual(outcome, { kind: "handled" }, "handled: the typed line is not sent as chat");
  assert.equal(out.opened, 1);
  assert.equal(out.fetches, 0, "starting the poll is the dialog's job, not the command's");
  assert.deepEqual(out.errors.filter(Boolean), []);
});

test("/poll in a composer without the dialog says so and opens nothing", async () => {
  const { runCommand, out } = runner(false);
  const outcome = await runCommand("/poll", viewer);
  assert.deepEqual(outcome, { kind: "handled" });
  assert.equal(out.opened, 0);
  assert.equal(out.errors.filter(Boolean).length, 1);
  assert.match(String(out.errors.find(Boolean)), /poll/i);
});
