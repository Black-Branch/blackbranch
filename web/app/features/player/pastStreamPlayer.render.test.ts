// A past stream in the site's player, rendered: on the server (as Next renders the main page, no
// window) for a stream PeerTube recorded in two pieces and for one only YouTube has; then in a DOM
// against a fake PeerTube embed (messages from the frame's own window and origin), where a seek
// asked from outside (a chapter in the band) inside the piece playing seeks it, to another piece
// loads that piece at its offset, the end of a piece skips the gap to the next, and choosing
// another platform in Watch on plays that platform's recording at the same moment.
// Run: node --test app/features/player/pastStreamPlayer.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { React, act, dom } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
import type { PastStream } from "../../lib/pastStreams.ts";
import { firstFrame, type Recording, type RecordingPlatform } from "../../lib/replayClock.ts";

const { PastStreamPlayer } = await import("@/app/features/player/PastStreamPlayer");
const { seekReplay, useReplayPlatform, useReplayT } = await import("@/app/lib/replayState");
const { renderToString } = await import("react-dom/server");
const { createRoot } = await import("react-dom/client");

const PT = "https://video.example.test";
const ZERO = Date.parse("2026-11-02T20:00:00.000Z");
/** A recording whose first frame falls `at` seconds into the stream (the clock's start figure added back). */
const rec = (platform: RecordingPlatform, recordingId: string, at: number, length: number | null): Recording => {
  const r: Recording = { platform, recordingId, reportedStart: ZERO + at * 1000, reportedEnd: null, length, unsure: false };
  return { ...r, reportedStart: r.reportedStart + (r.reportedStart - firstFrame(r)) };
};
const streamOf = (recordings: Recording[], chapters: PastStream["chapters"]): PastStream => ({
  streamId: "s-1", title: "A made-up stream", startedAt: new Date(ZERO).toISOString(), zero: ZERO, length: 3600, recordings,
  pieces: recordings.map((r) => ({ platform: r.platform, recordingId: r.recordingId, at: (firstFrame(r) - ZERO) / 1000, length: r.length })),
  chapters, transcriptLangs: [],
});
const CHAPTERS = [{ t: 0, title: "Opening" }, { t: 600, title: "The first subject" }, { t: 2400, title: "Questions" }];
const twoPieces = streamOf([rec("peertube", "uuid-one", 0, 1500), rec("peertube", "uuid-two", 1800, 1800)], CHAPTERS);
const youtubeOnly = streamOf([rec("youtube", "abcdefghijk", 0, null)], []);
const both = streamOf([rec("peertube", "uuid-one", 0, 3600), rec("youtube", "abcdefghijk", 0, null)], CHAPTERS);

const el = (stream: PastStream, startAt: number | null, prefer: RecordingPlatform = "peertube") =>
  React.createElement(PastStreamPlayer, { stream, peertubeOrigin: PT, startAt, prefer });

function serverRender(stream: PastStream, startAt: number | null): string {
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, document: g.document };
  delete g.window;
  delete g.document;
  try {
    return renderToString(el(stream, startAt));
  } finally {
    g.window = saved.window;
    g.document = saved.document;
  }
}

const srcOf = (html: string) => /<iframe[^>]*src="([^"]+)"/.exec(html)?.[1]?.replaceAll("&amp;", "&") ?? "";

test("server render, PeerTube pieces: the embed without PeerTube's title and link, at ?t='s offset; the frame alone, no bar of the site's in the video box", () => {
  const html = serverRender(twoPieces, 2000);
  const src = srcOf(html);
  assert.ok(src.startsWith(`${PT}/videos/embed/uuid-two?`), src);
  const q = new URL(src).searchParams;
  assert.deepEqual([q.get("api"), q.get("title"), q.get("warningTitle"), q.get("peertubeLink"), q.get("start")], ["1", "0", "0", "0", "200"]);
  assert.doesNotMatch(html, /type="range"|data-gap|data-chapter-tick/, "the position bar is the band's, never the video box's");
  assert.doesNotMatch(html, /Share|<nav/, "no page chrome: the band and the bars around the player carry the rest");
});

