"use client";

import { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from "react";
import { authOrigin } from "@/app/lib/authOrigin";
import type { ChatMsg } from "@/app/lib/chatMsg";
import type { EmoteMap } from "@/app/lib/emoteMap";
import { playerPanelClass } from "@/app/lib/playerPanelClass";
import {
  availableSources, sourceFromState, stateForSource, fallbackSource, youtubeLiveSrc, kickLiveSrc, liveSourcesOn, liveSourceOn,
  LIVE_SOURCE_KEY, parseLiveSource, liveSourceFromLegacy, legacyForLiveSource, liveSourceFromState,
  type PlayerSource, type LiveSource, type PlayerState,
} from "@/app/lib/playerSource";
import {
  PLAYER_MODE_KEY, railModes, parsePlayerMode, foldOf, modeForTab, railTone, modeDetail,
  type RailMode, type RailTone,
} from "@/app/lib/playerMode";
import { fallbacksSwitchedOn, PlayerFallbacksProvider } from "@/app/lib/plugins/player";
import { useClientValue, useLocalStorageString } from "@/app/lib/useClientState";
import { ChatSidebar } from "@/app/features/chat";
import { ErrorBoundary } from "./ErrorBoundary";
import { Window } from "@/app/components/chrome";
import CommunityEmbedManager from "./CommunityEmbedManager";
import { useKeyboardShortcuts } from "@/app/lib/useKeyboardShortcuts";
import { usePanelResize, CHAT_WIDTH_VAR } from "@/app/lib/usePanelResize";
import { useSupportEntry } from "./useSupportEntry";
import dynamic from "next/dynamic";
import { type Vod } from "@/app/lib/vods";
import type { HomePayload } from "@/app/lib/homePayload";
import { type CommunitySource, type CommunityStatus, type LoopVideo, communityTarget } from "@/app/lib/streamView";
import { useKeyboardOpenDetection } from "@/app/lib/useKeyboardOpenDetection";
import { useKeyboardLift } from "@/app/lib/useKeyboardLift";
import { barVisibility, type BarVisibility } from "@/app/lib/barVisibility";
import { useStreamStatusPoll } from "@/app/lib/useStreamStatusPoll";
import { usePlatformStates } from "@/app/lib/usePlatformStates";
import { liveSourcesLive, liveCardReason } from "@/app/lib/livePlatforms";
import type { PublicSnapshot } from "@/app/lib/platformLiveness.generated.mjs";
import { useCoinHeartbeat } from "@/app/lib/useCoinHeartbeat";
import { useNarrowViewport, narrowViewportNow } from "@/app/lib/useNarrowViewport";
import { lsGet } from "@/app/lib/safeLocalStorage";
import { writeDockTab } from "@/app/lib/dockState";
import { firstPaintFor, foldForVisit, OPEN_HOME_EVENT, OPEN_LIVE_EVENT } from "@/app/lib/visitFold";
import { StreamEmbedBar } from "./StreamEmbedBar";
import { StreamPlayerArea, useCaptionsFeed, type OpenReplay, type PlaylistVideo } from "@/app/features/player";
import { StreamMetaBar } from "./StreamMetaBar";
import { ReplayBand } from "./ReplayBand";
import type { PastStream } from "@/app/lib/pastStreams";
import { useReplayPlatform } from "@/app/lib/replayState";
import { useReplayBand, useReplaySource } from "@/app/lib/replaySettings";
import { addressFor } from "@/app/lib/replayAddress";
import { platformLabel } from "@/app/lib/platforms";
import BottomDock from "./BottomDock";
import { CaretLeft } from "@phosphor-icons/react/dist/ssr";
import { setPlayerFolded } from "@/app/lib/playerHealth";

// The panel drop-shadow is not an inline style on the panels: it is
// `.bb-panel { box-shadow: var(--panel-shadow) }` in
// globals.css — inline beats every layer and every media query, so as long as
// it lived here the Shadow setting could not turn it off and phones could not
// opt out of it. Do NOT reintroduce a boxShadow inline style on either panel.
// The border stays inline: it is a real CSS border driven by the
// --frame-color / --frame-width vars (themeable from ChatSettings).

const NO_MODULES_OFF: readonly string[] = [];
const NO_EMBEDS_OFF: readonly string[] = [];

/** One of the site's own past streams as a VOD row: the list's own row, else one made from its id. */
function streamVod(vods: readonly Vod[], streamId: string, title = ""): Vod {
  return vods.find((v) => v.streamId === streamId) ?? { id: `stream:${streamId}`, title, duration: null, when: null, streamId };
}

export default function StreamView({
  isLive,
  initialPlayer = null,
  vods = [],
  homeInitial = null,
  ytChannelId,
  twitchChannel,
  spChannel,
  streamTitle,
  viewerCount,
  initialYtVideoId,
  initialLiveness,
  followerCount,
  donateUrl,
  subscribeUrl,
  streamerAvatar,
  streamerName,
  isSignedIn,
  userId,
  canonicalId,
  isMod,
  isAdmin = false,
  initialMessages,
  initialEmotes,
  offModules = NO_MODULES_OFF,
  embedsOff = NO_EMBEDS_OFF,
  liveSetUp,
  kickChannel = "",
  initialReplay = null,
}: {
  /** The past stream the address names (`?stream=<id>&t=…`, read on the server), or null: the
   *  player opens on it. */
  initialReplay?: OpenReplay | null;
  isLive: boolean;
  /** What the offline player has from the server render (a featured streamer, the playlist), or
   *  null while live or when the read failed. Seeds the status poll, so the first paint is its
   *  first answer. `lastStream`: the site's own last stream the offline player plays as a Replay. */
  initialPlayer?: { community: CommunityStatus | null; communities: CommunityStatus[]; loopVideos: LoopVideo[]; lastStream?: string | null } | null;
  vods?: Vod[];
  /** The Home body from the server render, or null when it was not ready in time. */
  homeInitial?: HomePayload | null;
  ytChannelId: string;
  /** The streamer's live YouTube broadcast id from the server render (v115), or null. */
  initialYtVideoId: string | null;
  /** Each platform's public live state from the server render (/stream/current `liveness`);
   *  `{ at: 0, platforms: {} }` when the render had none. usePlatformStates keeps it fresh. */
  initialLiveness: PublicSnapshot;
  twitchChannel: string;
  spChannel: string;
  streamTitle: string;
  viewerCount: number | null;
  followerCount: number | null;
  /** Where Donate goes (donateTarget.ts): the site's own page, an outside https link, or null =
   *  nowhere, and the button is hidden. */
  donateUrl: string | null;
  subscribeUrl: string;
  streamerAvatar: string | null;
  /** The streamer's display name (instance key streamer.displayName); "" when unset. */
  streamerName: string;
  isSignedIn: boolean;
  userId: string | null;
  canonicalId: string | null;
  isMod: boolean;
  /** The owner's account (site.users.is_admin) — see ChatSidebar. */
  isAdmin?: boolean;
  /** The newest page of chat history from the server render — see ChatSidebar. */
  initialMessages?: ChatMsg[];
  /** The emotes those rows use — see ChatSidebar. */
  initialEmotes?: EmoteMap;
  /** The module switches that are off (the home page reads them on the server). A registered
   *  fallback whose module is off is not offered anywhere in the player. */
  offModules?: readonly string[];
  /** The live sources switched off in the Stream tab (instance key player.embedsOff, read on the
   *  server per render). The Live row, its drop-down and the remembered source all go through
   *  liveSourcesOn / liveSourceOn. */
  embedsOff?: readonly string[];
  /** The live sources this install has a channel for (liveSourcesSetUp, server render). Omitted =
   *  all. None = the live player says there is no player for this site's platforms. */
  liveSetUp?: readonly LiveSource[];
  /** The Kick channel (platform.kick.slug), "" when unset: the Kick embed's channel, and the
   *  card's "Watch on Kick" link while the Stream tab has Kick's embed switched off. */
  kickChannel?: string;
}) {
  // The registered fallbacks whose module is on — this component's own reads, and the context
  // every player part below reads (usePlayerFallbacks).
  const offKey = offModules.join(",");
  const fallbacks = useMemo(() => fallbacksSwitchedOn(offKey ? offKey.split(",") : []), [offKey]);
  const fallbackIds = useMemo(() => fallbacks.map((f) => f.id), [fallbacks]);
  const fallbackFor = (t: string) => fallbacks.find((f) => f.id === t) ?? null;
  // The live source — platform AND the per-device opt-in to the in-house
  // WebRTC player for the stream.place slot (the embed iframe is the default;
  // the row's "site player" icon opts in, the player's "Use the embed"
  // opts back out, both through setSource) — is ONE persisted value
  // (app/lib/playerSource.ts). The two legacy keys are read only as
  // the fallback while the new key is absent, and written by nothing: the
  // first pick through setSource writes the new key forward and the legacy
  // pair is never consulted again on this device. SSR renders the streamplace
  // default (null store values) with no hydration mismatch — useClientState.ts.
  const [storedLive, setStoredLive] = useLocalStorageString(LIVE_SOURCE_KEY);
  const [legacyEmbed] = useLocalStorageString("embed_source");
  const [legacySpThin] = useLocalStorageString("chatStyle_spThinPlayer");
  const embedsOffKey = embedsOff.join(",");
  // Keyed by value: the server render hands a fresh array each time.
  const liveSetUpKey = liveSetUp ? liveSetUp.join(",") : null;
  const setUpList = useMemo(
    () => (liveSetUpKey === null ? undefined : liveSetUpKey ? (liveSetUpKey.split(",") as LiveSource[]) : []),
    [liveSetUpKey],
  );
  const [pfpFailed, setPfpFailed] = useState(false);
  // Compact view: hides the video embed bar + MetaBar to reclaim vertical
  // space. The chat tab bar's far-left toggle is what restores them.
  //
  // DELIBERATELY NOT PERSISTED, unlike every neighbouring
  // toggle. This one hides the support bar and the currency/Donate/Gift row —
  // barVisibility.ts's header is explicit that hiding a donate button costs
  // money. A remembered "hide the money" that a viewer set once weeks ago and
  // cannot see the cause of is a worse failure than re-tapping a toggle, so it
  // is session-scoped: every visit opens with the full player.
  const [barsHidden, setBarsHidden] = useState(false);
  // Twitch validates the player's `parent` against the actual embedding host,
  // so it must be the live hostname (whatever host the page or the /popout window runs on).
  // The install's own host during SSR, the live hostname after hydration.
  const embedHost = useClientValue(() => window.location.hostname, new URL(authOrigin()).hostname);

  // The one Support button (k, 2026-12-13): the Support window, signed in or a guest's (below).
  const support = useSupportEntry({ isSignedIn, donateUrl, subscribeUrl });

  const rootRef = useRef<HTMLDivElement>(null);
  const videoColRef = useRef<HTMLDivElement>(null);
  const videoPanelRef = useRef<HTMLDivElement>(null);
  const chatPanelRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrowViewport();
  // Panel resize + magnetic snap state machine (extracted to its own hook).
  // Declared here, above the fold code, because the visit rule and the
  // live edge below both call applyMode.
  // `defaultMode`: the visit's shape when nothing is stored, so the
  // server render and a fresh device paint the chat folded while offline.
  const { panelMode, snapZone, snapping, applyMode, resizeHandlers } =
    usePanelResize({ rootRef, panelRef: chatPanelRef, narrow, defaultMode: "normal" });
  // Selected video source for a featured community streamer (their sp/yt/tw-style
  // switcher). Defaults to the first source; reset when the featured streamer changes.
  // Its writer is Community's dropdown on the rail.
  const [communityPlatform, setCommunityPlatform] = useState<CommunitySource["platform"] | null>(null);
  // Which community streamer this viewer watches when more than one is live (0134: the viewer
  // chooses). Its writer is the bottom bar's chooser; null = the featured one. Kept in this page's
  // state only: a pick that leaves the list falls back to the featured one (communityTarget).
  const [communityPick, setCommunityPick] = useState<string | null>(null);
  // The VOD the viewer PICKED (or the address names): the Replay tab plays it, and the address
  // follows it. Browsing happens outside the player; only a pick changes it. With no pick, the
  // Replay tab plays the site's own last stream the offline playlist starts with (`vod` below).
  const [selectedVod, setSelectedVod] = useState<Vod | null>(() => {
    const s = initialReplay?.stream;
    return s ? streamVod(vods, s.streamId, s.title) : null;
  });
  // The site's own past stream the Replay tab plays (its recordings, chapters, the PeerTube it
  // frames): from the server render for an address, else fetched on a pick.
  const [replay, setReplay] = useState<OpenReplay | null>(initialReplay);
  const wantedRef = useRef<string | null>(initialReplay?.stream.streamId ?? null);
  // The stream whose read failed (404, network): the player says so until the next pick.
  const [replayFailed, setReplayFailed] = useState<string | null>(null);
  // Which content fills the player slot. The source toggle is ALWAYS visible —
  // a viewer can switch to a registered fallback (or a VOD) even mid-stream.
  // "live" shows the live/community stream; the OFFLINE TAB — the first registered
  // fallback (app/lib/plugins/player.ts), else Live and its offline card — is the
  // default whenever nothing is live.
  const offlineTab: PlayerState["tab"] = fallbackIds[0] ?? "live";
  // The shape the server paints (visitFold.firstPaintFor): the tab and fold the poll's first
  // answer and the visit rule would reach anyway, so neither moves anything after the paint.
  const communityAtLoad = !isLive && !!initialPlayer?.community;
  const replayAtLoad = !!initialReplay;
  const firstPaint = firstPaintFor({ live: isLive, community: communityAtLoad, playlist: (initialPlayer?.loopVideos.length ?? 0) > 0, offlineTab, replay: !!initialReplay, lastStream: !!initialPlayer?.lastStream });
  const [tab, setTab] = useState<PlayerState["tab"]>(firstPaint.tab);
  // What this tab is watching, for the per-source census. Seeded empty, not
  // "none": useStreamStatusPoll's mount effect fires its first poll before
  // this component's own effects have run, and the hydration render has
  // nothing but SSR defaults to report (storedMode/storedLive are still null,
  // currentSource is whatever stateForSource falls back to) — neither is the
  // viewer's real pick, so the first poll has nothing honest to say. An empty
  // ref (see useStreamStatusPoll's fetch) makes that poll cast no vote at all,
  // rather than a wrong one. Cost: a viewer who loads and leaves inside 30s is
  // never counted — an undercount of someone who barely watched, not a
  // miscount of someone who did.
  const sourceRef = useRef<string>("");
  // ── Live/community status poll (see useStreamStatusPoll) — also owns the
  // live/community-edge tab auto-switch. ──
  const { live, community, communities, liveViewers, loopVideos, lastStream, ytVideoId, liveness } =
    useStreamStatusPoll(isLive, viewerCount, initialYtVideoId, setTab, sourceRef, offlineTab, initialPlayer);
  // What the Replay tab plays: the pick, else the site's own last stream the offline playlist starts
  // with (the poll and the first paint land on Replay for it) — the same player, band and chat tab.
  const vod = selectedVod ?? (tab === "replay" && lastStream ? streamVod(vods, lastStream) : null);
  // The community entry on screen: the viewer's pick while it is listed, else the featured one.
  const shownCommunity = communityTarget({ community, communities }, communityPick);
  // Each platform's live state (the server render's, then the platformStates frame and the poll).
  // While a community streamer is the chat's target (the owner offline, as the send route decides),
  // the install's states say nothing about that streamer's channels: Send-to shows none unavailable.
  const platforms = usePlatformStates(initialLiveness, liveness, !(!live && shownCommunity));
  // Live subtitles: the socket's frames into the page's store, from the first commit (the words
  // showing are sent on connect); the CC control only where the module runs.
  useCaptionsFeed();
  const captionsOn = !offModules.includes("captions");
  // The Live row: the set-up sources the Stream tab leaves on, minus those whose platform is offline
  // or only scheduled (livePlatforms.ts) — no fail-open there: none left = the player's card.
  const liveOn = useMemo(
    () => liveSourcesLive(liveSourcesOn(embedsOffKey ? embedsOffKey.split(",") : [], setUpList), platforms),
    [embedsOffKey, setUpList, platforms],
  );
  // What that card says: live elsewhere, ended, or no player set up.
  const liveCard = liveCardReason(liveSourcesOn([], setUpList), liveOn, platforms);
  // Kick's embed is on in the Stream tab: Kick plays in the player, so the card never links out to it.
  const kickOffered = liveSourcesOn(embedsOffKey ? embedsOffKey.split(",") : [], setUpList).includes("kick");
  // A remembered source that is not offered plays the first one that is; nothing stored changes.
  const liveSource = liveSourceOn(parseLiveSource(storedLive) ?? liveSourceFromLegacy(legacyEmbed, legacySpThin), liveOn);
  const { active, spThinPlayer } = legacyForLiveSource(liveSource);

  // Fold (playerMode.ts): `player_mode` "folded" hides the picture and the bottom bar and keeps
  // the player playing; "none" is off — no player at all. Any other value is a record of the last
  // pick. Nothing stored (the server render, a fresh device) seeds from the stream state: offline
  // paints off from the first frame — no player embed in a stranger's HTML.
  // Identical on server and client, so hydration agrees; a device that HAS a
  // stored value is handled by the visit rule below, before paint.
  const [storedModeRaw, setStoredMode] = useLocalStorageString(PLAYER_MODE_KEY);
  const storedMode = storedModeRaw ?? firstPaint.playerMode;
  const { folded, off: playerOff } = foldOf(parsePlayerMode(storedMode));
  // Device-health telemetry: time spent with the video panel closed.
  useEffect(() => {
    setPlayerFolded(folded);
    return () => setPlayerFolded(false);
  }, [folded]);
  // Unfolding shows the player where it is (or starts it fresh after a close); folding keeps it
  // playing. The folded bar's close is what stops it.
  const toggleFold = useCallback(() => {
    setStoredMode(folded ? modeForTab(tab) : "folded");
  }, [folded, tab, setStoredMode]);
  const closePlayer = useCallback(() => setStoredMode("none"), [setStoredMode]);

  // ── One source selection (see app/lib/playerSource.ts) ──
  // The legacy triple (tab / active / spThinPlayer) is what the player area
  // consumes; `active` + `spThinPlayer` are derived from the one stored value.
  // "Community" is offered when a featured streamer is live OR when the fallback
  // playlist has anything in it — the icon promises something to watch, and both
  // states deliver one. Without the second clause a configured playlist would be
  // unreachable, because getStatus only reports `community` for a LIVE streamer.
  const hasCommunity = !!community || loopVideos.length > 0;
  const sources = useMemo(
    () => availableSources({ live, hasCommunity, fallbacks: fallbackIds, liveOn }),
    [live, hasCommunity, fallbackIds, liveOn]
  );
  const currentSource = sourceFromState({ tab, active, spThinPlayer });
  // Written in an effect, not during render: assigning a ref while rendering is
  // a side effect in render, and the next poll is at most 30s away.
  useEffect(() => {
    sourceRef.current = playerOff ? "none" : (currentSource ?? "none");
  }, [playerOff, currentSource]);
  const setSource = useCallback((next: PlayerSource) => {
    const st = stateForSource(next, { tab, ...legacyForLiveSource(liveSource) });
    setTab(st.tab);
    // Written whenever it differs from what is STORED (not from what is derived):
    // a device still on the legacy pair gets the new key on its first pick even
    // when the pick equals the legacy answer.
    const nextLive = liveSourceFromState(st);
    if (nextLive !== parseLiveSource(storedLive)) setStoredLive(nextLive);
  }, [tab, liveSource, storedLive, setStoredLive, setTab]);

  // THIS SOURCE's own liveness, straight from whichever TwitchPlayer is
  // mounted (StreamPlayerArea wires the same setter to both the Live tab's
  // own Twitch mount and the Community tab's featured-streamer one).
  //
  // It tints the Live rail icon and nothing else. The ingest poller stays
  // the only writer of `live` — coin earning, support-bar stream tagging and
  // the bot's live mode all key on that value, and a third-party embed must
  // never be in a position to decide whether viewers earn coins.
  //
  // Worth having anyway: the poller runs at 60s with a session open and 180s
  // idle, behind a two-miss debounce, so the icon can be minutes wrong while
  // the viewer is looking straight at it. The player knows first.
  const [playerLiveHint, setPlayerLiveHint] = useState<{ scope: "live" | "community"; live: boolean | null } | null>(null);
  // Shape changed (boolean → tagged object), so the raw setter can't be
  // handed to TwitchPlayer directly — wrapped once, stable across renders
  // (setPlayerLiveHint itself never changes identity), so TwitchPlayer's own
  // reporting effect does not loop.
  const setTwitchLiveHint = useCallback(
    (hint: boolean | null, scope: "live" | "community") => setPlayerLiveHint({ scope, live: hint }),
    [],
  );
  // ── The rail — the modes, their state colours and the active
  // mode's current option, all derived from the poll and the one persisted
  // live source. `fallbackUp: true`: a fallback's own player reports its state and
  // the rail has no cheaper signal; a grey fallback would mean a DOWN service,
  // so it waits on the player exposing one. (Declared after
  // setSource because selectMode closes over it.)
  const railStatus = {
    // Both guards below are load-bearing and neither subsumes the other —
    // read this before simplifying to just one of them.
    //
    // `scope === "live"`: StreamPlayerArea wires the SAME onPlayerLive setter
    // to both the Live tab's own Twitch mount and the Community tab's
    // featured-streamer mount, so the hint alone can't say which produced it.
    // Structural, not timing-dependent: switching from a live Twitch featured
    // streamer (Community tab) to the streamer's own Twitch (Live tab) unmounts one
    // TwitchPlayer and mounts a fresh one; `currentSource` flips to "twitch"
    // in the SAME render as the tab switch, one commit before the new mount's
    // reporting effect fires. Without the scope tag, that one paint would
    // read the stale `{ live: true }` the Community mount left behind and
    // show the Live icon red off a different streamer's broadcast.
    //
    // `currentSource === "twitch"`: a live-tab-scoped hint still goes stale
    // when the viewer picks a DIFFERENT live-tab source — Twitch's mount
    // unmounts (StreamPlayerArea only renders it while `active === "tw"`) and
    // nothing tells it to report null on the way out, so its last value would
    // otherwise outlive it and keep tinting the icon after a move to YouTube.
    // `currentSource` (not `liveSource`: see below) is read fresh every
    // render, so it drops the stale value with no effect needed.
    //   `liveSource` is the viewer's PERSISTED Live-tab pick and does not
    //   change while they are on the Community tab, so comparing against it
    //   would let a live report from the featured streamer's own Twitch mount
    //   (scope "community", but on a device whose remembered Live pick also
    //   happens to be Twitch) pass this check too. `currentSource` collapses
    //   tab + active into "twitch" only when the Live tab's own Twitch mount
    //   is the one actually on screen.
    live: (playerLiveHint?.scope === "live" && currentSource === "twitch" ? playerLiveHint.live : null) ?? live,
    communityLive: !!community,
    hasPlaylist: loopVideos.length > 0,
    fallbackUp: true,
  };
  const tones = Object.fromEntries(railModes(fallbackIds, true).map((m) => [m, railTone(m, railStatus)])) as Record<RailMode, RailTone>;
  // Folded and playing, the rail still names what plays (its item and detail); off, nothing.
  const mode = playerOff ? "none" : modeForTab(tab);
  // The platform a replay actually plays from: the joined player says (it may play from another
  // than the one chosen, where the chosen one lacks the moment); a mirror VOD is YouTube's.
  const replayPlatform = useReplayPlatform();
  const replaySourceLabel = tab !== "replay" ? null
    : vod?.streamId ? (replayPlatform ? platformLabel(replayPlatform) : null)
    : "YouTube";
  const detail = playerOff ? null : modeDetail(modeForTab(tab), {
    liveSource, communityName: shownCommunity?.display_name ?? null, hasPlaylist: loopVideos.length > 0,
    replaySource: replaySourceLabel,
  });
  const [replaySource] = useReplaySource();
  const [bandOpen, toggleBand] = useReplayBand();
  // The past stream on screen: its band always has the position bar to draw.
  const replayOn = tab === "replay" && replay && vod?.streamId === replay.stream.streamId ? replay.stream : null;
  // The playlist's video as YouTube names it (the bar under the video).
  const [playlistVideo, setPlaylistVideo] = useState<PlaylistVideo | null>(null);
  const selectMode = useCallback((m: RailMode) => {
    if (folded) setStoredMode(m);
    // Leaving the Replay drops the pick: a later landing on Replay plays the last stream, not it.
    if (m !== "replay") setSelectedVod(null);
    setSource(m === "live" ? liveSource : m);
  }, [folded, liveSource, setSource, setStoredMode]);
  const selectLiveSource = useCallback((s: LiveSource) => setSource(s), [setSource]);
  // The streamer going live while folded unfolds with Live — the same edge the poll
  // uses to move the tab (playerSource.edgeTab), read here as a transition. A replay is left as it is.
  const prevLiveRef = useRef(live);
  useEffect(() => {
    if (folded && live && !prevLiveRef.current && tab !== "replay") setStoredMode(modeForTab(tab));
    prevLiveRef.current = live;
  }, [live, folded, tab, setStoredMode]);

  // ── The visit rule (app/lib/visitFold.ts): the fold follows the
  // stream state on every visit. Once, from the SERVER's isLive — not the
  // poll, which may be a beat behind — and from what this device stored last
  // time (the seeded reads above stand in for "nothing stored", so a fresh
  // device gets no writes at all). A LAYOUT effect, so a returning viewer's
  // stored shape is corrected before the first paint rather than collapsing
  // in front of them. A fold made here is off, never folded-and-playing
  // (visitFold.ts). The dock's open tab
  // is written through the same localStorage store BottomDock subscribes to;
  // the phone pane is told by event because ChatSidebar owns that state.
  const [, setDockTabRaw] = useLocalStorageString("dock_tab");
  // Once: a ref guard, not an empty dependency list — exhaustive-deps is a
  // warning under eslint-config-next and the policy is zero standing warnings.
  // `applyMode` is a fresh function every render, so the effect re-runs and
  // returns at the guard; the rule itself applies exactly once per mount.
  const visitRan = useRef(false);
  useLayoutEffect(() => {
    if (visitRan.current) return;
    visitRan.current = true;
    // Both stored modes come from STORAGE, not the hooks: in the hydration
    // commit useSyncExternalStore still answers with the server snapshot (the
    // seeded "none"), so a hook-read rule would see "already folded" and leave
    // a stored unfolded player open on an offline visit.
    // The chat is shown on a first visit and kept as the viewer left it; a community feed on
    // at load unfolds the video to it.
    const communityOn = communityAtLoad;
    const v = foldForVisit({ live: isLive, community: communityOn, narrow: narrowViewportNow(), storedPlayerMode: lsGet(PLAYER_MODE_KEY) ?? storedMode, storedPanelMode: lsGet("panelMode"), replay: replayAtLoad });
    if (v.player === "fold") setStoredMode("none");
    else if (v.player === "unfold") setStoredMode(modeForTab(replayAtLoad ? "replay" : isLive ? "live" : communityOn ? "community" : offlineTab));
    if (v.chat !== null) applyMode(v.chat);
    if (v.openHome) {
      if (!narrowViewportNow()) setDockTabRaw(writeDockTab("home"));
      window.dispatchEvent(new Event(OPEN_HOME_EVENT));
    }
  }, [isLive, storedMode, setStoredMode, applyMode, setDockTabRaw, offlineTab, communityAtLoad, replayAtLoad]);

  // The live edge's second half: the player-unfold above already
  // exists; going live also unfolds a folded chat on desktop and moves a phone
  // sitting on Home to Live. Ref-guarded so it fires on the transition only.
  const prevLiveChatRef = useRef(live);
  useEffect(() => {
    if (live && !prevLiveChatRef.current) {
      if (!narrow && panelMode === "chatFolded") applyMode("normal");
      window.dispatchEvent(new Event(OPEN_LIVE_EVENT));
    }
    prevLiveChatRef.current = live;
  }, [live, narrow, panelMode, applyMode]);

  // If the selected source stops being offered (the streamer ends the stream while you
  // are on Twitch), fall back rather than leaving a dead player behind an icon
  // that is no longer in the row.
  // Microtask defer, matching the fallback players' volume restore: setSource fans out to
  // several setStates (including localStorage-backed ones), and doing that
  // synchronously in the effect pass triggers a cascading render.
  // fallbackSource answers with the viewer's own live choice, so the move
  // changes nothing they chose; on a device still on the legacy pair it is
  // the first write of the new key (the same, legacy-derived value).
  // With nothing offered at all (offline, no community, no registered fallback) there is nowhere
  // to move: the Live tab's offline card stays.
  useEffect(() => {
    if (!currentSource || sources.length === 0 || sources.includes(currentSource)) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) setSource(fallbackSource({ live, hasCommunity, fallbacks: fallbackIds }, { tab, active, spThinPlayer }));
    });
    return () => { cancelled = true; };
  }, [currentSource, sources, live, hasCommunity, tab, active, spThinPlayer, setSource, fallbackIds]);
  const [showEmbedMgr, setShowEmbedMgr] = useState(false);
  const keyboardOpen = useKeyboardOpenDetection();
  useKeyboardLift(chatPanelRef);


  // Keyboard shortcuts (desktop only). Alt+R / Shift+Alt+R toggle theatre mode
  // (mirrors Twitch's chat-hide binding); Shift+Alt+P opens popout chat.
  const toggleTheatre = () => applyMode(panelMode === "theatre" ? "normal" : "theatre");
  useKeyboardShortcuts([
    { combo: { key: "r", alt: true },              handler: toggleTheatre },
    { combo: { key: "r", alt: true, shift: true }, handler: toggleTheatre },
    { combo: { key: "p", alt: true, shift: true }, handler: () => window.open("/popout", "_blank", "width=420,height=820,popup=1") },
  ], !narrow);

  useCoinHeartbeat(isSignedIn, live);

  // Per-DEVICE auto-mute (settings → Player → "Start stream muted"; deviceLocal
  // registry entry, so desktop and phone can differ). How it reaches each player
  // differs: the two cross-origin iframes take a query param (changing the src
  // remounts the frame), the Twitch adapter path takes a constructor option, and
  // the in-house player takes a prop.
  const [autoMuteRaw] = useLocalStorageString("chatStyle_streamAutoMute");
  const autoMute = autoMuteRaw === "1";

  // ONE RULE FOR ALL THREE LIVE SOURCES. Muted autoplay is always permitted;
  // unmuted autoplay is refused on phones, and a refused player starts NOTHING.
  // The recovery panel only exists when the platform's API script loaded, so on
  // a phone this mute is what makes video appear at all, for YouTube and Twitch
  // as much as stream.place.
  //
  // THE VIEWPORT CLAUSE IS LATCHED, THE SETTING IS NOT — and the asymmetry is
  // the point. `startMuted` feeds ytSrc/twSrc (iframe srcs, and ytSrc is also a
  // React key) and twStartMuted (part of the Twitch adapter's `create` identity,
  // which recreates the adapter on change). `useNarrowViewport()` is a LIVE
  // matchMedia subscription, so reading it here means a desktop viewer dragging
  // their window across the breakpoint gets the live stream torn down, rebuilt
  // and silently muted — and again on the way back. This file already documents
  // that narrowing a desktop window is an ordinary thing people do.
  // So: the mobile clause is answered ONCE and kept, while `autoMute` stays live
  // because a settings toggle must still apply immediately.
  //
  // Latched in a microtask off a mount effect (the house pattern — see the
  // transport restore in StreamplaceThinPlayer.tsx) rather than a lazy
  // initializer: this component server-renders, useNarrowViewport's server
  // snapshot is `false`, and `false` is what this state must ALSO be for the
  // hydration render or the first client markup disagrees with the server's.
  // The latch reads the media query directly, not the hook's value: during the
  // hydration render the hook is still serving the server snapshot, so a mount
  // effect that closed over it would latch "desktop" on every phone.
  const [narrowAtStart, setNarrowAtStart] = useState(false);
  useEffect(() => {
    Promise.resolve().then(() => setNarrowAtStart(narrowViewportNow()));
  }, []);
  const startMuted = narrowAtStart || autoMute;

  // No automatic fallback from stream.place to another source. Probing the
  // playlist and silently switching the viewer (combined with the player's own
  // demotion of a PERSISTED preference) would walk a viewer down the ladder on
  // one transient error with no way back.
  //
  // Every source is one click away in the source row, so an unreachable embed
  // is a visible dead player the viewer can act on rather than a silent
  // relocation. See the NO AUTOMATIC DEMOTION note in StreamplaceThinPlayer.

  // stream.place's embed is a WebRTC player. Its embed route DOES accept query
  // params (its `queryToProps` maps ?key=value straight onto PlayerProps, incl.
  // `muted`). On MOBILE, unmuted autoplay is blocked → the player's play() throws
  // NotAllowedError and its VideoRetry remounts the player every ~2-3s ("looping
  // on connect, never resolves", plus a stuck play/loading overlay). Starting it
  // MUTED lets mobile autoplay succeed (muted autoplay is always allowed), so the
  // viewer taps to unmute via the player's own controls. Desktop stays unmuted
  // unless the auto-mute setting says otherwise.
  // (Any control-bar auto-hide beyond that is the embed's own cross-origin UI.)
  // Picture-in-picture is gated on document.pictureInPictureEnabled inside their
  // own iframe — which is true only because our IFRAME_ALLOW list in
  // StreamPlayerArea.tsx delegates picture-in-picture to the frame.
  const spParams = new URLSearchParams();
  if (startMuted) spParams.set("muted", "true");
  const spSrc = `https://stream.place/embed/${spChannel}?${spParams.toString()}`;
  // YouTube live embeds carry YouTube's own inherent live latency (typically a
  // few seconds, more on normal-latency broadcasts). With no jump-to-live on the
  // bar, the bare iframe has NO client-side live-edge lever at all: seeking to
  // live, and a re-sync on tab return, both need the IFrame Player API (not
  // built). The real latency lever is enabling low-latency on the broadcast side.
  // `playsinline` because the embed's default on iOS is fullscreen.
  const ytSrc = youtubeLiveSrc({ videoId: ytVideoId, channelId: ytChannelId, autoMute: startMuted });
  // Twitch's player always uses the VIEWER's own Twitch session — we cannot feed
  // it our OAuth token, so ad-free playback requires the viewer's own sub/Turbo
  // logged into twitch.tv. No server-side ad bypass exists (ToS + infra); ads
  // are out of our control.
  const twSrc = `https://player.twitch.tv/?channel=${twitchChannel}&parent=${embedHost}&autoplay=true${startMuted ? "&muted=true" : ""}`;
  // Kick's player picks its own quality (the caption under it says so); muted like the others on a phone.
  const kkSrc = kickLiveSrc(kickChannel, startMuted);

  // Featured-streamer video sources + the currently selected one (defaults to
  // the first; falls back automatically when the featured streamer changes).
  const communitySources = shownCommunity?.sources ?? [];
  const communitySource =
    communitySources.find((s) => s.platform === communityPlatform) ?? communitySources[0] ?? null;

  // Bar visibility model — the rules (and WHY the two bars differ) live in
  // app/lib/barVisibility.ts, pure and unit-tested. Read it before changing any
  // of this; the two bars are not symmetric on purpose.
  //
  // FOLDED overrides all of it, and does so HERE rather than inside
  // barVisibility (that function's rules stay untouched). A folded
  // frame is exactly its top bar: the player and the meta bar are unmounted,
  // so the panel has no in-flow children left. Theatre and desktop compact
  // both return `overlay: true`, which takes the top bar out of the flow with
  // `position: absolute` — and a frame whose only child is absolute collapses
  // to its borders, leaving the bar unmoored over nothing. So a folded panel's
  // bars are always in flow, and the fold arrow stays reachable in theatre.
  const bars: BarVisibility = folded
    ? { overlay: false, topHidden: false, bottomHidden: false, barsInFlow: true }
    : barVisibility({ narrow, barsHidden, theatre: panelMode === "theatre" });

  // Video layout mode (desktop). In normal view the bars are in the flow and HUG
  // the video (attached, content-height frame, top-aligned, leftover below). In
  // theatre the bars are absolute overlays and there's nothing to hug, so the
  // video fills & centers in the whole column. --video-chrome — the room the
  // attached video leaves for the bars — is a CSS sum of the two chrome tokens
  // plus the frame borders (globals.css, .bb-video-col); the bars are
  // exactly their tokens tall, so nothing measures.
  // Desktop compact does not fill: the bars park as overlays and the dock
  // KEEPS its space ("compact hides the tabs, not the panel"); the column's
  // `bars-parked` class shrinks the attached video's chrome allowance to the
  // frame alone (globals.css). Theatre alone fills.
  // The phone is different: its compact hides the bars for real.
  const fillMode = panelMode === "theatre" || (narrow && !bars.barsInFlow);
  const barsParked = !narrow && barsHidden && panelMode !== "theatre";
  // A past stream's band (ReplayBand) hangs under the bottom bar while that bar is in the flow:
  // its caret only then. It stays mounted while the caret shows, so it folds both ways over a
  // transition: the video panel's data-band and the band's measured height drive --replay-band-h
  // (globals.css), which the band's height and the attached video's fit both read; the video gives
  // up only what the band needs beyond the room already free under it.
  const bandToggle = !folded && !!replayOn && !bars.overlay && !bars.bottomHidden;
  const onBandHeight = useCallback((px: number) => {
    videoPanelRef.current?.style.setProperty("--replay-band-content", `${px}px`);
  }, []);

  // Picking a VOD from EITHER host (desktop dock, mobile chat tab) switches
  // the player to replay without unmounting it.
  // A pick from a folded player (the phone offline) pulls it
  // down: the stored mode is the record of the last pick, so writing it IS the
  // unfold — the same write toggleFold makes.
  const openVod = (v: Vod) => {
    // A pick reads its stream again, even one whose read just failed.
    setReplayFailed(null);
    setSelectedVod(v);
    setTab("replay");
    if (folded) setStoredMode(modeForTab("replay"));
  };
  // A row of the site's own streams plays here — a pick, or the last stream the offline playlist
  // starts with: its recordings and chapters are fetched once the player is on (the page's frame
  // policy already names this install's PeerTube, proxy.ts), never a page load.
  const wantReplay = tab === "replay" && !playerOff ? vod?.streamId ?? null : null;
  useEffect(() => {
    wantedRef.current = wantReplay;
    if (!wantReplay || replay?.stream.streamId === wantReplay || replayFailed === wantReplay) return;
    void fetch(`/api/streams/${encodeURIComponent(wantReplay)}`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ stream: PastStream; peertube: string | null }>) : null))
      .catch(() => null)
      // Only the latest one lands: an earlier one answering late is dropped. A refused read (a 404,
      // the network) is said in the player until the next pick.
      .then((d) => {
        if (wantedRef.current !== wantReplay) return;
        if (d?.stream) setReplay({ stream: d.stream, startAt: null, peertube: d.peertube });
        else setReplayFailed(wantReplay);
      });
  }, [wantReplay, replay, replayFailed]);
  // The address follows a PICK (or the address the page opened on) while it plays: the main page
  // with the stream, without it once the player leaves it (replayAddress.ts). Never a navigation.
  // The last stream the offline playlist starts by itself leaves the address as it is.
  const addressStream = tab === "replay" ? selectedVod?.streamId ?? null : null;
  useEffect(() => {
    const next = addressFor(window.location.href, addressStream);
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) window.history.replaceState(null, "", next);
  }, [addressStream]);

  // A fallback panel's collapse (the box fits the panel; collapsible; a drag that
  // leaves too little room snaps to the collapsed row). Persisted per device and
  // per fallback (`<id>_collapsed` — the radio's key is unchanged), same mechanism
  // as dock_tab; the space-squeeze half lives in the fallback's player.
  const currentFallback = fallbackFor(tab);
  const [fallbackCollapsedRaw, setFallbackCollapsedRaw] = useLocalStorageString(`${currentFallback?.id ?? fallbackIds[0] ?? "fallback"}_collapsed`);
  const fallbackCollapsed = fallbackCollapsedRaw === "1";
  const toggleFallbackCollapsed = () => setFallbackCollapsedRaw(fallbackCollapsed ? "0" : "1");

  // Keyboard ramp arming — ONE boolean, two consumers that must never disagree:
  // [data-kb-ramp] on the column (which ramps) and [data-kb-ramp-host] on this
  // root (which publishes HOW FAR it ramps, as --pane-ceiling-rise, to both the
  // column and the chat panel's window layers). If the column ramps and the
  // host does not publish, a keyboard-up panel caps ~50px below the video's
  // edge; if the host publishes and the column does not ramp, it caps ~50px
  // ABOVE it — under the video. Derived from one expression so neither happens.
  const rampArmed = narrow && !barsHidden;
  // The "Show chat" edge strip below is up (desktop, chat out of the way).
  const chatEdge = !narrow && (panelMode === "theatre" || panelMode === "chatFolded");

  return (
    <PlayerFallbacksProvider value={fallbacks}>
    <div ref={rootRef} data-kb-ramp-host={rampArmed ? "" : undefined}
      className="flex flex-col md:flex-row h-full overflow-hidden gap-0"
      // The insets are set only in the installed app (globals.css); elsewhere this is the gap all round.
      style={{ padding: "max(var(--panel-gap, 12px), var(--inset-top, 0px)) var(--panel-gap, 12px) max(var(--panel-gap, 12px), var(--inset-bottom, 0px))" }}>

      {/* ── Left column — on DESKTOP "full" it collapses to zero width (not
           display:none) so the player iframe stays mounted and audio keeps
           playing. On a phone it does not collapse at all: narrow "full" is
           neutered (the style below is `!narrow`-gated) because the drag-up
           MEANS fold — the player folds and this column keeps
           its top bar. `group` powers the theatre-mode bar auto-hide. ── */}
      <div
        ref={videoColRef}
        // Keyboard ramp: the ramp arms whenever the top bar is present
        // (compact already pulled both bars) — only the theatre TOGGLES are
        // md:-gated (StreamEmbedBar's button, the Alt+R shortcut), not the
        // mode itself (it restores from localStorage, so narrowing a desktop
        // window can land in narrow + theatre), but `overlay`/`.player-fill`
        // are both `!narrow`-gated regardless, so theatre still needs no term
        // here. Two values, not a boolean: "on" keeps the TRANSFORM armed
        // through a panel-resize snap so the column never un-translates
        // mid-snap; "anim" additionally arms the TRANSITION, and only then —
        // Note: "on" is currently unreachable: narrow's
        // `onToggleFull` is `toggleFold`, so `applyMode` — and therefore
        // `snapping` — cannot fire while `rampArmed` (which is `narrow && …`).
        // The value is kept rather than simplified away because the CSS still
        // distinguishes it (globals.css `[data-kb-ramp]` vs `="anim"`) and
        // videoColRamp.test.ts pins this exact expression: a phone-reachable
        // snap coming back must find the transform still armed.
        // `onToggleFull`'s snap carries its own Tailwind
        // transition-[flex,width,opacity] on this same element, unlayered vs.
        // layered on `transition`, so the two transition rules must stay
        // mutually exclusive on the same `snapping` boolean or check-layering's
        // collision is real (see check-layering.mjs's ALLOW entry for this
        // file, which documents exactly this proof).
        data-kb-ramp={rampArmed ? (snapping ? "on" : "anim") : undefined}
        className={`group bb-video-col @container flex flex-col min-w-0 flex-none md:flex-1 ${barsParked ? "bars-parked" : ""} ${
          snapping ? "transition-[flex,width,opacity] duration-(--anim-slow) will-change-[flex,width] anim-ease" : ""
        }`}
        // Desktop only: on a phone "full" does not collapse this column —
        // the drag-up MEANS fold, so the bar stays and the player folds
        // in its own region (it plays on until the folded bar's close).
        style={
          !narrow && panelMode === "full"
            ? { flex: "0 0 0px", width: 0, overflow: "hidden", opacity: 0 }
            : chatEdge
              // The "Show chat" edge strip (below) is 1.5rem wide at the window's right edge: the
              // column keeps that much clear, so the strip sits beside the video, never over it.
              ? { marginRight: "max(0px, calc(1.5rem - var(--panel-gap, 12px)))" }
              : undefined
        }
      >
        {/* Video panel — a real rounded CSS border (--frame-color/--frame-width);
            no opaque backing, so the bars read against the page/video behind. */}
        <div
          ref={videoPanelRef}
          data-band={bandToggle ? (bandOpen ? "open" : "folded") : undefined}
          // A folded chat leaves the video panel alone on the row exactly as
          // theatre does — no chat border, no chat width to sit against — so it
          // takes the same all-corners radius; without it the panel's right side
          // stayed square against nothing.
          className={`bb-panel rounded-tl-xl rounded-tr-xl md:rounded-tr-none md:rounded-bl-xl overflow-hidden relative flex flex-col ${
            playerPanelClass({ folded, fallbackClass: currentFallback?.panelClass ?? null, fillMode })
          } ${panelMode === "theatre" || panelMode === "chatFolded" ? "md:!rounded-xl" : ""}`}
          style={{
            border: "var(--frame-width, 2px) solid var(--frame-color, rgba(255,255,255,0.10))",
          }}
        >

          <ErrorBoundary>
            <StreamEmbedBar
              overlay={bars.overlay}
              hidden={bars.topHidden}
              occluded={narrow && keyboardOpen && !bars.topHidden}
              mode={mode}
              tones={tones}
              detail={detail}
              onSelectMode={selectMode}
              liveSource={liveSource}
              liveOn={liveOn}
              onSelectLiveSource={selectLiveSource}
              communityPlatforms={communitySources}
              communityPlatform={communitySource?.platform ?? null}
              onSelectCommunityPlatform={(p) => setCommunityPlatform(p as CommunitySource["platform"])}
              folded={folded}
              onFold={toggleFold}
              onClose={folded && !playerOff ? closePlayer : null}
              isMod={isMod}
              setShowEmbedMgr={setShowEmbedMgr}
              narrow={narrow}
              panelMode={panelMode}
              applyMode={applyMode}
              // An embed on the Live tab, the same case StreamPlayerArea draws an embed's captions for
              // (our own player keeps the control in its own bar).
              captions={captionsOn && !folded && tab === "live" && live && liveOn.length > 0 && !(active === "sp" && spThinPlayer)}
              // The past stream playing, when it keeps a transcript (PastStreamPlayer draws the window).
              pastCaptions={captionsOn && !folded && replayOn && replayOn.transcriptLangs.length > 0 ? replayOn.transcriptLangs : null}
            />
          </ErrorBoundary>

          {/* Player — sized by .player-attached / .player-fill (see globals.css).
              In normal view the bars HUG the video (attached, top-aligned, the
              video the largest 16:9 that fits the column minus --video-chrome,
              which is sized from the token sum rather than measured, leftover
              below); in theatre / bars-hidden it fills & centers. It is
              NEVER squished out of 16:9 and never cropped: the room beside
              or around the box is black (globals.css), never the page. On
              mobile it's a natural full-width 16:9 block and the page scrolls.
              Folded, the region between the bars collapses over a
              transition and expands over the same one — see .player-fold-region in
              chrome.css. The region is never conditional (an element that
              remounts on unfold has no prior value to transition from), and
              neither is the player while folded: it keeps playing at zero
              height, as the desktop Community full screen keeps it at zero
              width, and unfolds where it is. Only off ("none": the folded
              bar's close, a fold the site makes) removes it. */}
          <div
            className="player-fold-region"
            data-folding={folded ? "" : undefined}
          >
            {!playerOff && (
              <ErrorBoundary>
                <StreamPlayerArea
                  isSignedIn={isSignedIn}
                  fallbackCollapsed={fallbackCollapsed}
                  onToggleFallbackCollapsed={toggleFallbackCollapsed}
                  tab={tab}
                  live={live}
                  active={active}
                  spSrc={spSrc}
                  ytSrc={ytSrc}
                  twSrc={twSrc}
                  kkSrc={kkSrc}
                  twitchChannel={twitchChannel}
                  twStartMuted={startMuted}
                  community={shownCommunity}
                  communitySource={communitySource}
                  loopVideos={loopVideos}
                  embedHost={embedHost}
                  selectedVod={vod}
                  vodStartMuted={autoMute}
                  spThinPlayer={spThinPlayer}
                  spStartMuted={startMuted}
                  spChannel={spChannel}
                  onToggleSpPlayer={() => setSource("streamplace")}
                  onPlayerLive={setTwitchLiveHint}
                  livePlayable={liveOn.length > 0}
                  liveCard={liveCard}
                  kickChannel={kickOffered ? "" : kickChannel}
                  media={{ streamTitle, streamerName, streamerAvatar }}
                  captions={captionsOn}
                  replay={replay}
                  replayFailed={!!vod?.streamId && replayFailed === vod.streamId}
                  replaySource={replaySource}
                  onPlaylistVideo={setPlaylistVideo}
                />
              </ErrorBoundary>
            )}
          </div>

          {!folded && (
            <ErrorBoundary>
              <StreamMetaBar
                overlay={bars.overlay}
                hidden={bars.bottomHidden}
                live={live}
                community={shownCommunity}
                communities={communities}
                onPickCommunity={setCommunityPick}
                tab={tab}
                streamerAvatar={streamerAvatar}
                streamerName={streamerName}
                pfpFailed={pfpFailed}
                setPfpFailed={setPfpFailed}
                streamTitle={streamTitle}
                selectedVod={vod}
                followerCount={followerCount}
                liveViewers={liveViewers}
                onSupport={support.open}
                replayStream={replayOn}
                playlistVideo={playlistVideo}
                band={bandToggle ? { open: bandOpen, onToggle: toggleBand } : null}
              />
            </ErrorBoundary>
          )}
          {bandToggle && replayOn && (
            <ErrorBoundary>
              <ReplayBand stream={replayOn} narrow={narrow} open={bandOpen} onHeight={onBandHeight} />
            </ErrorBoundary>
          )}

        </div>{/* end video panel frame */}

        {/* ── Bottom dock (desktop) — the registry-armed tab strip in the
             leftover space below the video; the video is sized by the chat
             resize. Fade/collapse/measure rules live in
             BottomDock. On mobile the same registry arms tabs into the chat
             tab bar instead — there is no dock on a phone. Picking a VOD in
             either host switches the player to replay WITHOUT unmounting it.
             Compact keeps the dock with its tab row parked as an overlay;
             theatre alone removes it. ── */}
        {!narrow && panelMode !== "theatre" && (
          <ErrorBoundary>
            <BottomDock
              videoColRef={videoColRef}
              barsOverlay={barsParked}
              vods={vods}
              homeInitial={homeInitial}
              selectedVodId={vod?.id ?? null}
              onPickVod={openVod}
              isSignedIn={isSignedIn}
              userId={userId}
              live={live}
              isAdmin={isAdmin}
              onWatchCommunity={() => selectMode("community")}
            />
          </ErrorBoundary>
        )}
      </div>

      {/* ── Resize handle — desktop only, transparent drag target. Drag runs
           the full continuum into a magnetic zone that arms a snap on release;
           the state machine lives in usePanelResize. ── */}
      {panelMode === "normal" && (
        <div
          className="hidden md:block shrink-0 cursor-col-resize relative z-10 touch-none"
          style={{ width: "var(--panel-gap, 12px)" }}
          {...resizeHandlers}
        >
          {/* Always-grabbable hit area straddling the seam — stays usable even
              when --panel-gap is 0 (the visual gap collapses but the drag
              target doesn't). Absolute so it never adds layout width. */}
          <div className="absolute inset-y-0 left-1/2 -translate-x-1/2 w-3 cursor-col-resize" />
        </div>
      )}

      {/* ── Chat sidebar — glass gradient border frame ── */}
      {/* Mobile: no top border (the video frame's bottom edge is the shared seam,
          and `.bb-video-col::after` casts the seam shadow down onto this
          panel) — owned by the media query in globals.css, NOT by an inline
          `narrow ? 0`, so it survives SSR's desktop-first first paint. */}
      {/* Desktop: full gradient border on all sides */}
      {/* The panel IS the keyboard layer — it rises by K while the
          pinned shell holds still; its top tucks behind the video column (z +
          backing in globals.css' phone block).
          The snap-zone highlight is an OUTLINE, not a ring: `ring-*` is a
          box-shadow, and .bb-panel's unlayered box-shadow beats it, so a
          ring would never render (check-layering's box-shadow family). */}
      <div
        ref={chatPanelRef}
        className={`bb-panel bb-chat-panel shrink-0 flex flex-col rounded-bl-xl rounded-br-xl md:rounded-bl-none md:rounded-tr-xl overflow-hidden flex-1 min-h-0 md:flex-none ${
          panelMode === "full" ? "md:!rounded-xl" : ""
        } ${
          snapping ? "transition-[width,padding] duration-(--anim-slow) will-change-[width] anim-ease" : ""
        } ${snapZone ? "outline-2 -outline-offset-2 outline-blue-400/50" : ""}`}
        style={{
          borderStyle: "solid",
          borderColor: "var(--frame-color, rgba(255,255,255,0.10))",
          // Top width lives in globals.css (.bb-chat-panel) so the media
          // query can zero it on phones — an inline value would beat it.
          // Theatre or a folded chat: no L/R border so the collapsed panel leaves no sliver.
          borderBottomWidth: "var(--frame-width, 2px)",
          borderLeftWidth: !narrow && (panelMode === "theatre" || panelMode === "chatFolded") ? 0 : "var(--frame-width, 2px)",
          borderRightWidth: !narrow && (panelMode === "theatre" || panelMode === "chatFolded") ? 0 : "var(--frame-width, 2px)",
          width: narrow ? undefined
            : (panelMode === "theatre" || panelMode === "chatFolded") ? 0
            : CHAT_WIDTH_VAR,
          overflow: !narrow && (panelMode === "theatre" || panelMode === "chatFolded") ? "hidden" : undefined,
        }}
      >
        <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
          <ErrorBoundary>
            <ChatSidebar isSignedIn={isSignedIn} userId={userId} canonicalId={canonicalId} isMod={isMod} isAdmin={isAdmin}
              initialMessages={initialMessages} initialEmotes={initialEmotes}
              onToggleFull={narrow ? toggleFold : () => applyMode(panelMode === "full" ? "normal" : "full")}
              isFull={narrow ? folded : panelMode === "full"}
              // Same button, two verbs: on a phone the handler above IS the
              // player fold, so the bar must not call it "Community mode".
              fullKind={narrow ? "fold" : "community"}
              onFoldChat={narrow ? undefined : () => applyMode("chatFolded")}
              compact={barsHidden}
              narrow={narrow}
              onToggleCompact={() => setBarsHidden((v) => !v)}
              vods={vods}
              homeInitial={homeInitial}
              selectedVodId={vod?.id ?? null}
              onPickVod={openVod}
              onWatchCommunity={() => selectMode("community")}
              communityKey={shownCommunity?.key ?? null}
              replayStream={replayOn} />
          </ErrorBoundary>
        </div>
      </div>

      {/* ── Edge tabs — the way back out of the snapped endpoint states. For a
           FOLDED chat the tab is always visible (a hover-only tab at opacity 0
           is too easy to miss); dim, full strength on hover. In
           theatre (video alone, the viewer's choice) it keeps the proximity
           reveal, as does the full-mode "Show stream" tab below. ── */}
      {!narrow && (panelMode === "theatre" || panelMode === "chatFolded") && (
        <div className="hidden md:block fixed right-0 top-0 bottom-0 w-6 z-40 group/chatedge">
          <button
            onClick={() => applyMode("normal")}
            title="Show chat"
            aria-label="Show chat"
            className={`absolute right-0 top-1/2 -translate-y-1/2 flex items-center justify-center w-4 h-14 rounded-l-lg bg-surface-2 hover:bg-surface-3 border border-r-0 border-edge text-secondary hover:text-strong transition-all duration-(--anim-default) ${
              panelMode === "chatFolded" ? "opacity-60 hover:opacity-100" : "opacity-0 group-hover/chatedge:opacity-100"
            }`}
          >
            <CaretLeft size={12} weight="bold" />
          </button>
        </div>
      )}
      {!narrow && panelMode === "full" && (
        <div className="hidden md:block fixed left-0 top-0 bottom-0 w-6 z-40 group/streamedge">
          <button
            onClick={() => applyMode("normal")}
            title="Show stream"
            className="absolute left-0 top-1/2 -translate-y-1/2 flex items-center justify-center w-4 h-14 rounded-r-lg bg-surface-2 hover:bg-surface-3 border border-l-0 border-edge text-secondary hover:text-strong opacity-0 group-hover/streamedge:opacity-100 transition-all duration-(--anim-default)"
          >
            ›
          </button>
        </div>
      )}

      {/* Armed-snap hint while dragging inside a magnetic zone */}
      {snapZone && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-lg bg-raised/95 border border-edge-strong text-xs font-semibold text-strong shadow-xl pointer-events-none">
          {snapZone === "chatFolded"
            ? "Release to fold chat"
            : "Release for full-screen community"}
        </div>
      )}

      {showEmbedMgr && <CommunityEmbedManager onClose={() => setShowEmbedMgr(false)} />}

      {/* The guest's Support window: the tip, the one support flow that works
          without an account, hosted here because the usual host (UserMenu's
          card stack) needs a matrixId; the outside links; one line to sign in
          for the rest. */}
      {support.guestOpen && (
        <Window presentation="dialog" name="Support" title="Support" onClose={support.closeGuest} width={448}>
          <div className="p-4">
            <GuestSupportContent sections={["donation"]} onClose={support.closeGuest} signedIn={false} outside={support.outside} onSignIn={support.signIn} />
          </div>
        </Window>
      )}
    </div>
    </PlayerFallbacksProvider>
  );
}

// Loaded on demand: SupportContent pulls the Stripe embed bundle, which the
// stream page must not pay for until a guest actually opens Donate.
const GuestSupportContent = dynamic(() => import("./SupportContent"), { ssr: false });
