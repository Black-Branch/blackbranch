// A past stream plays in the site's own player, never on a page of its own. The real StreamView,
// mounted: an address naming a stream opens on it in the server render (the Replay item in the
// mode bar, the stream's title and line in the bar under the video); a pick from the VODs list
// swaps the player in place with no navigation and puts the stream in the address; going live
// during a replay lights Live and leaves the replay playing; the band holds the position bar (never
// the video box), is inert while folded, and draws a box only with content; picking Live takes the
// address back to the plain page.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/components/replayInPlayer.render.test.ts
import "../lib/testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../lib/testDom.ts";
import "../lib/testTsx.ts";
import type { PastStream } from "../lib/pastStreams.ts";
import type { Vod } from "../lib/vods.ts";
import { firstFrame, type Recording, type RecordingPlatform } from "../lib/replayClock.ts";

const { default: StreamView } = await import("@/app/components/StreamView");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
const { renderToString } = await import("react-dom/server");
const { createRoot } = await import("react-dom/client");

const PT = "https://video.example.test";
const ZERO = Date.parse("2026-12-09T20:00:00.000Z");
const rec = (platform: RecordingPlatform, recordingId: string, length: number | null): Recording => {
  const r: Recording = { platform, recordingId, reportedStart: ZERO, reportedEnd: null, length, unsure: false };
  return { ...r, reportedStart: ZERO + (ZERO - firstFrame(r)) };
};
const streamOf = (streamId: string, title: string, recordings: Recording[], chapters: PastStream["chapters"]): PastStream => ({
  streamId, title, startedAt: new Date(ZERO).toISOString(), zero: ZERO, length: 7200, recordings,
  pieces: recordings.map((r) => ({ platform: r.platform, recordingId: r.recordingId, at: 0, length: r.length })),
  chapters, transcriptLangs: [],
});
const RICH = streamOf("s-rich", "A made-up stream", [rec("peertube", "uuid-a", 7200), rec("youtube", "ytvideo0001", null)],
  [{ t: 0, title: "Opening" }, { t: 3000, title: "A second subject" }]);
const BARE = streamOf("s-bare", "A bare made-up stream", [rec("peertube", "uuid-b", 7200)], []);
const VODS: Vod[] = [
  { id: "stream:s-rich", title: RICH.title, duration: "2:00:00", when: "2 days ago", streamId: "s-rich", youtubeId: null },
  { id: "stream:s-bare", title: BARE.title, duration: "2:00:00", when: "3 days ago", streamId: "s-bare", youtubeId: null },
  { id: "mirrorvid01", title: "An older made-up broadcast", duration: "3:00:00", when: "1 month ago" },
  { id: "stream:s-gone", title: "A made-up stream that will not read", duration: "1:00:00", when: "4 days ago", streamId: "s-gone", youtubeId: null },
];
const GONE = streamOf("s-gone", "A made-up stream that will not read", [rec("peertube", "uuid-g", 3600)], []);
/** How `/api/streams/s-gone` answers. */
let goneRead: "404" | "network" | "ok" = "404";