test("in the page: the frame fills the video box, as the live player's does", async () => {
  const m = await mount(el(twoPieces, null));
  try {
    const root = m.host.firstElementChild!;
    assert.equal(root.className, "absolute inset-0", "the player is the whole box");
    const wrap = m.frame().parentElement!;
    assert.ok(wrap.parentElement === root, "the frame's box sits straight in it");
    assert.equal(wrap.className, "absolute inset-0");
    assert.match(m.frame().className, /absolute inset-0 h-full w-full/);
    assert.equal(m.host.querySelector('input[type="range"]'), null);
  } finally {
    await m.done();
  }
});

test("server render, YouTube only: YouTube's embed from the moment asked", () => {
  const html = serverRender(youtubeOnly, 75);
  const src = srcOf(html);
  assert.ok(src.startsWith("https://www.youtube.com/embed/abcdefghijk?"), src);
  assert.equal(new URL(src).searchParams.get("start"), "75");
});

async function mount(element: React.ReactElement) {
  const doc = dom.window.document;
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(element); });
  return {
    host, root,
    frame: () => host.querySelector("iframe")!,
    async done() { await act(async () => { root.unmount(); }); host.remove(); },
  };
}

test("in the page: a seek asked from outside stays in the piece, loads the other piece, and a piece's end skips the gap", async () => {
  const m = await mount(el(twoPieces, null));
  try {
    const posted: Record<string, unknown>[] = [];
    const tap = () => {
      (m.frame().contentWindow as unknown as { postMessage: (d: string) => void }).postMessage = (d: string) => { posted.push(JSON.parse(d)); };
    };
    const fromEmbed = (msg: object) => act(async () => {
      dom.window.dispatchEvent(new dom.window.MessageEvent("message", { data: JSON.stringify(msg), origin: PT, source: m.frame().contentWindow }));
    });
    tap();
    assert.ok(m.frame().src.startsWith(`${PT}/videos/embed/uuid-one?`));
    await fromEmbed({ method: "peertube::__ready", params: { type: "publish-request", publish: [] } });
    assert.ok(posted.some((x) => x.method === "peertube::__ready"), "the handshake was answered");

    await act(async () => { seekReplay(600); });
    assert.deepEqual(posted.filter((x) => x.method === "peertube::seek").map((x) => x.params), [600], "the same piece seeks");

    // Another piece: the frame is loaded again with that piece, 600 s into it.
    await act(async () => { seekReplay(2400); });
    assert.ok(m.frame().src.startsWith(`${PT}/videos/embed/uuid-two?`), m.frame().src);
    assert.equal(new URL(m.frame().src).searchParams.get("start"), "600");

    // Back to the first piece, which then plays to its end: the gap is skipped to the second's start.
    await act(async () => { seekReplay(0); });
    assert.ok(m.frame().src.includes("/uuid-one?"));
    tap();
    await fromEmbed({ method: "peertube::playbackStatusUpdate", params: { position: 1500, duration: 1500, volume: 1, playbackState: "playing" } });
    await fromEmbed({ method: "peertube::playbackStatusChange", params: "ended" });
    assert.ok(m.frame().src.includes("/uuid-two?"), m.frame().src);
    assert.equal(new URL(m.frame().src).searchParams.get("start"), "0");
  } finally {
    await m.done();
  }
});

test("playing on across a 60 s hole: the next recording of the same platform, never another platform", async () => {
  const holed = streamOf([rec("peertube", "uuid-one", 0, 1500), rec("peertube", "uuid-two", 1560, 2040), rec("youtube", "abcdefghijk", 0, null)], []);
  const m = await mount(el(holed, 1400, "peertube"));
  try {
    const fromEmbed = (msg: object) => act(async () => {
      dom.window.dispatchEvent(new dom.window.MessageEvent("message", { data: JSON.stringify(msg), origin: PT, source: m.frame().contentWindow }));
    });
    (m.frame().contentWindow as unknown as { postMessage: (d: string) => void }).postMessage = () => {};
    assert.ok(m.frame().src.includes("/uuid-one?"));
    await fromEmbed({ method: "peertube::__ready", params: { type: "publish-request", publish: [] } });
    await fromEmbed({ method: "peertube::playbackStatusUpdate", params: { position: 1500, duration: 1500, volume: 1, playbackState: "playing" } });
    await fromEmbed({ method: "peertube::playbackStatusChange", params: "ended" });
    assert.ok(m.frame().src.includes("/uuid-two?"), m.frame().src);
    assert.equal(new URL(m.frame().src).searchParams.get("start"), "0");
  } finally {
    await m.done();
  }
});

