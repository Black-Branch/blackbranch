// A paid send the route REFUNDED (spend_failed, not_spoken) is over: the composer's next try is a
// new spend with a new spend id, as after a success. A send that threw without a refund (unconfirmed,
// a network error) keeps its id, so its retry replays on the server instead of charging twice.
// The real ChatInput, its send answered by a made-up onSendMessage that throws what
// useSendChatMessage throws.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/chat/composerSpendRefund.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";

const { dom, React, act, serveJson } = await import("../../lib/testDom.ts");
await import("../../lib/testTsx.ts");
serveJson({});
if (!dom.window.Element.prototype.scrollIntoView) dom.window.Element.prototype.scrollIntoView = () => {};
const { default: ChatInput } = await import("./ChatInput.tsx");
const { refundedSpend } = await import("../../lib/spendFailureCopy.ts");
const { createRoot } = await import("react-dom/client");

const noop = () => {};
const valueSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!;
const tick = (ms = 5) => new Promise<void>((r) => setTimeout(r, ms));

type Spend = { mode: string; spendId: string } | null | undefined;
async function mount(answers: Array<Error | null>) {
  const spends: Spend[] = [];
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(ChatInput, {
      replyTo: null, onClearReply: noop, onRestoreReply: noop, mentionCandidates: [], isMod: false,
      onSendMessage: async (_t: string, _r: unknown, _d: unknown, spend: Spend) => {
        spends.push(spend);
        const a = answers.shift();
        if (a) throw a;
        return null;
      },
      anchorToBottom: noop, matrixId: "@casey:site.test", canonicalId: null,
      onShowTimestampsChange: noop, onShowMatrixNameChange: noop, isPopout: false,
    }));
  });
  await act(async () => { await tick(30); });
  const box = host.querySelector("textarea") as HTMLTextAreaElement;
  assert.ok(box, "the composer's textarea mounted");
  box.focus();
  const send = async (text: string) => {
    await act(async () => {
      valueSetter.call(box, text);
      box.setSelectionRange(text.length, text.length);
      box.dispatchEvent(new dom.window.InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
      await tick();
    });
    await act(async () => {
      box.dispatchEvent(new dom.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "Enter" }));
      await tick(30);
    });
  };
  return { spends, send, unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}

test("refunded, the next paid send is a new spend; not refunded, the retry keeps its spend id", async () => {
  const m = await mount([
    refundedSpend("That couldn't be read aloud. Your points were refunded."),
    new Error("Couldn't confirm it went through — if it never appeared, ask a mod for a refund."),
    null,
    null,
  ]);
  try {
    await m.send("/highlight casey's first try");
    await m.send("/highlight casey's first try");
    await m.send("/highlight casey's first try");
    await m.send("/highlight another one");
    assert.equal(m.spends.length, 4, "every send reached onSendMessage");
    const ids = m.spends.map((s) => s?.spendId);
    assert.ok(ids.every((id) => typeof id === "string" && id.length >= 8), "each send carried a spend");
    assert.notEqual(ids[1], ids[0], "the try after a refund reused the refunded spend's id");
    assert.equal(ids[2], ids[1], "the retry after an unconfirmed send must replay, not charge again");
    assert.notEqual(ids[3], ids[2], "a confirmed spend burns its id");
  } finally { await m.unmount(); }
});
