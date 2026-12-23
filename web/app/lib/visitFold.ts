// The fold follows the stream state on every visit: offline → player folded, Home open; live, or a
// featured community stream on → the player unfolded. The CHAT (the side panel) is never folded by
// a visit: a first visit shows it, and after that it is what the viewer last left it —
// otherwise a first-time viewer would meet a hidden chat on every offline visit. Going live still
// unfolds a folded chat (the live edge).
// StreamView seeds the FIRST PAINT from the server's `isLive` when this device
// has nothing stored (so a stranger's first frame is already the right shape),
// and runs this rule once in a layout effect for what IS stored — before
// paint, so a returning viewer never sees last visit's shape collapse into
// this one. Toggles made during a visit stand until the stream state changes
// (the live edge in StreamView).
//
// Pure. StreamView applies the answer: `player` by writing the fold key,
// `chat` through usePanelResize's applyMode, `openHome` by writing the dock's
// open tab and dispatching OPEN_HOME_EVENT for the phone pane (ChatSidebar
// owns that state and listens).
//
// Theatre and full-screen community are DELIBERATE picks and stand entirely on
// desktop: the dock is not mounted in either (StreamView's fillMode), so
// folding the player there would leave its bar over an empty column with no
// Home to open. A phone ignores panelMode and folds as usual.

export const OPEN_HOME_EVENT = "bb:open-home";
/** The streamer went live: a phone pane on ANY tab moves to Live, the same
 *  takeover the player makes. */
export const OPEN_LIVE_EVENT = "bb:open-live";

type VisitFold = {
  /** "fold" writes player_mode "none" (off: no player); "unfold" writes the current tab's mode; null = leave it. */
  player: "fold" | "unfold" | null;
  /** Desktop only. null = leave the stored panel mode alone. */
  chat: "chatFolded" | "normal" | null;
  openHome: boolean;
};

/**
 * The server render's shape for a device with nothing stored, from what the server knows: the
 * player tab the status poll's first answer would move to (playerSource.edgeTab from "nothing
 * on"), and whether the player paints folded ("none") or open (null). Open exactly when
 * foldForVisit would unfold it — live, or a featured streamer live — so neither the hydration
 * nor the visit rule changes the shape after the first paint. A playlist alone keeps the player
 * folded (the visit rule's default) but is still what the Featured tab plays.
 */
export function firstPaintFor<T extends string>(a: { live: boolean; community: boolean; playlist: boolean; offlineTab: T; replay?: boolean; lastStream?: boolean }): {
  tab: T | "live" | "community" | "replay";
  playerMode: null | "none";
} {
  // A past stream's address (?stream=): its replay, open, whatever else is on.
  if (a.replay) return { tab: "replay", playerMode: null };
  if (a.live) return { tab: "live", playerMode: null };
  if (a.community) return { tab: "community", playerMode: null };
  // The site's own last stream (offline, nothing featured) is a Replay; the player stays folded as
  // for the playlist.
  return { tab: a.lastStream ? "replay" : a.playlist ? "community" : a.offlineTab, playerMode: "none" };
}

export function foldForVisit(a: {
  live: boolean;
  /** A featured community stream is on (offline): the video has something to show. */
  community?: boolean;
  narrow: boolean;
  storedPlayerMode: string | null;
  storedPanelMode: string | null;
  /** The address names a past stream: the player opens on it; the chat stays as left. */
  replay?: boolean;
}): VisitFold {
  const v = visitRule(a);
  // A fold the SITE makes is off ("none"), never folded-and-playing: a visit never leaves a hidden
  // player running that this visitor did not start, so a fold left from last time ("folded") that
  // the rule would keep becomes off.
  return v.player === null && a.storedPlayerMode === "folded" ? { ...v, player: "fold" } : v;
}

function visitRule(a: Parameters<typeof foldForVisit>[0]): VisitFold {
  const folded = a.storedPlayerMode === "none" || a.storedPlayerMode === "folded";
  if (a.replay) return { player: folded ? "unfold" : null, chat: null, openHome: false };
  const deliberate = a.storedPanelMode === "theatre" || a.storedPanelMode === "full";
  if (a.live) {
    return {
      player: folded ? "unfold" : null,
      chat: !a.narrow && a.storedPanelMode === "chatFolded" ? "normal" : null,
      openHome: false,
    };
  }
  if (!a.narrow && deliberate) return { player: null, chat: null, openHome: false };
  // A community feed on: unfold the video to it; the chat stays as the viewer left it.
  if (a.community) return { player: folded ? "unfold" : null, chat: null, openHome: false };
  return { player: folded ? null : "fold", chat: null, openHome: true };
}
