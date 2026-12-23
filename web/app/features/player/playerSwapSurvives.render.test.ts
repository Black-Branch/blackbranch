// The player survives the stream going live (or ending) when something outside React has already
// taken an embed's own frame out of the page.
//
// Seen in the browser error rows on 11-19, 12-07 and 12-09: half a minute after the stream started
// (once as it ended), the player area fell into its boundary ("Something went wrong here.") with
// "removeChild: the node to be removed is not a child of this node". The stack is React deleting a
// player component inside the player box whose own top node was no longer in the box. Nodes inside
// an embed are not only React's: YouTube's own player.destroy() takes the frame it was handed out
// of its parent, and a click-to-load blocker swaps a frame for its placeholder. React must remove
// only nodes nobody else touches: each embed sits in a box of its own, and the box is what leaves.
//
// The real StreamPlayerArea inside the real ErrorBoundary, as StreamView renders it. Each case
// takes the embed's frame out from outside React, then makes the change the status poll makes.
//
// Run: systemd-run --user --scope -p MemoryMax=8G env -u DATABASE_URL node --test app/features/player/playerSwapSurvives.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, serveJson } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

serveJson({});
const { StreamPlayerArea } = await import("@/app/features/player/StreamPlayerArea");
const { ErrorBoundary } = await import("@/app/components/ErrorBoundary");
const { _resetClientErrorThrottle } = await import("@/app/lib/clientError");
const { createRoot } = await import("react-dom/client");

const ytEntry = {
  key: "UCmadeup", display_name: "Made Up", youtube_channel_id: "UCmadeup", video_id: "abcdefghijk", stream_title: "",
  avatar_url: null, twitch_login: "madeup", scheduled: null,
  sources: [{ platform: "youtube" as const, id: "abcdefghijk" }, { platform: "twitch" as const, id: "madeup" }],
};

const base = {
  tab: "live", live: true, active: "yt", spSrc: "https://stream.example/embed/casey", ytSrc: "https://www.youtube.com/embed/zyxwvutsrqp",
  twSrc: "https://player.twitch.tv/?channel=casey&parent=example.org", kkSrc: "https://player.kick.com/casey",
  twitchChannel: "casey", twStartMuted: true, community: null, communitySource: null, loopVideos: [],
  embedHost: "example.org", selectedVod: null, vodStartMuted: true, spThinPlayer: false, spStartMuted: true,
  spChannel: "casey.example", onToggleSpPlayer: () => {}, isSignedIn: true, fallbackCollapsed: false,
  onToggleFallbackCollapsed: () => {}, onPlayerLive: () => {},
};

type Props = Record<string, unknown>;
// What a viewer was watching, and what the poll's answer turns it into.
const CASES: { name: string; from: Props; to: Props; frame: RegExp; then: RegExp }[] = [
  {
    name: "the stream goes live while the featured YouTube streamer plays",
    from: { tab: "community", live: false, community: ytEntry, communitySource: ytEntry.sources[0] },
    to: { tab: "live", live: true, active: "yt" },
    frame: /youtube\.com\/embed\/abcdefghijk/, then: /youtube\.com\/embed\/zyxwvutsrqp/,
  },
  {
    name: "the stream goes live while the featured Twitch streamer plays",
    from: { tab: "community", live: false, community: ytEntry, communitySource: ytEntry.sources[1] },
    to: { tab: "live", live: true, active: "tw" },
    frame: /player\.twitch\.tv\/\?channel=madeup/, then: /player\.twitch\.tv\/\?channel=casey/,
  },
  {
    name: "the stream ends while the stream.place embed plays",
    from: { tab: "live", live: true, active: "sp" },
    to: { tab: "live", live: false, active: "sp" },
    frame: /stream\.example\/embed\/casey/, then: /^$/,
  },
  {
    name: "the source moves from YouTube to Twitch",
    from: { tab: "live", live: true, active: "yt" },
    to: { tab: "live", live: true, active: "tw" },
    frame: /youtube\.com\/embed\/zyxwvutsrqp/, then: /player\.twitch\.tv\/\?channel=casey/,
  },
];

const frameSrcs = (host: Element) => [...host.querySelectorAll("iframe")].map((f) => f.getAttribute("src") ?? "").join(" ");

for (const c of CASES) {
  for (const outside of ["removed", "replaced"] as const) {
    test(`${c.name}, its frame ${outside} from outside React: the player carries on`, async () => {
      _resetClientErrorThrottle();
      const host = dom.window.document.createElement("div");
      dom.window.document.body.appendChild(host);
      const root = createRoot(host);
      const show = (p: Props) => act(async () => {
        root.render(React.createElement(ErrorBoundary, null, React.createElement(StreamPlayerArea, { ...base, ...p } as never)));
      });
      const quiet = console.error;
      const logged: string[] = [];
      console.error = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
      try {
        await show(c.from);
        const frame = [...host.querySelectorAll("iframe")].find((f) => c.frame.test(f.getAttribute("src") ?? ""));
        assert.ok(frame, `the embed is on screen first: ${frameSrcs(host)}`);
        // YouTube's own destroy() removes the frame; a click-to-load blocker puts its placeholder there.
        if (outside === "removed") frame.parentNode!.removeChild(frame);
        else frame.replaceWith(dom.window.document.createElement("div"));

        await show(c.to);
      } finally {
        console.error = quiet;
      }
      assert.doesNotMatch(host.textContent ?? "", /Something went wrong here\./, `the boundary caught: ${logged.join(" | ").slice(0, 400)}`);
      assert.ok(host.querySelector(".player-box"), "the player box is still on the page");
      if (c.then.source !== "^$") assert.match(frameSrcs(host), c.then, "the next player is on screen");
      else assert.match(host.textContent ?? "", /Offline/, "the offline card is on screen");
      await act(async () => { root.unmount(); });
      host.remove();
    });
  }
}
