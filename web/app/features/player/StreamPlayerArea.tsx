"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePlayerFallbacks } from "@/app/lib/plugins/player";
import StreamplaceThinPlayer, { type PlayerMedia } from "./StreamplaceThinPlayer";
import { TwitchPlayer } from "./TwitchPlayer";
import { usePlayerAdapter } from "./usePlayerAdapter";
import { PlayerFailurePanel } from "./PlayerFailurePanel";
import { createYouTubeAdapter } from "./adapters/youtube";
import { playerScriptLoader, type ScriptSource } from "@/app/lib/playerScripts";
import { communitySrc, type CommunityStatus, type CommunitySource, type LoopVideo } from "@/app/lib/streamView";
import { loopPlaylistSrc, resumePlan } from "@/app/lib/loopPlaylist";
import { readLoopResume, saveLoopResume } from "@/app/lib/loopResume";
import { useClientValue } from "@/app/lib/useClientState";
import { YT_EMBED_PARAMS, KICK_EMBED_CAPTION, type PlayerState } from "@/app/lib/playerSource";
import { type Vod } from "@/app/lib/vods";
import { usePlayerSeen } from "@/app/lib/usePlayerSeen";
import { setPlayerSeen, setPlayerSrc } from "@/app/lib/playerHealth";
import { useUnknownDelay } from "@/app/lib/playerDelay";
import { usePlayerDebug } from "./usePlayerDebug";
import { CaptionsOverlay } from "./Captions";
import { PastStreamPlayer } from "./PastStreamPlayer";
import type { PastStream } from "@/app/lib/pastStreams";
import type { RecordingPlatform } from "@/app/lib/replayClock";
import { platformLabel } from "@/app/lib/platforms";
import type { LiveCardReason } from "@/app/lib/livePlatforms";

const NO_CARD: LiveCardReason = { kind: "none" };

/** A playlist video's own title and channel, as YouTube's player says them. */
export type PlaylistVideo = { title: string; channel: string };
/** A past stream of the site's own, open in the Replay tab (StreamView). */
export type OpenReplay = { stream: PastStream; startAt: number | null; peertube: string | null };

type StreamPlayerAreaProps = {
  tab: PlayerState["tab"];
  live: boolean;
  active: PlayerState["active"];
  spSrc: string;
  ytSrc: string | null;
  twSrc: string;
  /** The Kick player (playerSource.ts kickLiveSrc); null = no Kick channel, nothing mounts. */
  kkSrc: string | null;
  /** The live tab's Twitch channel — TwitchPlayer needs it apart from twSrc
   *  because the adapter path builds its own player rather than an iframe src. */
  twitchChannel: string;
  /** The device's "start stream muted" setting, same value twSrc already bakes
   *  into its `muted=true` query param. */
  twStartMuted: boolean;
  community: CommunityStatus | null;
  communitySource: CommunitySource | null;
  /** Fallback playlist, looped in the community slot when nobody is live. */
  loopVideos: LoopVideo[];
  embedHost: string;
  selectedVod: Vod | null;
  /** The device's "start stream muted" setting. A VOD pick is a click, so the
   *  replay only starts muted when the viewer asked for that. */
  vodStartMuted: boolean;
  // In-house WebRTC player for the stream.place (`sp`) slot — opt-in through
  // the source row's "site player" icon; the stream.place/embed iframe is
  // the default. See StreamplaceThinPlayer.
  spThinPlayer: boolean;
  spStartMuted: boolean;
  spChannel: string;
  /** The thin player's way back to the embed (its "Embed" button and the
   *  failed panel's option). */
  onToggleSpPlayer: () => void;
  isSignedIn: boolean;
  /** A registered fallback's own collapse (persisted per fallback by StreamView). */
  fallbackCollapsed: boolean;
  onToggleFallbackCollapsed: () => void;
  /** Twitch's own liveness, straight from whichever TwitchPlayer is mounted —
   *  for the rail's tone only (StreamView scopes it to the Live icon). The
   *  SAME setter is wired to both TwitchPlayer mounts below; each reports its
   *  own `scope` alongside the value so StreamView can tell them apart. Must
   *  be referentially stable (StreamView's wrapped setter): TwitchPlayer's own
   *  reporting effect keys on this identity, and a fresh arrow every render
   *  would loop it. */
  onPlayerLive: (live: boolean | null, scope: "live" | "community") => void;
  /** False = this install has no live source set up: the Live tab says so instead of
   *  mounting an embed with an empty channel. Default true. */
  livePlayable?: boolean;
  /** What the card says while nothing is playable (livePlatforms.ts liveCardReason): live on a
   *  platform no shown source plays, the stream has ended, or no player is set up. Default none. */
  liveCard?: LiveCardReason;
  /** The Kick channel for the card's "Watch on Kick" link — "" when unset OR when the Live row
   *  offers Kick's embed (then Kick plays in the player and the card never links out). */
  kickChannel?: string;
  /** The stream's own title, streamer and picture — the site's player hands them to the lock
   *  screen and the notification shade (Media Session). */
  media?: PlayerMedia;
  /** The live subtitles module runs on this install: the CC control on every live source. */
  captions?: boolean;
  /** The site's own past stream the Replay tab plays (a pick whose Vod has `streamId`); null
   *  while it loads, or for a mirror VOD. */
  replay?: OpenReplay | null;
  /** That past stream's read failed (404, network): the player says so. */
  replayFailed?: boolean;
  /** The platform the viewer chose in Watch on; null = none chosen. */
  replaySource?: RecordingPlatform | null;
  /** The playlist's video changed: its own title and channel. */
  onPlaylistVideo?: (v: PlaylistVideo) => void;
};

