// Task 89 item 3 — ticket #263, from a viewer with limited hand use who leans on voice-to-text: "When
// I hit send after voice to text, it only returns". Reproduced in headless Chromium on the throwaway
// pair (look/89-dictation.mjs): when the phone keyboard's Send/Enter reaches the box as the
// KEYBOARD'S OWN line break — a committed "\n" with no Enter key event, or a key with code 229 while
// dictated text is still composing — the box took a new line and nothing was sent. And on a
// computer, Enter confirming a CJK candidate (Chrome on a Mac: key "Enter" while composing) SENT the
// unconfirmed candidate. Rules now:
//   - a line break that did not come from Shift+Enter is the keyboard's Send: the line is sent, the
//     break never lands (beforeinput), and one that a composition already committed is taken out;
//   - Enter while composing (isComposing, or key code 229) belongs to the IME: never a send;
//   - desktop Enter sends and Shift+Enter is a line break, as before.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/chat/composerDictationSend.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "../../lib/testSource.ts";

const { dom, React, act, serveJson } = await import("../../lib/testDom.ts");
await import("../../lib/testTsx.ts");
serveJson({});
if (!dom.window.Element.prototype.scrollIntoView) dom.window.Element.prototype.scrollIntoView = () => {};
const { default: ChatInput } = await import("./ChatInput.tsx");
const { createRoot } = await import("react-dom/client");

const noop = () => {};
const valueSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!;
const tick = (ms = 5) => new Promise<void>((r) => setTimeout(r, ms));

async function mount() {
  const sent: string[] = [];
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(ChatInput, {
      replyTo: null, onClearReply: noop, onRestoreReply: noop, mentionCandidates: [], isMod: false,
      onSendMessage: async (t: string) => { sent.push(t); return null; }, anchorToBottom: noop, matrixId: "@someone:example.org", canonicalId: null,
      onShowTimestampsChange: noop, onShowMatrixNameChange: noop, isPopout: false,
    }));
  });
  await act(async () => { await tick(30); });
  const box = host.querySelector("textarea") as HTMLTextAreaElement;
  assert.ok(box, "the composer's textarea mounted");
  box.focus();
  return { host, box, sent, unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}

/** Text arriving the way dictation commits it: the value moves, then `input` fires — no key event. */
async function dictate(box: HTMLTextAreaElement, text: string, inputType = "insertText", isComposing = false) {
  await act(async () => {
    valueSetter.call(box, text);
    box.setSelectionRange(text.length, text.length);
    box.dispatchEvent(new dom.window.InputEvent("input", { bubbles: true, data: text, inputType, isComposing }));
    await tick();
  });
}
/** A beforeinput as the browser fires it; returns whether the default (the insert) was prevented. */
async function beforeInput(box: HTMLTextAreaElement, init: { inputType: string; data?: string | null; isComposing?: boolean }) {
  let prevented = false;
  await act(async () => {
    const e = new dom.window.InputEvent("beforeinput", { bubbles: true, cancelable: true, ...init });
    box.dispatchEvent(e);
    prevented = e.defaultPrevented;
    await tick(20);
  });
  return prevented;
}
async function keydown(box: HTMLTextAreaElement, init: { key: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number }) {
  let prevented = false;
  await act(async () => {
    const e = new dom.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: init.key, shiftKey: !!init.shiftKey, isComposing: !!init.isComposing });
    if (init.keyCode != null) Object.defineProperty(e, "keyCode", { value: init.keyCode });
    box.dispatchEvent(e);
    prevented = e.defaultPrevented;
    await tick(20);
  });
  return prevented;
}

test("REPRO: the phone keyboard's Send arriving as its own line break ('\\n', no Enter key) sends the dictated line", async () => {
  const m = await mount();
  try {
    await dictate(m.box, "hello from my voice");
    assert.equal(await beforeInput(m.box, { inputType: "insertText", data: "\n" }), true, "the break must not land");
    assert.deepEqual(m.sent, ["hello from my voice"]);
  } finally { await m.unmount(); }
});

