// A GIF sent from the Community composer (matrixGif.ts), mounted in a Community row: an m.text whose
// body is the GIPHY address and whose `io.blackbranch.gif` field holds the GIF. The row draws it from
// the field in the live chat's fixed box (times GIF size), loaded straight from GIPHY with no
// referrer, with no link card for the body address; with Show GIFs off it is the address as text,
// still without a card. A field the live chat's address rule refuses, or a body that is not the
// field's address, leaves an ordinary text row. And the event content a pick builds.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=3G node --test app/components/matrixGif.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../lib/testDom.ts";
import "../lib/testTsx.ts";

process.env.INSTALL_VALUES = JSON.stringify({ "site.origin": "https://example.tv" });
(globalThis as unknown as { DOMParser: unknown }).DOMParser = dom.window.DOMParser;
(globalThis as unknown as { CustomEvent: unknown }).CustomEvent = dom.window.CustomEvent;

const { MatrixMessageRow } = await import("./MatrixMessageRow.tsx");
const { matrixGifContent, matrixGif, MATRIX_GIF_KEY } = await import("../lib/matrixGif.ts");
const { createRoot } = await import("react-dom/client");

const SENDER = "@robin:example.tv";
const ID = "aB3dE5fG7hJ9kL1mN3";
const URL1 = `https://media1.giphy.com/media/${ID}/200.gif?cid=1a2b3c4d&rid=200.gif&ct=g`;
const PICK = { id: ID, title: "Happy Dance GIF by Made Up Studio", url: URL1, thumb: URL1, w: 356, h: 200 };

function ev(content: Record<string, unknown>) {
  return {
    getId: () => "$g", getSender: () => SENDER, getType: () => "m.room.message",
    getTs: () => Date.UTC(2026, 11, 10, 17, 32, 0), isRedacted: () => false,
    getContent: () => content, getOriginalContent: () => content,
    isEncrypted: () => false, isDecryptionFailure: () => false, status: null,
  };
}
const room = {
  roomId: "!r:example.tv",
  client: { fetchRoomEvent: () => new Promise(() => {}), decryptEventIfNeeded: () => Promise.resolve(), getUser: () => null, getUserId: () => "@me:example.tv", on: () => {}, off: () => {}, removeListener: () => {} },
  getMember: (id: string) => ({ userId: id, name: "robin", rawDisplayName: "robin", getMxcAvatarUrl: () => null, events: {} }),
  findEventById: () => undefined,
  currentState: { maySendRedactionForEvent: () => true },
  getLiveTimeline: () => ({ getEvents: () => [] }),
  getThreads: () => [],
  on: () => {}, off: () => {}, removeListener: () => {},
};

// Every /api/og ask answers with a card, so a card that is not drawn is one the row never asked for.
const ogAsks: string[] = [];
(globalThis as unknown as { fetch: unknown }).fetch = (u: string) => {
  ogAsks.push(String(u));
  return Promise.resolve(Response.json({ title: "A card", siteName: "example" }));
};
const tick = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });

async function mount(content: Record<string, unknown>) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => {
    root.render(React.createElement(MatrixMessageRow as never, {
      ev: ev(content), room, myUserId: "@me:example.tv", onReply: () => {}, onReact: () => {},
    }));
  });
  await tick();
  return { el, unmount: () => act(async () => { root.unmount(); el.remove(); }) };
}
const ogCount = () => ogAsks.filter((u) => u.includes("/api/og")).length;

test("a pick's event content: an ordinary m.text whose body is the GIPHY address, the GIF in the one field", () => {
  const c = matrixGifContent(PICK)!;
  assert.deepEqual(c, {
    msgtype: "m.text",
    body: URL1,
    [MATRIX_GIF_KEY]: { id: ID, url: URL1, w: 356, h: 200, title: "[Happy Dance GIF by Made Up Studio]" },
  });
  assert.equal(MATRIX_GIF_KEY, "io.blackbranch.gif");
  // A pick the live chat would refuse is never sent here either.
  assert.equal(matrixGifContent({ ...PICK, url: `https://media.example.test/media/${ID}/200.gif` }), null);
  assert.equal(matrixGifContent({ ...PICK, id: "not an id!" }), null);
});

test("the row draws the GIF from the field: GIPHY's address, no referrer, the fixed box, no link and no card", async () => {
  ogAsks.length = 0;
  const m = await mount(matrixGifContent(PICK)!);
  const box = m.el.querySelector("[data-chat-gif]") as HTMLElement | null;
  assert.ok(box, "no GIF drawn");
  const img = box.querySelector("img")!;
  assert.equal(img.getAttribute("src"), URL1, "the address was changed");
  assert.equal(img.getAttribute("referrerpolicy"), "no-referrer");
  assert.equal(img.getAttribute("alt"), "[Happy Dance GIF by Made Up Studio]");
  assert.equal(box.style.height, "calc(112px * var(--chat-gif-scale, 1))");
  assert.equal(m.el.querySelector("a[href]"), null, "the body's address is drawn as a link beside the GIF");
  assert.equal(m.el.querySelector("[data-link-card]"), null, "a link card for the GIF's own address");
  assert.equal(ogCount(), 0, "a preview was asked for the GIF's address");
  await m.unmount();
});

test("Show GIFs off: the address as text, and still no card", async () => {
  ogAsks.length = 0;
  dom.window.localStorage.setItem("chatStyle_gifs", "0");
  try {
    const m = await mount(matrixGifContent(PICK)!);
    assert.equal(m.el.querySelector("[data-chat-gif]"), null, "a GIF was drawn with Show GIFs off");
    assert.ok(m.el.querySelector(`a[href="${URL1}"]`), "the address is not shown");
    assert.equal(ogCount(), 0, "a card was asked for");
    await m.unmount();
  } finally {
    dom.window.localStorage.removeItem("chatStyle_gifs");
  }
});

test("a field the live chat's address rule refuses, or a body that is not the field's address: an ordinary text row", async () => {
  const good = matrixGifContent(PICK)! as Record<string, unknown>;
  const field = good[MATRIX_GIF_KEY] as Record<string, unknown>;
  const offRule = `https://media.example.test/media/${ID}/200.gif`;
  const cases: Record<string, unknown>[] = [
    { msgtype: "m.text", body: offRule, [MATRIX_GIF_KEY]: { ...field, url: offRule } },
    { msgtype: "m.text", body: `http://media1.giphy.com/media/${ID}/200.gif`, [MATRIX_GIF_KEY]: { ...field, url: `http://media1.giphy.com/media/${ID}/200.gif` } },
    { msgtype: "m.text", body: URL1, [MATRIX_GIF_KEY]: { ...field, id: "not an id!" } },
    { msgtype: "m.text", body: "words that hide behind a GIF", [MATRIX_GIF_KEY]: field },
    { msgtype: "m.notice", body: URL1, [MATRIX_GIF_KEY]: field },
  ];
  for (const c of cases) {
    assert.equal(matrixGif(c), null, JSON.stringify(c));
    const m = await mount(c);
    assert.equal(m.el.querySelector("[data-chat-gif]"), null, `drawn as a GIF: ${JSON.stringify(c)}`);
    const body = String(c.body);
    const shown = body.startsWith("http") ? !!m.el.querySelector(`a[href="${body}"]`) : (m.el.textContent ?? "").includes(body);
    assert.ok(shown, `the body is not shown as written: ${JSON.stringify(c)}`);
    await m.unmount();
  }
});
