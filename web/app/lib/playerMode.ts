// The rail's model: which of the three modes is on, what colour each icon
// reads, what the expanded item says. Pure — StreamView derives everything
// from `tab`, the poll status and the persisted live source, and
// StreamEmbedBar renders it.
//
// Two values hide the picture: "folded" keeps the player playing behind the folded bar (the fold
// button), "none" is OFF — no player mounted (the folded bar's close, and a fold the site makes on
// an offline visit). Every "none" stored before the two were told apart was written by a fold or
// the visit rule, and reads as off: nobody hears a player they had turned off.
// The other values are written by exactly three things — unfolding, a rail pick made while
// folded or off, and the going-live unfold — so a mode change on an unfolded player records
// nothing. Read the key as a fold flag that happens to carry the mode it was last written with,
// not as a remembered mode: the current tab is session state, and the going-live edge, not this
// key, decides where a fresh visit lands.
import { SOURCE_META, type FallbackId, type LiveSource, type PlayerState } from "./playerSource.ts";

/** The two modes every install has. After them come the REGISTERED FALLBACKS — player modes an
 *  install's plugin adds (app/lib/plugins/player.ts), each named by its id. With none registered
 *  the rail is Live · Community. */
export type BuiltinRailMode = "live" | "replay" | "community";
export type RailMode = BuiltinRailMode | FallbackId;
export type PlayerMode = RailMode | "folded" | "none";
export type RailTone = "off" | "available" | "live";

export const PLAYER_MODE_KEY = "player_mode";
/** The `community` mode plays a featured streamer, or the playlist while nobody is live: "Featured",
 *  so it never shares a word with the Community (the channels and DMs). The key stays `community`. */
export const MODE_LABEL: Record<BuiltinRailMode, string> = { live: "Live", replay: "Replay", community: "Featured" };

/** The rail, in order: Live, Replay while one plays (a pick from the VODs or Home), Featured, then
 *  each registered fallback's id. */
export function railModes(fallbacks: readonly FallbackId[], replaying = false): RailMode[] {
  return ["live", ...(replaying ? ["replay"] : []), "community", ...fallbacks];
}

export function parsePlayerMode(stored: string | null, fallbacks: readonly FallbackId[] = []): PlayerMode | null {
  return stored === "none" || stored === "folded" || railModes(fallbacks, true).includes(stored ?? "")
    ? (stored as PlayerMode)
    : null;
}

/** What a stored mode does to the player: `folded` hides the picture (both hiding values),
 *  `off` removes the player ("none" only). */
export function foldOf(m: PlayerMode | null): { folded: boolean; off: boolean } {
  return { folded: m === "folded" || m === "none", off: m === "none" };
}

/** A replay is its own mode (shown only while it plays). A fallback's tab is its mode. */
export function modeForTab(tab: PlayerState["tab"]): RailMode {
  return tab;
}

export type RailStatus = { live: boolean; communityLive: boolean; hasPlaylist: boolean; fallbackUp: boolean };

/** grey = nothing there · white = available · red = live. A fallback is available while up. */
export function railTone(mode: RailMode, s: RailStatus): RailTone {
  switch (mode) {
    case "live":      return s.live ? "live" : "off";
    case "community": return s.communityLive ? "live" : s.hasPlaylist ? "available" : "off";
    case "replay":    return "available";
    default:          return s.fallbackUp ? "available" : "off";
  }
}

/**
 * What the expanded item shows after " · ": the mode's current option, or null.
 *
 * A replay names the platform actually playing it ("Replay · PeerTube"), as Live names its source;
 * the recording's own title is the bottom bar's job, so this does not repeat it.
 */
export function modeDetail(
  mode: RailMode,
  d: { liveSource: LiveSource; communityName: string | null; hasPlaylist: boolean; replaySource: string | null },
): string | null {
  switch (mode) {
    case "live":      return SOURCE_META[d.liveSource].label;
    case "replay":    return d.replaySource;
    // Never the channel's name: the featured streamer is named on the bottom
    // bar, so the rail reads "Community" alone while someone is live.
    // "Playlist" survives — it says what is playing when nobody is, and it is
    // not a name.
    case "community": return d.communityName ? null : (d.hasPlaylist ? "Playlist" : null);
    default:          return null;
  }
}

const LIVE_ORDER: readonly LiveSource[] = ["native", "streamplace", "youtube", "twitch", "kick"];

/**
 * Which modes carry a second level. Live always does (its five sources).
 * Community does only when the featured streamer is on more than one platform
 * — one platform is not a choice, and an empty caret is a lie. This menu is
 * the platform switcher; it does not list live CHANNELS.
 */
export function modeHasMenu(mode: RailMode, s: { communityPlatforms: number; liveSources?: number }): boolean {
  // Live has its sources — unless the Stream tab's embed switches left only one.
  if (mode === "live") return (s.liveSources ?? LIVE_ORDER.length) > 1;
  if (mode === "community") return s.communityPlatforms > 1;
  return false;
}

/** A row in a mode's dropdown. `key` is the mode's own option vocabulary — a
 *  LiveSource for Live, a platform name for Community — so it is a string here
 *  and each consumer narrows it. */
export type ModeOption = { key: string; label: string; platform: string | null; checked: boolean };

/** The Live dropdown: the sources that are on (all five unless the Stream tab switched some off),
 *  plain names, the current one checked. */
export function liveOptions(current: LiveSource, on: readonly LiveSource[] = LIVE_ORDER): ModeOption[] {
  return LIVE_ORDER.filter((key) => on.includes(key)).map((key) => ({
    key, label: SOURCE_META[key].label, platform: SOURCE_META[key].platform, checked: key === current,
  }));
}

// The platforms a featured streamer can be watched on. Not SOURCE_META: that is
// keyed on OUR six sources, and a featured streamer's platform is whatever the
// community embed row says (`site.community_embeds`), which can name one we do
// not carry ourselves. Unknown platforms fall through to their raw name rather
// than being dropped — a row a viewer cannot pick is worse than an unstyled one.
const PLATFORM_LABEL: Record<string, string> = {
  youtube: "YouTube",
  twitch: "Twitch",
  streamplace: "Streamplace",
  kick: "Kick",
};

/**
 * The Community dropdown: one row per platform the featured streamer streams
 * on. `selected` is the viewer's pick; with none, the first source is what the
 * player shows (StreamView's `communitySources.find(...) ?? communitySources[0]`),
 * so that is the row that must read as checked.
 */
export function communityOptions(
  sources: readonly { platform: string }[],
  selected: string | null,
): ModeOption[] {
  const current = selected ?? sources[0]?.platform ?? null;
  return sources.map((s) => ({
    key: s.platform,
    label: PLATFORM_LABEL[s.platform] ?? s.platform,
    platform: s.platform,
    checked: s.platform === current,
  }));
}