test("a chosen platform starting 8 s late opens the stream on that platform, from its first frame", async () => {
  const late = streamOf([rec("peertube", "uuid-one", 0, 3600), rec("youtube", "abcdefghijk", 8, null)], []);
  const m = await mount(el(late, null, "youtube"));
  try {
    const src = m.frame().src;
    assert.ok(src.startsWith("https://www.youtube.com/embed/abcdefghijk?"), src);
    assert.equal(new URL(src).searchParams.get("start"), "0");
  } finally {
    await m.done();
  }
});

test("Watch on: another platform plays the same moment (± 1 s), and the platform playing is published", async () => {
  let seen: { platform: string | null; t: number } = { platform: null, t: 0 };
  function Probe() {
    seen = { platform: useReplayPlatform(), t: useReplayT() };
    return null;
  }
  const page = (prefer: RecordingPlatform) => React.createElement(React.Fragment, null, el(both, 1000, prefer), React.createElement(Probe));
  const m = await mount(page("peertube"));
  try {
    assert.ok(m.frame().src.startsWith(`${PT}/videos/embed/uuid-one?`));
    assert.equal(new URL(m.frame().src).searchParams.get("start"), "1000");
    assert.deepEqual(seen, { platform: "peertube", t: 1000 });
    await act(async () => { m.root.render(page("youtube")); });
    const src = m.frame().src;
    assert.ok(src.startsWith("https://www.youtube.com/embed/abcdefghijk?"), src);
    // YouTube's recording begins at the stream's zero on the clock: the same moment is 1000 s in.
    assert.ok(Math.abs(Number(new URL(src).searchParams.get("start")) - 1000) <= 1, src);
    assert.equal(seen.platform, "youtube");
    assert.ok(Math.abs(seen.t - 1000) <= 1);
  } finally {
    await m.done();
  }
});

test("Watch on: a platform chosen that lacks the moment leaves the recording playing, and it still seeks", async () => {
  const lateYouTube = streamOf([rec("peertube", "uuid-one", 0, 3600), rec("youtube", "abcdefghijk", 600, null)], CHAPTERS);
  const m = await mount(el(lateYouTube, 100, "peertube"));
  try {
    const posted: Record<string, unknown>[] = [];
    (m.frame().contentWindow as unknown as { postMessage: (d: string) => void }).postMessage = (d: string) => { posted.push(JSON.parse(d)); };
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.MessageEvent("message", {
        data: JSON.stringify({ method: "peertube::__ready", params: { type: "publish-request", publish: [] } }), origin: PT, source: m.frame().contentWindow,
      }));
    });
    const frame = m.frame();
    // YouTube's recording begins 600 s in: the moment (100 s) stays on PeerTube, in the same frame.
    await act(async () => { m.root.render(el(lateYouTube, 100, "youtube")); });
    assert.ok(m.frame() === frame, "the same frame");
    await act(async () => { seekReplay(200); });
    assert.deepEqual(posted.filter((x) => x.method === "peertube::seek").map((x) => x.params), [200], "the recording playing still seeks");
  } finally {
    await m.done();
  }
});

// ── muted or not is the visit's (visitMute.ts) ──────────────────────────────

test("the visit's first player starts as the setting; after one left unmuted, the frame starts unmuted (PeerTube cannot be unmuted later)", async () => {
  const { newVisit, leaveMuted } = await import("@/app/lib/visitMute");
  newVisit();
  const muted = (src: string) => new URL(src).searchParams.get("muted");
  const first = await mount(React.createElement(PastStreamPlayer, { stream: twoPieces, peertubeOrigin: PT, startAt: null, startMuted: true }));
  try {
    assert.equal(muted(first.frame().src), "1", "the setting");
  } finally {
    await first.done();
  }
  // The setting read after the first render (the server's render cannot read it): the frame follows it.
  const late = await mount(React.createElement(PastStreamPlayer, { stream: twoPieces, peertubeOrigin: PT, startAt: null, startMuted: false }));
  try {
    assert.equal(muted(late.frame().src), null);
    await act(async () => { late.root.render(React.createElement(PastStreamPlayer, { stream: twoPieces, peertubeOrigin: PT, startAt: null, startMuted: true })); });
    assert.equal(muted(late.frame().src), "1", "the setting, once read");
  } finally {
    await late.done();
  }
  leaveMuted(false); // the viewer unmuted the player before
  const next = await mount(React.createElement(PastStreamPlayer, { stream: twoPieces, peertubeOrigin: PT, startAt: 100, startMuted: true }));
  try {
    assert.equal(muted(next.frame().src), null, "as the last was left");
    assert.equal(new URL(next.frame().src).searchParams.get("start"), "100", "at the same place");
  } finally {
    await next.done();
    newVisit();
  }
});