// The network: the stream reads answer, the status poll answers what `liveNow` says, the rest is 404.
let liveNow = false;
const fetched: string[] = [];
(globalThis as Record<string, unknown>).fetch = async (input: RequestInfo | URL) => {
  const u = new URL(String(input), "https://example.org");
  fetched.push(u.pathname);
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  if (u.pathname === "/api/streams/s-rich") return json({ stream: RICH, peertube: PT });
  if (u.pathname === "/api/streams/s-bare") return json({ stream: BARE, peertube: PT });
  if (u.pathname === "/api/streams/s-gone") {
    if (goneRead === "network") throw new TypeError("Failed to fetch");
    if (goneRead === "ok") return json({ stream: GONE, peertube: PT });
  }
  if (u.pathname.startsWith("/api/stream/status")) return json({ live: liveNow, community: null, communities: [], loopVideos: [] });
  return json({}, 404);
};
// No real socket: the chat column connects to nothing here.
(dom.window as unknown as { WebSocket: unknown }).WebSocket = class { close() {} addEventListener() {} removeEventListener() {} send() {} };
(globalThis as Record<string, unknown>).WebSocket = (dom.window as unknown as { WebSocket: unknown }).WebSocket;
// The page's own events and observers are the page's (jsdom has no layout: observers see nothing).
class NoObserver { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
(dom.window as unknown as Record<string, unknown>).ResizeObserver = NoObserver;
Object.assign(globalThis, {
  Event: dom.window.Event, CustomEvent: dom.window.CustomEvent, self: dom.window,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  MutationObserver: dom.window.MutationObserver, ResizeObserver: NoObserver,
});
(dom.window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const props = (over: Record<string, unknown> = {}) => ({
  isLive: false, vods: VODS, ytChannelId: "", twitchChannel: "chan", spChannel: "", streamTitle: "", viewerCount: null,
  initialYtVideoId: null, initialLiveness: { at: 0, platforms: {} }, followerCount: null, donateUrl: null, subscribeUrl: "",
  streamerAvatar: null, streamerName: "A Streamer", isSignedIn: false, userId: null, canonicalId: null, isMod: false,
  ...over,
});
const page = (over: Record<string, unknown> = {}) =>
  React.createElement(AppRouterContext.Provider, { value: router as never }, React.createElement(StreamView, props(over) as never));

const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

test("server render of `?stream=`: the replay is open, named in the mode bar and the bar under the video", () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { window: g.window, document: g.document };
  delete g.window;
  delete g.document;
  let html = "";
  try {
    html = renderToString(page({ initialReplay: { stream: RICH, startAt: 90, peertube: PT } }));
  } finally {
    Object.assign(g, saved);
  }
  const src = /<iframe[^>]*src="([^"]+)"/.exec(html)?.[1]?.replaceAll("&amp;", "&") ?? "";
  assert.ok(src.startsWith(`${PT}/videos/embed/uuid-a?`), src);
  assert.equal(new URL(src).searchParams.get("start"), "90");
  assert.match(html, /Replay/);
  assert.match(html, /A made-up stream/);
  assert.match(html, /Dec 9 · 2:00:00/);
});

