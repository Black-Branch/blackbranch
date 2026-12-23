// A Discord GIF bridged by Out Of Your Element, mounted in a Community row: it shows as the GIF —
// a silent, looping, control-less video (or the picture, for a .gif), fetched through the site's
// GIF route — with no link text and no link-preview card. The same markup from a native user stays
// the link it is.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/components/bridgedGif.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../lib/testDom.ts";
import "../lib/testTsx.ts";

// Install values are read on first use. OOYE's own ghost template.
process.env.INSTALL_VALUES = JSON.stringify({
  "site.origin": "https://example.tv",
  "discordBridge.usernameTemplate": "_ooye_{{.Username}}",
  "discordBridge.displaynameTemplate": "{{or .Nick .GlobalName .Username}}",
});

// The row parses formatted_body with the browser's DOMParser; without one the sanitizer falls back
// to plain text, and the native/off-list cases below would not show the link a browser shows.
(globalThis as unknown as { DOMParser: unknown }).DOMParser = dom.window.DOMParser;

const { MatrixMessageRow } = await import("./MatrixMessageRow.tsx");
const { createRoot } = await import("react-dom/client");

const GHOST = "@_ooye_casey:example.tv";
const NATIVE = "@casey:example.tv";
const GIF_URL = "https://static.klipy.com/ii/00aa/b0/8f/neutralClip.mp4";
const PAGE_URL = "https://klipy.com/gifs/neutral-clip";
const TITLE = "A neutral title";
const PROXIED = `/api/matrix/media/gif?u=${encodeURIComponent(GIF_URL)}`;

const gifContent = (url = GIF_URL) => ({
  msgtype: "m.text",
  body: `[GIF] ${TITLE} ${url}`,
  format: "org.matrix.custom.html",
  formatted_body: `<blockquote>➿ <a href="${url}">${TITLE}</a></blockquote>`,
});

function ev(sender: string, content: Record<string, unknown>) {
  return {
    getId: () => "$g", getSender: () => sender, getType: () => "m.room.message",
    getTs: () => Date.UTC(2026, 10, 8, 17, 32, 0), isRedacted: () => false,
    getContent: () => content, getOriginalContent: () => content,
    isEncrypted: () => false, isDecryptionFailure: () => false, status: null,
  };
}
const room = {
  roomId: "!r:example.tv",
  client: { fetchRoomEvent: () => new Promise(() => {}), decryptEventIfNeeded: () => Promise.resolve(), getUser: () => null, getUserId: () => "@me:example.tv", on: () => {}, off: () => {}, removeListener: () => {} },
  getMember: (id: string) => ({ userId: id, name: "casey", rawDisplayName: "casey", getMxcAvatarUrl: () => null, events: {} }),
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
  return Promise.resolve(new Response(JSON.stringify({ title: "A card", siteName: "example" }), { status: 200, headers: { "content-type": "application/json" } }));
};
const tick = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });

async function mount(sender: string, content: Record<string, unknown>, editedContent?: Record<string, unknown>) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => {
    root.render(React.createElement(MatrixMessageRow as never, {
      ev: ev(sender, content), room, myUserId: "@me:example.tv", onReply: () => {}, onReact: () => {}, editedContent,
    }));
  });
  await tick();
  return { el, unmount: () => act(async () => { root.unmount(); el.remove(); }) };
}

function only(root: Element, sel: string): Element {
  const all = root.querySelectorAll(sel);
  assert.equal(all.length, 1, `exactly one ${sel} in the row`);
  return all[0]!;
}

test("a bridged GIF plays as a silent loop with no controls, through the site's route, named by its title", async () => {
  ogAsks.length = 0;
  const m = await mount(GHOST, gifContent());
  const v = only(m.el, "video");
  assert.equal(v.getAttribute("src"), PROXIED, "the site's route — the browser never asks the GIF host");
  assert.ok((v as HTMLVideoElement).muted, "muted");
  assert.equal(v.hasAttribute("loop"), true, "loops");
  assert.equal(v.hasAttribute("controls"), false, "no controls");
  assert.equal(v.getAttribute("aria-label"), TITLE);
  assert.equal(m.el.querySelector("a[href]"), null, "no link");
  assert.doesNotMatch(m.el.textContent ?? "", /klipy|https?:/, "the raw url is not shown");
  assert.doesNotMatch(m.el.textContent ?? "", /\[GIF\]|➿/, "nor the bridge's markers");
  assert.equal(m.el.querySelector("[data-link-card]"), null, "no link-preview card: the GIF is the embed");
  assert.equal(ogAsks.filter((u) => u.includes("/api/og")).length, 0, "no preview was even asked for");
  await m.unmount();
});

test("a bridged .gif shows as the picture, through the same route", async () => {
  const url = "https://media.tenor.com/x/neutral.gif";
  const m = await mount(GHOST, gifContent(url));
  const img = only(m.el, "img[data-bridged-gif]");
  assert.equal(img.getAttribute("src"), `/api/matrix/media/gif?u=${encodeURIComponent(url)}`);
  assert.equal(img.getAttribute("alt"), TITLE);
  assert.equal(m.el.querySelector("video"), null);
  await m.unmount();
});

test("the edit OOYE sends when Discord's embed lands turns the page link into the GIF", async () => {
  const original = { msgtype: "m.text", body: PAGE_URL, format: "org.matrix.custom.html", formatted_body: `<a href="${PAGE_URL}">${TITLE}</a>` };
  const m = await mount(GHOST, original, gifContent());
  assert.equal(only(m.el, "video").getAttribute("src"), PROXIED);
  assert.equal(m.el.querySelector("[data-link-card]"), null);
  await m.unmount();
});

test("a native user's identical markup is NOT a GIF: it stays a link (the site's own rules apply)", async () => {
  ogAsks.length = 0;
  const m = await mount(NATIVE, gifContent());
  // Inside a quote it is no preview candidate for anyone (linkPreviewSources.test.ts): a quote's
  // links are someone else's.
  assert.equal(ogAsks.filter((u) => u.includes("/api/og")).length, 0, "a quoted link gets no card");
  assert.equal(m.el.querySelector("video"), null, "no player for a native user");
  assert.equal(m.el.querySelector("img[data-bridged-gif]"), null);
  assert.ok(m.el.querySelector(`a[href="${GIF_URL}"]`), "the link is rendered as written");
  await m.unmount();
});

test("a ghost's GIF on a host off the list is NOT inlined: it stays a link", async () => {
  const off = "https://example.test/clip.mp4";
  const m = await mount(GHOST, gifContent(off));
  assert.equal(m.el.querySelector("video"), null);
  assert.ok(m.el.querySelector(`a[href="${off}"]`));
  await m.unmount();
});