// ── where the device left a stream (replayResume.ts) ────────────────────────

test("opened again without ?t=: where this device left it, on whichever recording holds that moment; ?t= wins", async () => {
  dom.window.localStorage.setItem("replay_positions", JSON.stringify([["s-1", 2000]]));
  const m = await mount(el(twoPieces, null));
  try {
    assert.ok(m.frame().src.startsWith(`${PT}/videos/embed/uuid-two?`), m.frame().src);
    assert.equal(new URL(m.frame().src).searchParams.get("start"), "200");
  } finally {
    await m.done();
  }
  // Inside the recording already loading: the frame is loaded again there, never sought before
  // the player is ready (a seek then is lost: on the preview PeerTube played from 0).
  dom.window.localStorage.setItem("replay_positions", JSON.stringify([["s-1", 600]]));
  const same = await mount(el(twoPieces, null));
  try {
    assert.ok(same.frame().src.includes("/uuid-one?"));
    assert.equal(new URL(same.frame().src).searchParams.get("start"), "600");
  } finally {
    await same.done();
  }
  const linked = await mount(el(twoPieces, 100));
  try {
    assert.ok(linked.frame().src.includes("/uuid-one?"));
    assert.equal(new URL(linked.frame().src).searchParams.get("start"), "100", "a copied link's moment, not the remembered one");
  } finally {
    await linked.done();
  }
  dom.window.localStorage.clear();
});

test("the end is where the recordings end, not the stream's length: a place in their last 30 s starts at 0", async () => {
  // A stream of 1000 s whose one recording ends at 920 (the timeline lets it end short of the length).
  const short: PastStream = { ...streamOf([rec("peertube", "uuid-one", 0, 920)], []), length: 1000 };
  const startAtKept = async (kept: number) => {
    dom.window.localStorage.setItem("replay_positions", JSON.stringify([["s-1", kept]]));
    const m = await mount(el(short, null));
    try {
      return new URL(m.frame().src).searchParams.get("start");
    } finally {
      await m.done();
      dom.window.localStorage.clear();
    }
  };
  assert.equal(await startAtKept(919), "0", "watched to the end: from the beginning, not the recording's end screen");
  assert.equal(await startAtKept(800), "800");
});

test("the place is kept once the player has said where it is, and when the page is left", async () => {
  dom.window.localStorage.clear();
  const m = await mount(el(twoPieces, null));
  try {
    (m.frame().contentWindow as unknown as { postMessage: (d: string) => void }).postMessage = () => {};
    const fromEmbed = (msg: object) => act(async () => {
      dom.window.dispatchEvent(new dom.window.MessageEvent("message", { data: JSON.stringify(msg), origin: PT, source: m.frame().contentWindow }));
    });
    const kept = () => dom.window.localStorage.getItem("replay_positions");
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event("pagehide")); });
    assert.equal(kept(), null, "nothing heard yet: the opening second is not kept");
    await fromEmbed({ method: "peertube::__ready", params: { type: "publish-request", publish: [] } });
    await fromEmbed({ method: "peertube::playbackStatusUpdate", params: { position: 900, duration: 1500, volume: 1, playbackState: "playing" } });
    await act(async () => { await new Promise((r) => setTimeout(r, 600)); }); // one read of the player
    assert.deepEqual(JSON.parse(kept()!), [["s-1", 900]], "kept as it plays");
    await fromEmbed({ method: "peertube::playbackStatusUpdate", params: { position: 905, duration: 1500, volume: 1, playbackState: "playing" } });
    await act(async () => { await new Promise((r) => setTimeout(r, 600)); });
    await act(async () => { dom.window.dispatchEvent(new dom.window.Event("pagehide")); });
    assert.deepEqual(JSON.parse(kept()!), [["s-1", 905]], "and when the page is left");
  } finally {
    await m.done();
    dom.window.localStorage.clear();
  }
});
