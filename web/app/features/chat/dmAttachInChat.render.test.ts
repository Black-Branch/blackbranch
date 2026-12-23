// Task 84, item 5c (k, 2026-11-17: "in a dm within chat there should be an attachments button"). While a
// DM holds the live chat's box (the composer binding), the box offers the Community's attach flow into
// that conversation's room — the same module the Community box uses (composerAttachments.tsx), so an
// encrypted room gets ciphertext with its key inside the event. Unbound, or a draft with no room yet:
// no paperclip. A staged file never reaches the live chat's send.
//
// The real ChatInput on a stub Matrix client, published on the page's handle (matrixHandle.ts) as
// MatrixClientProvider publishes the running one.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/features/chat/dmAttachInChat.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dom, React, act, resetStorage, serveJson } from "../../lib/testDom.ts";
import { installResizeObserverStub } from "../../lib/testTsx.ts";
import { stripComments } from "../../lib/testSource.ts";

installResizeObserverStub();
(globalThis as unknown as { Image: unknown }).Image = class { naturalWidth = 64; naturalHeight = 48; onload: (() => void) | null = null; onerror: (() => void) | null = null; set src(_v: string) { queueMicrotask(() => this.onload?.()); } };
if (!dom.window.Element.prototype.scrollIntoView) dom.window.Element.prototype.scrollIntoView = () => {};
(dom.window.URL as unknown as { createObjectURL: unknown }).createObjectURL = () => "blob:x";
(dom.window.URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = () => {};
(globalThis.URL as unknown as { createObjectURL: unknown }).createObjectURL = () => "blob:x";
(globalThis.URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = () => {};

const { default: ChatInput } = await import("./ChatInput.tsx");
const { bindComposer, _resetComposerBindingForTests } = await import("../../lib/composerBinding.ts");
const { setMatrixHandle } = await import("../../lib/matrixHandle.ts");
const { createRoot } = await import("react-dom/client");

const noop = () => {};
const encrypted = { roomId: "!dm:site.test", currentState: { getStateEvents: (t: string) => (t === "m.room.encryption" ? [{}] : []) } };
const stub = { uploads: [] as { type: string; name: string }[], sent: [] as { roomId: string; type: string; content: Record<string, unknown> }[], liveSends: [] as string[], pings: 0 };
function reset() {
  stub.uploads = []; stub.sent = []; stub.liveSends = []; stub.pings = 0;
  _resetComposerBindingForTests();
  // The page's running client, as MatrixClientProvider publishes it (matrixHandle.ts).
  setMatrixHandle({
    client: {
      getUserId: () => "@me:site.test",
      getDeviceId: () => "DEV",
      getCrypto: () => undefined,
      getRooms: () => [],
      getUser: () => null,
      getAccountData: () => undefined,
      isGuest: () => false,
      getRoom: (id: string) => (id === encrypted.roomId ? encrypted : null),
      getMediaConfig: async () => ({ "m.upload.size": 10 * 1024 * 1024 }),
      uploadContent: async (_f: unknown, opts: { type: string; name: string }) => { stub.uploads.push(opts); return { content_uri: `mxc://site.test/u${stub.uploads.length}` }; },
      sendEvent: async (roomId: string, type: string, content: Record<string, unknown>) => { stub.sent.push({ roomId, type, content }); return { event_id: `$e${stub.sent.length}` }; },
      on: noop, off: noop, removeListener: noop,
    },
    status: "ready", startClient: async () => {},
  } as never);
}
const bindDm = (attach?: { roomId: string; onSent?: () => void; reply?: () => { eventId: string; senderUserId: string } | undefined }) => act(async () => {
  bindComposer({ kind: "sendTo", windowId: "dm:1", send: async () => {}, face: { label: "casey" }, onRelease: noop, ...(attach ? { attach } : {}) });
});
const settle = () => act(async () => { for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 0)); });

