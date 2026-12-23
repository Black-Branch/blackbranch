// Folding the video keeps it playing; the folded bar's close stops it. The real StreamView, mounted:
// a fold keeps the very same player element (no reload: same frame, same address), unfolding shows
// it again; while folded and playing the bar offers a close, which removes the player, and the next
// unfold starts a fresh one. A fold the SITE makes (an offline visit) mounts no player at all, even
// where the last visit left one folded and playing. And the offline playlist's last stream, when it is
// one of the site's own, plays through the replay path.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/components/playerFold.render.test.ts
import "../lib/testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../lib/testDom.ts";
import "../lib/testTsx.ts";
import type { PastStream } from "../lib/pastStreams.ts";
import type { Vod } from "../lib/vods.ts";
import { firstFrame, type Recording } from "../lib/replayClock.ts";

const { default: StreamView } = await import("@/app/components/StreamView");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
const { createRoot } = await import("react-dom/client");

const PT = "https://video.example.test";
const ZERO = Date.parse("2026-12-09T20:00:00.000Z");
const r0: Recording = { platform: "peertube", recordingId: "uuid-a", reportedStart: ZERO, reportedEnd: null, length: 7200, unsure: false };
const REC: Recording = { ...r0, reportedStart: ZERO + (ZERO - firstFrame(r0)) };
const STREAM: PastStream = {
  streamId: "s-fold", title: "A made-up stream", startedAt: new Date(ZERO).toISOString(), zero: ZERO, length: 7200,
  recordings: [REC], pieces: [{ platform: "peertube", recordingId: "uuid-a", at: 0, length: 7200 }], chapters: [], transcriptLangs: [],
};
const VODS: Vod[] = [{ id: "stream:s-fold", title: STREAM.title, duration: "2:00:00", when: "2 days ago", streamId: "s-fold", youtubeId: null }];
const LOOP = [{ video_id: "loopvideo01", title: null }];

const polls: URL[] = [];
// What the status poll answers offline: the playlist, and the site's own last stream when set.
let lastStreamAnswer: string | undefined;
(globalThis as Record<string, unknown>).fetch = async (input: RequestInfo | URL) => {
  const u = new URL(String(input), "https://example.org");
  if (u.pathname === "/api/stream/status") polls.push(u);
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  if (u.pathname === "/api/streams/s-fold") return json({ stream: STREAM, peertube: PT });
  if (u.pathname.startsWith("/api/stream/status")) return json({ live: false, community: null, communities: [], loopVideos: LOOP, lastStream: lastStreamAnswer });
  return json({}, 404);
};
(dom.window as unknown as { WebSocket: unknown }).WebSocket = class { close() {} addEventListener() {} removeEventListener() {} send() {} };
(globalThis as Record<string, unknown>).WebSocket = (dom.window as unknown as { WebSocket: unknown }).WebSocket;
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

async function mounted(over: Record<string, unknown>, run: (host: HTMLElement) => Promise<void>) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(page(over)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    await run(host);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
}
const button = (host: HTMLElement, label: string) =>
  host.querySelector<HTMLButtonElement>(`[data-bar="video-top"] button[aria-label="${label}"]`);
const stored = () => dom.window.localStorage.getItem("player_mode");
// What the page's status poll reports watching (the census): a visibility return polls at once.
async function polledSource(): Promise<string | null> {
  Object.defineProperty(dom.window.document, "visibilityState", { configurable: true, get: () => "visible" });
  polls.length = 0;
  await act(async () => { dom.window.document.dispatchEvent(new dom.window.Event("visibilitychange")); });
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  return polls.at(-1)?.searchParams.get("src") ?? null;
}

test("a fold keeps the same player playing; unfold shows it where it is; the close removes it; the next unfold starts fresh", async () => {
  dom.window.history.replaceState(null, "", "/?stream=s-fold");
  dom.window.localStorage.clear();
  await mounted({ initialReplay: { stream: STREAM, startAt: 90, peertube: PT } }, async (host) => {
    const frame = host.querySelector("iframe");
    assert.ok(frame, "the replay's frame");
    assert.ok(frame.src.startsWith(`${PT}/videos/embed/uuid-a?`), frame.src);
    const src = frame.src;
    assert.equal(button(host, "Close player"), null, "no close while the video shows");

    await act(async () => { button(host, "Fold player")!.click(); });
    assert.equal(stored(), "folded");
    assert.ok(host.querySelector(".player-fold-region")?.hasAttribute("data-folding"), "the picture is folded away");
    assert.ok(host.querySelector("iframe") === frame && frame.isConnected, "the same player stays mounted");
    assert.equal(frame.src, src, "not reloaded");
    assert.match(host.querySelector('[data-bar="video-top"]')?.textContent ?? "", /Replay/, "the bar still names what plays");
    const close = button(host, "Close player");
    assert.ok(close, "folded and playing: the close beside the unfold");

    await act(async () => { button(host, "Unfold player")!.click(); });
    assert.equal(host.querySelector(".player-fold-region")?.hasAttribute("data-folding"), false);
    assert.ok(host.querySelector("iframe") === frame, "unfolded: the same player, where it was");
    assert.equal(frame.src, src);

    await act(async () => { button(host, "Fold player")!.click(); });
    await act(async () => { button(host, "Close player")!.click(); });
    assert.equal(stored(), "none");
    assert.equal(host.querySelector("iframe"), null, "the close removes the player");
    assert.equal(host.querySelector(".player-area"), null);
    assert.equal(button(host, "Close player"), null, "nothing left to close");

    await act(async () => { button(host, "Unfold player")!.click(); });
    const fresh = host.querySelector("iframe");
    assert.ok(fresh && fresh !== frame, "after a close, unfolding starts the player fresh");
  });
});