// What every cross-origin player iframe carries. YouTube's own oEmbed markup,
// Twitch's and stream.place's embed docs agree on the shape:
//  - `allow`: autoplay is delegated from the page's activation; fullscreen and
//    picture-in-picture are the player's own controls; encrypted-media is
//    YouTube's for DRM'd inventory.
//  - `referrerPolicy`: YouTube refuses a missing Referer (error 153, since late
//    2025). Stating it on the frame stops the embed depending on the site-wide
//    header.
//  - `title`: the frame's accessible name — a screen reader otherwise reads the
//    URL.
const IFRAME_ALLOW = "autoplay; fullscreen; picture-in-picture; encrypted-media";
const IFRAME_REFERRER = "strict-origin-when-cross-origin";
const IFRAME_CLASS = "absolute inset-0 w-full h-full border-0";
// Every embed's frame sits in a box React owns, and the box is what React removes when the player
// changes. A frame is not React's alone: something outside React can take it out of its parent (a
// click-to-load blocker swaps it for a placeholder; a platform script may move or replace it).
// React removing a frame someone else already moved threw "removeChild: not a child" and took the
// player into its boundary as the stream went live (playerSwapSurvives.render.test.ts). Our own
// adapters are not that someone: YouTube's destroy() does remove the frame, but it runs in an
// effect cleanup, after React has detached the node. TwitchPlayer does the same.
const EMBED_BOX = "absolute inset-0";
// Local rather than platforms.ts's platformLabel(): keyed on CommunitySource["platform"], so tsc refuses a platform this map does not name.
const COMMUNITY_PLATFORM_LABEL: Record<CommunitySource["platform"], string> = {
  youtube: "YouTube",
  twitch: "Twitch",
};

