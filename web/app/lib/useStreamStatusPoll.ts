import { useState, useRef, useEffect } from "react";
import { siteName } from "./siteName.ts";
import type { RefObject } from "react";
import { getJson } from "./http";
import { keepIfEqual } from "./stableState";
import { edgeTab, type PlayerState } from "./playerSource";
import { tabId } from "./tabId";
import { getDelay, statusPollUrl } from "./playerDelay";
import { captionLangToAsk, captionsLiveLangs } from "./captions";
import { settingGet } from "./settingsRegistry";
import type { CommunityStatus, LoopVideo } from "./streamView";
import { livenessOf } from "./streamLiveness.ts";
import type { PublicSnapshot } from "./platformLiveness.generated.mjs";

/** Kept in step with StreamView's `tab` state — see app/lib/playerSource.ts. */
export type PlayerTab = PlayerState["tab"];

// Poll live status every 30s; also fires immediately on mount. Edge-detects
// live/community presence so the tab only auto-switches on the transition
// (offline→live shows the stream; live→offline goes to `offlineTab`) — never
// on every poll, which would yank a viewer out of a tab they deliberately
// chose.
export function useStreamStatusPoll(
  isLive: boolean,
  viewerCount: number | null,
  initialYtVideoId: string | null,
  setTab: (fn: (prev: PlayerTab) => PlayerTab) => void,
  /** The source this tab is watching right now, for the per-source census
   *  (app/lib/sourceCensus.ts). A REF, not a value: this poll runs on one
   *  interval for the page's lifetime with a []-dep closure, so a value passed
   *  by argument would be frozen at the first render — the same stale-closure
   *  problem the functional `setTab` updater already solves below. Empty
   *  string means "nothing known yet" (see the poll below) — that poll omits
   *  the census params instead of voting on a guess. */
  sourceRef: RefObject<string>,
  /** Where "everything went off" lands: the first registered fallback, else "live" (playerSource.edgeTab). */
  offlineTab: PlayerTab,
  /** The offline player's state from the server render (StreamView's `initialPlayer`), or null.
   *  Seeds the state below, so the first poll confirms what is painted instead of changing it. */
  initial: { community: CommunityStatus | null; communities: CommunityStatus[]; loopVideos: LoopVideo[]; lastStream?: string | null } | null = null,
) {
  const [live, setLive] = useState(isLive);
  // The live YouTube broadcast id (v115) — seeded by the server render, kept
  // fresh by the poll. It can take a few minutes to arrive after going live
  // (ingest's idle cadence + debounce), which flips the YouTube source once;
  // null while offline.
  const [ytVideoId, setYtVideoId] = useState<string | null>(initialYtVideoId);
  const [community, setCommunity] = useState<CommunityStatus | null>(initial?.community ?? null);
  // Every community streamer the viewer may choose (featured first); StreamView keeps the pick.
  const [communities, setCommunities] = useState<CommunityStatus[]>(initial?.communities ?? []);
  // The community fallback playlist (v77). Only ever populated by the server
  // when nobody is live, which is exactly when the player uses it.
  const [loopVideos, setLoopVideos] = useState<LoopVideo[]>(initial?.loopVideos ?? []);
  // The site's own last stream, which the offline player plays as a Replay (lastStreamVod.ts);
  // sent beside the playlist, so null whenever the playlist is.
  const [lastStream, setLastStream] = useState<string | null>(initial?.lastStream ?? null);
  // Live viewer total — seeded by the server render, refreshed by the 30s
  // status poll below so the "N watching" count tracks the stream instead of
  // freezing at page-load. Kept when a poll omits the number (snapshot gap).
  const [liveViewers, setLiveViewers] = useState<number | null>(viewerCount);
  // Each platform's public live state from this poll (the answer's `liveness`, cut again through
  // the one sanitizer), for usePlatformStates; null until a poll carries one. A degraded answer
  // without it keeps the last one — usePlatformStates keeps the newest anyway.
  const [liveness, setLiveness] = useState<PublicSnapshot | null>(null);
  const liveWasOn = useRef(isLive);
  // Seeded with what is painted: the first poll's edge is then a real change, not the server's
  // own answer arriving a second time (StreamView seeds `tab` from the same facts).
  const primaryWasOn = useRef(isLive || !!initial?.community || (initial?.loopVideos.length ?? 0) > 0 || !!initial?.lastStream);

  // The tab title carries the one fact a backgrounded viewer wants — is the
  // stream on. Owned here because this hook owns live state,
  // and nothing else in the app writes document.title (the reason a plain
  // assignment is safe).
  useEffect(() => {
    document.title = live ? `🔴 LIVE — ${siteName()}` : siteName();
  }, [live]);

  useEffect(() => {
    const poll = () =>
      getJson<{ live?: boolean; community?: CommunityStatus | null; communities?: CommunityStatus[]; viewers?: number | null;
                loopVideos?: LoopVideo[]; lastStream?: string; ytVideoId?: string | null }>(
        // The census and the playing player's delay ride the poll that already
        // runs — no new timer, no new request; the server validates every value
        // against a closed vocabulary. An empty ref (StreamView's sourceRef seed)
        // fetches the bare endpoint: see statusPollUrl.
        // The subtitle language rides it too: the server translates only what someone asks for.
        statusPollUrl(sourceRef.current, tabId(), getDelay(), captionLangToAsk(settingGet("chatStyle_captionsOn"), settingGet("chatStyle_captionsLang"), captionsLiveLangs()[0])),
      )
        .then((d) => {
          setLive(!!d?.live);
          setYtVideoId(d?.live && typeof d.ytVideoId === "string" && d.ytVideoId ? d.ytVideoId : null);
          // keepIfEqual: these two are objects, so a plain set would mint a new
          // identity every 30s and re-render StreamView's whole subtree for a
          // payload that almost never changes. (live/viewers are primitives —
          // React bails on those by itself.)
          setCommunity(keepIfEqual(d?.community ?? null));
          // An older server sends no list: the featured entry is the whole of it.
          setCommunities(keepIfEqual(Array.isArray(d?.communities) ? d.communities : d?.community ? [d.community] : []));
          setLoopVideos(keepIfEqual(d?.loopVideos ?? []));
          setLastStream(typeof d?.lastStream === "string" && d.lastStream ? d.lastStream : null);
          const lv = livenessOf(d);
          if (lv) setLiveness(keepIfEqual<PublicSnapshot | null>(lv));
          if (!d?.live) setLiveViewers(null);
          else if (typeof d.viewers === "number") setLiveViewers(d.viewers);
          // Only an EDGE moves the tab (playerSource.edgeTab): a viewer who chose
          // a fallback mid-stream is not dragged back every poll. The streamer going
          // live takes over for everyone, a fallback included (StreamPlayerArea
          // unmounts a fallback's player when the tab leaves it) — and that edge is
          // keyed on `live` itself, because a configured loop playlist keeps
          // "something is on" true while they are offline. Everything going off →
          // the offline tab. The streamer ending while a community stream stays on
          // is not an edge: their sources leave the row and the source fallback
          // moves the viewer. (Functional updater so the []-dep effect never reads
          // a stale tab.)
          // Nothing featured and the site's own last stream to play: that edge lands on its Replay.
          const primaryOn = !!(d?.live || d?.community || d?.loopVideos?.length || d?.lastStream);
          const edge = {
            prev: { live: liveWasOn.current, primaryOn: primaryWasOn.current },
            next: { live: !!d?.live, primaryOn, lastStream: !d?.community && !!d?.lastStream },
          };
          // A replay playing is left alone (edgeTab's `current`).
          setTab((cur) => edgeTab(edge.prev, edge.next, offlineTab, cur) ?? cur);
          liveWasOn.current = !!d?.live;
          primaryWasOn.current = primaryOn;
        })
        .catch(() => {});
    poll();
    // A backgrounded tab does NOT skip the poll: "nothing it learns is
    // visible" is false because of the LIVE tab title (above) — the title is
    // exactly what a hidden tab shows. One tiny status GET per 30s is the
    // price of the going-live signal reaching pinned tabs. The
    // visibility-return poll below stays: the tab auto-switch is
    // edge-detected, so returning viewers must not wait out the interval.
    const id = setInterval(poll, 30_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") poll();
    };
    document.addEventListener("visibilitychange", onVisible);
    // Subtitles switched on or a language picked: asked at once, so a translation starts with the
    // next line rather than after the rest of the 30 s.
    const onSetting = (e: Event) => {
      const key = (e as CustomEvent<unknown>).detail;
      if (key === "chatStyle_captionsOn" || key === "chatStyle_captionsLang") poll();
    };
    window.addEventListener("bb:setting", onSetting);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("bb:setting", onSetting);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- one interval for the page's lifetime. offlineTab is fixed by the build (the installed plugin); setTab is a prop the rule cannot see through; listing it would tear down and re-arm the 30s timer on every parent render, so a re-rendering page would never actually reach a poll. The functional updater (see above) is what keeps the []-dep closure from reading a stale tab
  }, []);

  return { live, community, communities, liveViewers, loopVideos, lastStream, ytVideoId, liveness };
}
