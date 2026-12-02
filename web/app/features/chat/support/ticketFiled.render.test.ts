// A viewer who files a ticket sees its number in the confirmation, so they can quote it (task 87,
// item 2). A real mount of the help desk's hook: the number the route answered is the one shown; a
// route that answers no number keeps the old line; a failed filing says so and shows no number.
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/features/chat/support/ticketFiled.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { mountHook } from "../../../lib/testDom.ts";
import "../../../lib/testTsx.ts";
import { setSupportFacts } from "../../../lib/support/flows.ts";

const { useSupportConversation } = await import("./useSupportConversation.ts");
setSupportFacts({ off: [], purchasable: true, subscriptions: true, tts: true, freeText: true });

async function desk(onTicket: () => Promise<number | null | void>) {
  const h = await mountHook(() => useSupportConversation({ onReport: async () => {}, onTicket, onFreeText: async () => "an answer" }));
  await h.act(() => h.current.open("hi"));
  return h;
}
const lastBot = (h: Awaited<ReturnType<typeof desk>>) => [...(h.current.state?.msgs ?? [])].reverse().find((m) => m.role === "bot")?.text;

test("a typed bug report: the confirmation names the ticket's number", async () => {
  const h = await desk(async () => 261);
  await h.act(() => h.current.pick("report-bug"));
  await h.act(() => h.current.sendText("The player froze."));
  assert.match(lastBot(h)!, /^Filed as ticket #261\. .*Quote #261/);
  await h.unmount();
});

test("the 'file that as a bug' chip: the confirmation names the number too", async () => {
  const h = await desk(async () => 262);
  await h.act(() => h.current.sendText("why does the player freeze"));
  await h.act(() => h.current.pick("file-last-bug"));
  await h.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.match(lastBot(h)!, /#262/);
  await h.unmount();
});

test("no number answered: the old line; a failure: no number at all", async () => {
  const h = await desk(async () => null);
  await h.act(() => h.current.pick("report-bug"));
  await h.act(() => h.current.sendText("The player froze."));
  assert.equal(lastBot(h), "Filed. A human reads these — expect a follow-up if it needs one.");
  await h.unmount();
  const f = await desk(async () => { throw new Error("failed"); });
  await f.act(() => f.current.pick("report-bug"));
  await f.act(() => f.current.sendText("The player froze."));
  assert.doesNotMatch(lastBot(f)!, /#/);
  await f.unmount();
});