// Attaches the IFrame Player API to an existing YouTube embed. Unlike Twitch,
// YouTube's API never builds its own frame, so every call site keeps the exact
// <iframe> it already had — this only adds the ref + the adapter hook, once,
// instead of repeating that pair at all four YouTube embeds in this file.
//
// UNLIKE TwitchPlayer, THIS UPGRADES WHEN THE SCRIPT ARRIVES LATE. Twitch's
// API BUILDS its own iframe, so swapping it in after the fact would black a
// playing video — its choice is frozen at mount (see TwitchPlayer.tsx).
// YouTube's API only ATTACHES to the iframe that is already there, so an
// upgrade costs the viewer nothing: a viewer who lands on a cold page while
// the stream is already live (isLive is server-rendered, so this mounts on
// the hydration commit, before iframe_api can possibly have loaded) still
// ends up with a working adapter once the script resolves, instead of never
// getting one for the rest of the session.
/**
 * The community fallback playlist (nobody live): the viewer resumes where they were — the video
 * and the second (loopResume.ts, per viewer, in this browser) — and the playlist then runs on in
 * its own order and wraps (loopPlaylistSrc). Rendered after mount only: the place lives in browser
 * storage, which the server render cannot read, and an iframe whose src changed at hydration would
 * load twice. Recorded video: no live-edge correction.
 */
function LoopFrame({ ids, ready, onVideo }: { ids: string; ready: (source: "youtube") => boolean; onVideo?: (v: PlaylistVideo) => void }) {
  const mounted = useClientValue(() => true, false);
  const [plan] = useState(() => resumePlan(ids.split(","), readLoopResume()));
  const onPosition = useCallback((p: { videoId: string; time: number; duration: number | null }) => {
    saveLoopResume({ id: p.videoId, t: p.time, list: ids.split(","), ...(p.duration ? { d: p.duration } : {}) });
  }, [ids]);
  if (!mounted) return null;
  const src = loopPlaylistSrc(plan.order.map((video_id) => ({ video_id })), { start: plan.start });
  if (!src) return null;
  return (
    <YouTubeFrame
      src={src}
      title="Featured playlist"
      className={IFRAME_CLASS}
      allow={IFRAME_ALLOW}
      referrerPolicy={IFRAME_REFERRER}
      playerKey={ids}
      ready={ready}
      vod
      onPosition={onPosition}
      onVideo={onVideo}
    />
  );
}