test("the status poll counts a folded player as watched, and only an off one as nothing", async () => {
  dom.window.history.replaceState(null, "", "/");
  dom.window.localStorage.clear();
  const community = {
    key: "UCmadeupchannel0000000", display_name: "A Made-up Streamer", youtube_channel_id: "UCmadeupchannel0000000",
    video_id: "madeupvid01", stream_title: "", avatar_url: null, twitch_login: null,
    sources: [{ platform: "youtube", id: "madeupvid01" }], scheduled: null,
  };
  await mounted({ initialPlayer: { community, communities: [community], loopVideos: [] } }, async (host) => {
    assert.equal(await polledSource(), "community", "unfolded on the featured stream");
    await act(async () => { button(host, "Fold player")!.click(); });
    assert.equal(await polledSource(), "community", "folded, it is still being watched");
    await act(async () => { button(host, "Close player")!.click(); });
    assert.equal(await polledSource(), "none", "off: nothing watched");
  });
});

test("an offline visit folds to off: no player mounts, even one the last visit left folded and playing", async () => {
  dom.window.history.replaceState(null, "", "/");
  for (const left of ["folded", "community", null]) {
    dom.window.localStorage.clear();
    if (left) dom.window.localStorage.setItem("player_mode", left);
    await mounted({ initialPlayer: { community: null, communities: [], loopVideos: LOOP } }, async (host) => {
      assert.equal(stored(), left === null ? null : "none", `left ${left}`);
      assert.ok(host.querySelector(".player-fold-region"), "the region is there, folded");
      assert.equal(host.querySelector(".player-area"), null, `left ${left}: no player mounted`);
      assert.equal(host.querySelector("iframe"), null);
      assert.equal(button(host, "Close player"), null, "off: no close to offer");
    });
  }
});

// The offline playlist's last stream, when it is one of the site's own, plays as a Replay: the same
// player as a pick from the VODs, the mode bar's Replay, the bar under the video naming it and the
// chat's Replay tab. It started by itself, so the address stays the plain page.
test("the offline playlist's own last stream opens through the replay path, and the address stays", async () => {
  dom.window.history.replaceState(null, "", "/");
  dom.window.localStorage.clear();
  lastStreamAnswer = "s-fold";
  try {
    await mounted({ initialPlayer: { community: null, communities: [], loopVideos: LOOP, lastStream: "s-fold" } }, async (host) => {
      assert.equal(host.querySelector("iframe"), null, "an offline visit: off until unfolded");
      await act(async () => { button(host, "Unfold player")!.click(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
      const frame = host.querySelector("iframe");
      assert.ok(frame?.src.startsWith(`${PT}/videos/embed/uuid-a?`), `the past stream's own player: ${frame?.src}`);
      assert.equal(host.querySelector('iframe[src*="youtube"]'), null, "not the playlist's frame");
      assert.match(host.querySelector('[data-bar="video-top"]')?.textContent ?? "", /Replay/);
      assert.match(host.querySelector('[data-bar="video-bottom"]')?.textContent ?? "", /A made-up stream/);
      assert.ok(host.querySelector('[data-bar="video-bottom"] button[aria-label="Unfold panel"]'), "the band's control");
      assert.match(host.querySelector(".bb-chat-panel")?.textContent ?? "", /Replay/, "the chat's Replay tab");
      assert.equal(dom.window.location.search, "", "the address is the plain page");

      // Featured is still the playlist itself.
      const featured = host.querySelector<HTMLButtonElement>('[data-bar="video-top"] button[title="Featured"]');
      assert.ok(featured, "Featured in the mode bar");
      await act(async () => { featured.click(); });
      assert.equal(host.querySelector('iframe[src*="video.example.test"]'), null, "Featured leaves the replay");
    });
  } finally {
    lastStreamAnswer = undefined;
  }
});

test("without a last stream of the site's own, the offline player lands on the playlist as before", async () => {
  dom.window.history.replaceState(null, "", "/");
  dom.window.localStorage.clear();
  await mounted({ initialPlayer: { community: null, communities: [], loopVideos: LOOP } }, async (host) => {
    await act(async () => { button(host, "Unfold player")!.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.equal(host.querySelector('iframe[src*="video.example.test"]'), null);
    assert.doesNotMatch(host.querySelector('[data-bar="video-top"]')?.textContent ?? "", /Replay/);
    assert.match(host.querySelector('[data-bar="video-top"]')?.textContent ?? "", /Playlist/, "Featured plays the playlist");
  });
});