async function mount() {
  resetStorage();
  serveJson({});
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(ChatInput as never, {
      replyTo: null, onClearReply: noop, onRestoreReply: noop, mentionCandidates: [], isMod: false,
      onSendMessage: async (t: string) => { stub.liveSends.push(t); return null; }, anchorToBottom: noop,
      matrixId: "@me:site.test", canonicalId: null, onShowTimestampsChange: noop, onShowMatrixNameChange: noop, isPopout: false,
    }));
  });
  await settle();
  const clip = () => host.querySelector('button[aria-label="Attach a file"]') as HTMLButtonElement | null;
  return {
    host, clip,
    chips: () => [...host.querySelectorAll("[data-attachment-chip]")].map((c) => c.getAttribute("data-attachment-chip")),
    async pick(...files: File[]) {
      const input = host.querySelector('input[type="file"]') as HTMLInputElement;
      Object.defineProperty(input, "files", { value: files, configurable: true });
      await act(async () => { input.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
      await settle();
    },
    async enter() {
      const ta = host.querySelector("textarea.chat-input-field, textarea") as HTMLTextAreaElement;
      await act(async () => { ta.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
      await settle();
    },
    unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); },
  };
}
const png = (name = "photo.png") => new File([new Uint8Array(16)], name, { type: "image/png" });

test("the live chat's own box has no paperclip; a DM with a room holding it does", async () => {
  reset();
  const m = await mount();
  assert.equal(m.clip(), null, "a paperclip on the live chat — files only go into a conversation");
  await bindDm({ roomId: encrypted.roomId });
  assert.ok(m.clip(), "no attach button while a DM holds the box");
  assert.equal(m.clip()!.getAttribute("title"), "Attach a file");
  await m.unmount();
});

test("a draft DM (no room yet) offers no paperclip: its first typed line makes the room", async () => {
  reset();
  const m = await mount();
  await bindDm();
  assert.equal(m.clip(), null);
  await m.unmount();
});

test("pick → chip → Enter: the file goes into the DM's room as ciphertext (encrypted room), the other person is nudged, nothing reaches the live chat", async () => {
  reset();
  const m = await mount();
  let nudged = 0;
  await bindDm({ roomId: encrypted.roomId, onSent: () => { nudged++; } });
  await m.pick(png());
  assert.deepEqual(m.chips(), ["photo.png"], "the picked file waits as a chip");
  assert.equal(stub.uploads.length, 0, "nothing uploaded before Send");
  await m.enter();
  assert.equal(stub.sent.length, 1, "the file was not sent");
  const [line] = stub.sent;
  assert.equal(line!.roomId, encrypted.roomId, "into the conversation's room");
  assert.equal(line!.type, "m.room.message");
  assert.equal(line!.content.msgtype, "m.image");
  assert.equal(stub.uploads[0]!.type, "application/octet-stream", "an encrypted room uploads ciphertext");
  assert.equal(line!.content.url, undefined, "no plaintext url in an encrypted room");
  assert.match(String((line!.content.file as { url: string }).url), /^mxc:/, "the key rides inside the event");
  assert.equal(nudged, 1, "the other person is nudged once");
  assert.deepEqual(stub.liveSends, [], "a staged file went to the live chat's send");
  assert.deepEqual(m.chips(), [], "the chip is gone");
  await m.unmount();
});

test("retry and restart: the box taken by another conversation drops the staged file and the paperclip; bound again, it attaches again", async () => {
  reset();
  const m = await mount();
  await bindDm({ roomId: encrypted.roomId });
  await m.pick(png("a.png"));
  assert.deepEqual(m.chips(), ["a.png"]);
  // Another conversation (a draft, no room) takes the box: last bind wins.
  await act(async () => { bindComposer({ kind: "sendTo", windowId: "other", send: async () => {}, face: { label: "x" }, onRelease: noop }); });
  await settle();
  assert.equal(m.clip(), null, "a draft somewhere else still offers this room's paperclip");
  assert.deepEqual(m.chips(), [], "a file staged for one conversation followed the box elsewhere");
  await bindDm({ roomId: encrypted.roomId });
  await m.pick(png("b.png"));
  await m.enter();
  assert.equal(stub.sent.length, 1);
  assert.equal(stub.sent[0]!.content.filename, "b.png");
  await m.unmount();
});

test("one implementation: both composers use composerAttachments, and the DM window declares its room", () => {
  const read = (p: string) => stripComments(readFileSync(new URL(p, import.meta.url), "utf8"));
  const box = read("./ChatInput.tsx");
  const community = read("../../components/MatrixInput.tsx");
  for (const s of [box, community]) {
    assert.match(s, /useComposerAttachments\(\{/);
    assert.match(s, /<AttachButton att=\{att\}/);
    assert.match(s, /attachments=\{stagedFilesSlot\(att\)\}/);
    assert.doesNotMatch(s, /uploadContent|encryptAttachment/, "a second upload path");
  }
});

test("a reply on the DM's strip: the file answers that message, and the window hears the files went", async () => {
  reset();
  const m = await mount();
  let sent = 0;
  await bindDm({ roomId: encrypted.roomId, onSent: () => { sent++; }, reply: () => ({ eventId: "$asked:site.test", senderUserId: "@casey:site.test" }) });
  await m.pick(png());
  await m.enter();
  assert.equal(stub.sent.length, 1);
  assert.deepEqual(stub.sent[0]!.content["m.relates_to"], { "m.in_reply_to": { event_id: "$asked:site.test" } }, "the file is a reply");
  assert.deepEqual(stub.sent[0]!.content["m.mentions"], { user_ids: ["@casey:site.test"] });
  assert.equal(sent, 1, "the window clears its strip on this");
  await m.unmount();
});