function YouTubeFrame({ src, title, className, allow, referrerPolicy, playerKey, ready, vod = false, onPosition, onVideo }: {
  /** Told each video's own title and channel (the playlist: the bar under the video names it). */
  onVideo?: (v: PlaylistVideo) => void;
  src: string;
  title: string;
  className: string;
  allow: string;
  referrerPolicy: "strict-origin-when-cross-origin";
  /** Re-create the adapter when this changes — a new video id, a new channel. */
  playerKey: string;
  ready: (source: "youtube") => boolean;
  /** Recorded video (the fallback playlist): no live-edge correction. */
  vod?: boolean;
  /** Told what is playing and where (the fallback playlist remembers a viewer's place). */
  onPosition?: (p: { videoId: string; time: number; duration: number | null }) => void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  // A mount-time snapshot, upgraded once — never downgraded — when the
  // script resolves. Seeded from the synchronous ready() so a warm page (the
  // common case) never waits on the effect below at all.
  const [scriptReady, setScriptReady] = useState(() => ready("youtube"));

  useEffect(() => {
    if (scriptReady) return;
    let cancelled = false;
    // load() is idempotent — this never appends a second <script> even if
    // StreamPlayerArea's own preload effect already started the fetch.
    void playerScriptLoader().load("youtube").then((ok) => {
      // A promise continuation, not a synchronous set-state-in-effect: this
      // runs on a later microtask, after the effect body has already
      // returned — react-hooks/set-state-in-effect does not fire on it.
      if (ok && !cancelled) setScriptReady(true);
    });
    return () => { cancelled = true; };
  }, [scriptReady]);

  const create = useCallback(() => {
    if (!scriptReady) return null;
    const api = (window as unknown as { YT?: never }).YT;
    if (!api || !ref.current) return null;
    // YT.Player's constructor is the one call here we do not control; contain
    // a construction-time throw to "no adapter" rather than this render.
    try {
      return createYouTubeAdapter({ YT: api, element: ref.current });
    } catch {
      return null;
    }
    // playerKey is not read in this body — React already remounts this whole
    // component on a new key (every call site keys its <YouTubeFrame> by the
    // same value it passes as playerKey), and usePlayerAdapter's own effect
    // re-runs on `key` regardless of whether `create`'s identity changed.
  }, [scriptReady]);

  // YouTube is the only source with error DETAIL (CAPABILITIES.youtube.errorDetail
  // is true, Twitch's is false — playerAdapter.ts's capability table), so it is
  // the one that most needs the panel: codes 100/101/150 (removed / embedding
  // disallowed) and 153 (referer refused) are exactly the failures that would
  // otherwise render an identical black rectangle a viewer cannot act on.
  const { blocked, failure, dismissFailure, play } = usePlayerAdapter({
    source: "youtube", key: playerKey, create, liveEdge: !vod, onPosition, onVideo,
  });

  // The frame sits in a box of its own (EMBED_BOX): a frame can leave its parent without React, so
  // React must never be the one to remove the frame itself.
  return (
    <div className={EMBED_BOX}>
      <iframe
        ref={ref}
        src={src}
        title={title}
        className={className}
        allow={allow}
        referrerPolicy={referrerPolicy}
        allowFullScreen
      />
      <PlayerFailurePanel blocked={blocked} failure={failure} onPlay={play} onDismiss={dismissFailure} />
    </div>
  );
}

/** The telemetry name of what this area is showing — mirrors the mount conditions below. */
function playerSrcFor(isFallback: boolean, tab: StreamPlayerAreaProps["tab"], live: boolean, active: PlayerState["active"], spThin: boolean,
  hasVod: boolean, hasCommunity: boolean, hasLoop: boolean): string {
  if (isFallback) return tab;
  if (tab === "replay") return hasVod ? "replay" : "none";
  if (tab === "community") return hasCommunity || hasLoop ? "community" : "none";
  if (!live) return "none";
  if (active === "sp") return spThin ? "native" : "streamplace";
  if (active === "yt") return "youtube";
  if (active === "tw") return "twitch";
  if (active === "kk") return "kick";
  return "none";
}

// Player — sized by .player-attached / .player-fill (see globals.css). It is
// NEVER squished out of 16:9 — so short/wide viewports (mobile landscape,
// ultrawide) get clean page-coloured space instead of harsh black letterbox
// bars, and the video is never cropped. On mobile it's a natural full-width
// 16:9 block and the page scrolls.
export function StreamPlayerArea({
  tab, live, active, spSrc, ytSrc, twSrc, kkSrc, twitchChannel, twStartMuted, community, communitySource,
  loopVideos, embedHost, selectedVod, vodStartMuted, spThinPlayer, spStartMuted, spChannel,
  onToggleSpPlayer, isSignedIn, fallbackCollapsed, onToggleFallbackCollapsed, onPlayerLive,
  livePlayable = true, liveCard = NO_CARD, kickChannel = "", media, captions = false,
  replay = null, replayFailed = false, replaySource = null, onPlaylistVideo,
}: StreamPlayerAreaProps) {
  const { ids: fallbackIds, fallbackFor } = usePlayerFallbacks();
  const fallback = fallbackFor(tab);
  // The playlist's identity is its ids in order: the frame below re-mounts when a mod edits it,
  // never on a status poll.
  const loopIds = loopVideos.map((v) => v.video_id).filter(Boolean).join(",");
  const loopSrc = loopIds ? loopIds : null;

  // Stable across renders (the singleton never changes), so it is safe inside
  // any child's own useCallback dependency array.
  // Called from mount-time initialisers, which run in the SERVER render too: there is no window
  // there, so nothing is ready — the same answer the client's hydrating render gives, since the
  // scripts load only after mount. Reading the loader there threw and 500'd the home page whenever
  // Twitch or YouTube was the first source (playerSsr.render.test.ts).
  const ready = useCallback(
    (source: ScriptSource) => typeof window !== "undefined" && playerScriptLoader().ready(source),
    [],
  );

  // Prefetch both platform scripts as soon as the player area is on screen —
  // NOT gated on `tab`. A viewer who lands on Community or opens a VOD
  // without ever visiting Live would otherwise fetch neither script, leaving the
  // Community/replay scope inert for them for the whole session. load() is
  // idempotent and never throws — an ad blocker just leaves ready() false
  // forever, and a later switch to Live still gets exactly this same call.
  useEffect(() => {
    const loader = playerScriptLoader();
    void loader.load("youtube");
    void loader.load("twitch");
  }, []);

  // Device-health telemetry: which player is up and whether its box can
  // be seen. MEASUREMENT ONLY — nothing pauses or changes a player because of it.
  const boxRef = useRef<HTMLDivElement>(null);
  const seen = usePlayerSeen(boxRef);
  const src = playerSrcFor(!!fallback, tab, live && livePlayable, active, spThinPlayer, !!selectedVod, !!community, !!loopSrc);
  // Live with no source this site can play: never an embed with an empty channel.
  const playLive = live && livePlayable;
  useEffect(() => { setPlayerSeen(seen); }, [seen]);
  // The per-device debug log (?playerdebug=1) — inert unless switched on. The inputs are what
  // this box is keyed on; a remount's row names the ones that changed.
  const debugInputs = {
    src, tab, active, live: String(playLive), thin: String(spThinPlayer),
    vod: selectedVod?.id ?? "", community: communitySource?.id ?? "",
  };
  usePlayerDebug(boxRef, src, debugInputs);
  useEffect(() => {
    setPlayerSrc(src);
    return () => setPlayerSrc("none");
  }, [src]);
  // The live embeds whose APIs publish no delay figure (YouTube, Kick, the stream.place embed):
  // unknown, counted as such (app/lib/playerDelay.ts). Our own player and Twitch measure themselves.
  useUnknownDelay(src === "youtube" || src === "kick" || src === "streamplace" ? src : null);
  // Live subtitles over an embed (our own player draws its own, inside its fullscreen box). An embed
  // cannot say whether it is playing: its figure, when it has one (Twitch), counts as it comes.
  const captionEmbed = captions && tab === "live" && (src === "youtube" || src === "kick" || src === "streamplace" || src === "twitch") ? src : null;

  return (
    <div className="player-area">
      <div ref={boxRef} className="player-box bg-black">
        <div className="absolute inset-0">
          {/* VOD replay lives under the "replay" tab; BROWSING happens outside
              the player since cycle 6b (desktop: bottom dock; mobile: the chat
              panel's armed VODs tab) — so browsing never unmounts the replay
              iframe. Picking a VOD sets tab → "replay" and mounts it fresh
              (keyed by VOD id, so a different pick remounts from 0). */}
          {/* Player content is driven by `tab` (the always-visible toggle), so a fallback can
              take over even while live, and the live stream lives behind the "Live" tab. */}

          {/* A registered fallback (the install's plugin — app/lib/plugins/player.ts);
              available regardless of live state. */}
          {fallback && <fallback.Player active isSignedIn={isSignedIn} collapsed={fallbackCollapsed} onToggleCollapsed={onToggleFallbackCollapsed} />}

          {/* The offline card: the end of the chain when this install registers no fallback
              (live → featured → registered fallbacks → offline). */}
          {tab === "live" && !live && fallbackIds.length === 0 && (
            <div className="flex h-full w-full items-center justify-center text-sm text-muted">Offline</div>
          )}

          {/* Replay — the picked VOD. A pick is a click, and `allow="autoplay"`
              delegates that activation to the frame, so unmuted autoplay is allowed
              wherever the browser honours delegated activation (where it does not,
              YouTube shows a paused player — nothing worse); only the device's own
              "start muted" setting mutes it. */}
          {/* The site's own past stream: its recordings joined on the clock, its own position bar. */}
          {tab === "replay" && selectedVod?.streamId && replay && replay.stream.streamId === selectedVod.streamId && (
            <PastStreamPlayer
              key={`stream-${replay.stream.streamId}`}
              stream={replay.stream}
              peertubeOrigin={replay.peertube}
              startAt={replay.startAt}
              prefer={replaySource ?? undefined}
              startMuted={vodStartMuted}
              embedHost={embedHost}
              captions={captions}
            />
          )}
          {/* Its read failed: the words a frame that cannot play says (adapters/youtube.ts). */}
          {tab === "replay" && selectedVod?.streamId && replayFailed && (
            <div className="absolute inset-0 flex items-center justify-center bg-scrim-heavy px-6 text-center">
              <p className="text-sm text-body-dim">This video can&apos;t play here.</p>
            </div>
          )}
          {tab === "replay" && selectedVod && !selectedVod.streamId && (
            <YouTubeFrame
              key={`vod-${selectedVod.id}`}
              src={`https://www.youtube.com/embed/${selectedVod.id}?${YT_EMBED_PARAMS}${vodStartMuted ? "&mute=1" : ""}`}
              title={`Replay: ${selectedVod.title}`}
              className={IFRAME_CLASS}
              allow={IFRAME_ALLOW}
              referrerPolicy={IFRAME_REFERRER}
              playerKey={selectedVod.id}
              ready={ready}
            />
          )}

          {/* Live tab — the streamer's stream on the chosen platform. */}
          {tab === "live" && live && !livePlayable && (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-6 text-center text-sm text-muted">
              {liveCard.kind === "elsewhere" ? (
                <p>Live on {platformLabel(liveCard.platform)}.</p>
              ) : liveCard.kind === "ended" ? (
                <p>The stream has ended.</p>
              ) : (
                <p>Live — but no player is set up on this site yet.</p>
              )}
              {/* Kick's embed switched off: the link stays wherever the stream may be on Kick. */}
              {kickChannel && liveCard.kind !== "ended" && (liveCard.kind === "none" || liveCard.platform === "kick") && (
                <a
                  href={`https://kick.com/${encodeURIComponent(kickChannel)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tap-hit-tall rounded-md bg-surface-2 px-3 py-1.5 text-body hover:bg-surface-3"
                >
                  Watch on Kick
                </a>
              )}
            </div>
          )}
          {tab === "live" && playLive && active === "sp" && (
            spThinPlayer ? (
              <StreamplaceThinPlayer startMuted={spStartMuted} channel={spChannel} onFallback={onToggleSpPlayer} media={media} captions={captions} />
            ) : (
              <div className={EMBED_BOX}>
                <iframe
                  src={spSrc}
                  title="Live stream — Streamplace"
                  className={IFRAME_CLASS}
                  allow={IFRAME_ALLOW}
                  referrerPolicy={IFRAME_REFERRER}
                  allowFullScreen
                />
              </div>
            )
          )}
          {tab === "live" && playLive && active === "yt" && ytSrc && (
            <YouTubeFrame
              key={ytSrc}
              src={ytSrc}
              title="Live stream — YouTube"
              className={IFRAME_CLASS}
              allow={IFRAME_ALLOW}
              referrerPolicy={IFRAME_REFERRER}
              playerKey={ytSrc}
              ready={ready}
            />
          )}
          {tab === "live" && playLive && active === "tw" && (
            <TwitchPlayer
              // Load-bearing, not decoration: adapters/twitch.ts has no destroy()
              // ("the caller empties the container"), so if this instance stayed
              // mounted across a channel change, create() would construct a SECOND
              // Twitch.Player into the same <div> — two players stacked in one
              // container. Keying by channel forces a fresh <div> (a fresh useId())
              // instead. This key covers a CHANNEL change only — a `parent` or
              // `muted` change recreates the adapter without a remount, and
              // TwitchPlayer's own teardown effect is what empties the container
              // for those (its `create`-keyed useEffect cleanup).
              key={twitchChannel}
              twSrc={twSrc}
              channel={twitchChannel}
              parent={embedHost}
              muted={twStartMuted}
              ready={ready}
              className={IFRAME_CLASS}
              allow={IFRAME_ALLOW}
              referrerPolicy={IFRAME_REFERRER}
              scope="live"
              onPlayerLive={onPlayerLive}
            />
          )}
          {/* Kick's own player, the caption under it: Kick picks the quality its embed plays. The
              frame gives up the caption's line rather than the box growing — every layout mode
              sizes the box from tokens. */}
          {tab === "live" && playLive && active === "kk" && kkSrc && (
            // Keyed on the box, not the frame: a new source replaces the whole box (EMBED_BOX).
            <div key={kkSrc} className="flex h-full w-full flex-col">
              <iframe
                src={kkSrc}
                title="Live stream — Kick"
                className="min-h-0 w-full flex-1 border-0"
                allow={IFRAME_ALLOW}
                referrerPolicy={IFRAME_REFERRER}
                allowFullScreen
              />
              <p className="shrink-0 px-2 py-1 text-center text-2xs text-muted">{KICK_EMBED_CAPTION}</p>
            </div>
          )}
          {/* Community is its own source, not the offline fallback of the Live
              tab. The status endpoint drops the featured streamer on the streamer's
              takeover (no community toggles while they are
              live), so this slot empties when he goes live and the viewer is
              moved by the source fallback in StreamView. */}
          {/* Nobody live, but the fallback playlist has videos — loop them in the
              community slot. A LIVE featured streamer always wins (the !community
              guard), so this only fills the state that previously showed nothing.
              URL rules live in loopPlaylistSrc — they are not obvious. */}
          {tab === "community" && !community && loopSrc && (
            <LoopFrame
              // Re-mount when the playlist itself changes (a mod edits it), not on
              // every status poll — the ids are the identity.
              key={loopSrc}
              ids={loopSrc}
              ready={ready}
              onVideo={onPlaylistVideo}
            />
          )}
          {tab === "community" && community && communitySource && (
            // One mount point, branching on platform — not two separate `&&`
            // blocks — so the community slot stays a single call site the way
            // it always was; only one of the two ever renders at once anyway.
            communitySource.platform === "youtube" ? (
              <YouTubeFrame
                // Re-mount when the chosen source changes so the player reloads.
                // The YouTube source's `id` is already the live video id when the
                // scrape found one (streamStatus.ts), so communitySource.id alone is right.
                key={communitySource.id}
                src={communitySrc(communitySource, embedHost)}
                title={`${community.display_name} — ${COMMUNITY_PLATFORM_LABEL.youtube}`}
                className={IFRAME_CLASS}
                allow={IFRAME_ALLOW}
                referrerPolicy={IFRAME_REFERRER}
                playerKey={communitySource.id}
                ready={ready}
              />
            ) : (
              <TwitchPlayer
                key={communitySource.id}
                // communitySrc's Twitch branch always mutes (autoplay=true&muted=true) —
                // the same `muted` value the plain iframe path already carried.
                twSrc={communitySrc(communitySource, embedHost)}
                channel={communitySource.id}
                parent={embedHost}
                muted={true}
                ready={ready}
                className={IFRAME_CLASS}
                allow={IFRAME_ALLOW}
                referrerPolicy={IFRAME_REFERRER}
                scope="community"
                onPlayerLive={onPlayerLive}
              />
            )
          )}
          {/* The caption box is the one thing of ours allowed over an embed's frame (pointer-events
              none); its CC control is in the top bar (StreamEmbedBar). */}
          {captionEmbed && <CaptionsOverlay player={{ source: captionEmbed, mode: null }} playing />}
        </div>
      </div>
    </div>
  );
}