test("in the page: a pick plays in place, the address follows, going live takes nothing, Live clears the address", async () => {
  dom.window.history.replaceState(null, "", "/");
  dom.window.localStorage.clear();
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  // A page load would leave this document: the mark stays only while the same page plays the pick.
  (dom.window as unknown as { samePage?: boolean }).samePage = true;
  try {
    await act(async () => { root.render(page()); });
    const vodRow = (title: string) => [...host.querySelectorAll("button")].find((b) => text(b).startsWith(title)) as HTMLButtonElement | undefined;
    // The dock's VODs tab holds the rows.
    const vodsTab = [...host.querySelectorAll("button")].find((b) => text(b) === "VODs");
    if (vodsTab) await act(async () => { vodsTab.click(); });
    const row = vodRow("A made-up stream");
    assert.ok(row, `the VODs list shows the site's stream: ${[...host.querySelectorAll("button,[role=tab]")].map((b) => text(b)).join(" | ")}`);
    // An offline visit has the player off: the pick pulls it down (the stored mode is the record).
    assert.equal(host.querySelector(".player-area"), null, "offline: the player is off before the pick");
    await act(async () => { row.click(); });
    assert.equal(dom.window.localStorage.getItem("player_mode"), "replay", "the pick unfolds the player on the replay");
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.ok((dom.window as unknown as { samePage?: boolean }).samePage && dom.window.location.pathname === "/", "no page load");
    assert.equal(dom.window.location.search, "?stream=s-rich", "the address names the stream");
    const frame = host.querySelector("iframe");
    assert.ok(frame?.src.startsWith(`${PT}/videos/embed/uuid-a?`), frame?.src);
    assert.ok(fetched.includes("/api/streams/s-rich"));
    assert.match(text(host.querySelector('[data-bar="video-top"]')), /Replay/);
    assert.match(text(host.querySelector('[data-bar="video-bottom"]')), /A made-up stream/);
    assert.match(text(host.querySelector('[data-bar="video-bottom"]')), /now: Opening/);

    // The caret. Folded by default: the band is drawn at no height and inert, so its bar cannot be
    // reached; the video box holds the frame alone, never a bar of the site's.
    const caret = host.querySelector<HTMLButtonElement>('[data-bar="video-bottom"] button[aria-label="Unfold panel"]');
    assert.ok(caret, "the unfold control");
    const folded = host.querySelector("[data-replay-band]");
    assert.ok(folded?.hasAttribute("inert"), "folded by default");
    assert.equal(host.querySelector('[data-band="open"]'), null, "the video's fit counts no band");
    assert.equal(frame!.closest(".player-box")!.querySelector('input[type="range"]'), null, "no position bar in the video box");
    await act(async () => { caret.click(); });
    const band = host.querySelector("[data-replay-band]")!;
    assert.ok(band === folded && !band.hasAttribute("inert"), "unfolded: the same band, now reachable");
    assert.ok(frame!.closest('[data-band="open"]'), "the video's fit counts the band");
    assert.ok(band.querySelector('input[type="range"][aria-label="Position"]'), "the position bar is in the band");
    assert.deepEqual([...band.querySelectorAll("section")].map((s) => s.getAttribute("aria-label")), ["Chapters", "Source"]);
    const words = (r: Element) => [...(r.firstElementChild?.children ?? [])].map(text).filter(Boolean).join(" ");
    assert.deepEqual([...band.querySelectorAll('[role="radio"]')].map((r) => `${words(r)}:${r.getAttribute("aria-checked")}`),
      ["PeerTube all of it:true", "YouTube all of it:false"]);

    // A stream with one platform and no chapters: no box, the band holds the position bar alone.
    const bare = vodRow("A bare made-up stream");
    assert.ok(bare);
    await act(async () => { bare.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.equal(dom.window.location.search, "?stream=s-bare");
    assert.ok(host.querySelector('[data-bar="video-bottom"] button[aria-label="Fold panel"]'), "still unfolded");
    const bareBand = host.querySelector("[data-replay-band]")!;
    assert.ok(bareBand.querySelector('input[aria-label="Position"]'));
    assert.equal(bareBand.querySelectorAll("section").length, 0);

    // The owner goes live: Live lights; the replay keeps playing.
    liveNow = true;
    Object.defineProperty(dom.window.document, "visibilityState", { configurable: true, get: () => "visible" });
    await act(async () => { dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange")); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    const liveItem = host.querySelector('[data-bar="video-top"] button[title="Live"]');
    assert.equal(liveItem?.getAttribute("data-tone"), "live", "Live lights");
    assert.ok(host.querySelector("iframe")?.src.includes("/uuid-b?"), "still the replay");
    assert.equal(dom.window.location.search, "?stream=s-bare");

    // Picking Live leaves the replay: the address is the plain page again.
    await act(async () => { (liveItem as HTMLButtonElement).click(); });
    assert.equal(dom.window.location.search, "");
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});

test("a pick whose stream read fails says so in the player; a second pick reads it again", async () => {
  dom.window.history.replaceState(null, "", "/");
  dom.window.localStorage.clear();
  liveNow = false;
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  const box = () => text(host.querySelector(".player-box"));
  try {
    await act(async () => { root.render(page()); });
    const vodsTab = [...host.querySelectorAll("button")].find((b) => text(b) === "VODs");
    if (vodsTab) await act(async () => { vodsTab.click(); });
    const row = () => [...host.querySelectorAll("button")].find((b) => text(b).startsWith("A made-up stream that will not read")) as HTMLButtonElement;
    for (const failure of ["404", "network"] as const) {
      goneRead = failure;
      const before = fetched.filter((p) => p === "/api/streams/s-gone").length;
      await act(async () => { row().click(); });
      await settle();
      assert.equal(fetched.filter((p) => p === "/api/streams/s-gone").length, before + 1, `${failure}: the pick reads the stream`);
      assert.match(box(), /This video can't play here\./, `${failure}: the player says so`);
      assert.equal(host.querySelector(".player-box iframe"), null);
    }
    goneRead = "ok";
    await act(async () => { row().click(); });
    await settle();
    assert.doesNotMatch(box(), /can't play/);
    assert.ok(host.querySelector<HTMLIFrameElement>(".player-box iframe")?.src.startsWith(`${PT}/videos/embed/uuid-g?`), "the second pick plays");
  } finally {
    goneRead = "404";
    await act(async () => { root.unmount(); });
    host.remove();
  }
});