test("REPRO: the same as an insertLineBreak (Enter with key code 229) sends", async () => {
  const m = await mount();
  try {
    await dictate(m.box, "second line by voice");
    assert.equal(await keydown(m.box, { key: "Unidentified", keyCode: 229 }), false, "a 229 key is the keyboard's, left alone");
    assert.equal(await beforeInput(m.box, { inputType: "insertLineBreak", data: null }), true);
    assert.deepEqual(m.sent, ["second line by voice"]);
  } finally { await m.unmount(); }
});

test("REPRO: a composition that commits WITH the line break (not cancellable): the break is taken out and the line sent", async () => {
  const m = await mount();
  try {
    await act(async () => { m.box.dispatchEvent(new dom.window.CompositionEvent("compositionstart", { bubbles: true, data: "" })); });
    await dictate(m.box, "still composing", "insertCompositionText", true);
    await dictate(m.box, "still composing\n", "insertCompositionText", true);
    await act(async () => { m.box.dispatchEvent(new dom.window.CompositionEvent("compositionend", { bubbles: true, data: "still composing\n" })); await tick(40); });
    assert.deepEqual(m.sent, ["still composing"]);
    assert.equal(m.box.value, "", "the box is empty after the send — no stray line break");
  } finally { await m.unmount(); }
});

test("CJK: Enter confirming a candidate (isComposing, or code 229) is never a send", async () => {
  const m = await mount();
  try {
    await dictate(m.box, "にほん", "insertCompositionText", true);
    assert.equal(await keydown(m.box, { key: "Enter", isComposing: true }), false, "Chrome on a Mac: key Enter while composing");
    assert.equal(await keydown(m.box, { key: "Enter", keyCode: 229 }), false, "Safari: key Enter, code 229");
    await act(async () => { m.box.dispatchEvent(new dom.window.CompositionEvent("compositionend", { bubbles: true, data: "日本" })); await tick(40); });
    assert.deepEqual(m.sent, []);
    assert.equal(await beforeInput(m.box, { inputType: "insertCompositionText", data: "日本", isComposing: true }), false, "a composition insert is left alone");
    assert.deepEqual(m.sent, []);
  } finally { await m.unmount(); }
});

test("desktop: Enter sends; Shift+Enter is a line break and sends nothing", async () => {
  const m = await mount();
  try {
    await dictate(m.box, "line one");
    assert.equal(await keydown(m.box, { key: "Enter", shiftKey: true }), false);
    assert.equal(await beforeInput(m.box, { inputType: "insertLineBreak", data: null }), false, "Shift+Enter's break lands");
    assert.deepEqual(m.sent, []);
    await dictate(m.box, "line one\ntwo");
    assert.equal(await keydown(m.box, { key: "Enter" }), true);
    assert.deepEqual(m.sent, ["line one\ntwo"]);
  } finally { await m.unmount(); }
});

test("retry: after a dictated line is sent, the next one sends too; a pasted text with breaks is left alone", async () => {
  const m = await mount();
  try {
    await dictate(m.box, "first");
    await beforeInput(m.box, { inputType: "insertText", data: "\n" });
    await dictate(m.box, "second");
    await beforeInput(m.box, { inputType: "insertText", data: "\n" });
    assert.deepEqual(m.sent, ["first", "second"]);
    assert.equal(await beforeInput(m.box, { inputType: "insertFromPaste", data: "a\nb" }), false);
    assert.deepEqual(m.sent, ["first", "second"]);
  } finally { await m.unmount(); }
});

test("restart: unmounting with a committed break pending leaves no stray timer or send", async () => {
  const m = await mount();
  await act(async () => { m.box.dispatchEvent(new dom.window.CompositionEvent("compositionend", { bubbles: true, data: "gone\n" })); });
  await m.unmount();
  await tick(40);
  assert.deepEqual(m.sent, []);
});

test("ChatInput.tsx is whole and wires the keyboard's Send through one place — vacuity anchor", () => {
  const raw = readFileSync(new URL("./ChatInput.tsx", import.meta.url), "utf8");
  assert.ok(raw.trimEnd().endsWith("}"), "ChatInput.tsx truncated");
  assert.match(stripComments(raw), /useKeyboardSendKey\(/);
});
