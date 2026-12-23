"use client";
// Joins an adapter to the app: audio continuity, drift correction, and the two
// failure signals. It owns no policy — liveEdge.ts decides when to correct, and
// playerVolume.ts owns what a volume means.
//
// INERT WITHOUT AN ADAPTER. `create` is null whenever the platform's API
// script did not load, and then this hook does nothing at all. That is the
// additive rule: an ad blocker costs a viewer drift correction, never playback.
//
// IT PERSISTS EXACTLY ONE THING: the device's one level (VOLUME_KEY, shared by every player),
// and only a level the viewer evidently set. Muted or not is the visit's (visitMute.ts): told at
// teardown, applied at the next player's ready. No error path here moves the
// viewer to another source or writes a source preference — an auto-demotion that
// writes a PERSISTED preference strands viewers for a whole session.
import { useCallback, useEffect, useRef, useState } from "react";
import { liveEdgeAction } from "@/app/lib/liveEdge";
import {
  clampVolume, DEFAULT_VOLUME, migrateVolume, restorableVolume, shouldPersistAdapterRead, VOLUME_KEY,
} from "@/app/lib/playerVolume";
import { leaveMuted, visitMuted } from "@/app/lib/visitMute";
import { lsGet, lsRemove, lsSet } from "@/app/lib/safeLocalStorage";
import { registerAudioProbe } from "@/app/lib/playerHealth";
import { startDelaySampler } from "@/app/lib/playerDelay";
import type { AdapterSource, PlayerAdapter, PlayerEvent } from "@/app/lib/playerAdapter";

export type UsePlayerAdapterOpts = {
  source: AdapterSource;
  /** Builds the adapter. NULL when the platform API is unavailable. */
  create: (() => PlayerAdapter | null) | null;
  /** Re-create when this changes — a new channel, a new video id. */
  key: string;
  /** False for recorded video (the community fallback playlist): no live-edge correction. A
   *  return to a hidden tab measured the NEXT video's length as "drift" and seeked a VOD to its
   *  end. Default true (a live source). */
  liveEdge?: boolean;
  /** Told what is playing and where when the tab hides and at teardown (leaving the page, a source
   *  switch) — for a source that can say (adapter.nowPlaying). No timer: the player is never polled. */
  onPosition?: (p: { videoId: string; time: number; duration: number | null }) => void;
  /** Told each video's own title and channel as it begins (YouTube: the playlist's videos). */
  onVideo?: (v: { title: string; channel: string }) => void;
  /** This mount is the Live tab's stream: from ready on, keep its delay behind live in
   *  app/lib/playerDelay.ts — the platform's own figure when it publishes one
   *  (CAPABILITIES.latency), else unknown. Default false (a featured streamer, a VOD). */
  reportDelay?: boolean;
};


export type UsePlayerAdapterResult = {
  blocked: boolean;
  failure: { code: number; reason: string } | null;
  /** THIS SOURCE's own liveness, or null when it has not said. Never app-wide. */
  playerLiveHint: boolean | null;
  dismissFailure: () => void;
  play: () => void;
};

export function usePlayerAdapter({ source, create, key, liveEdge = true, onPosition, onVideo, reportDelay = false }: UsePlayerAdapterOpts): UsePlayerAdapterResult {
  // The latest callbacks, read when they are needed: the effect below must not re-create the
  // player when a parent hands a new function.
  const onPositionRef = useRef(onPosition);
  const onVideoRef = useRef(onVideo);
  useEffect(() => { onPositionRef.current = onPosition; onVideoRef.current = onVideo; });
  const adapterRef = useRef<PlayerAdapter | null>(null);
  const mountedAtRef = useRef(0);
  const hiddenAtRef = useRef<number | null>(null);
  const driftAtHideRef = useRef<number | null>(null);
  const viewerSeekedRef = useRef(false);

  const [blocked, setBlocked] = useState(false);
  const [failure, setFailure] = useState<{ code: number; reason: string } | null>(null);
  const [playerLiveHint, setPlayerLiveHint] = useState<boolean | null>(null);

  useEffect(() => {
    if (!create) return;
    const adapter = create();
    if (!adapter) return;
    adapterRef.current = adapter;
    mountedAtRef.current = Date.now();
    viewerSeekedRef.current = false;
    // Gates captureVolume below. A pre-ready getVolume() can legally return
    // NaN/undefined — clampVolume(NaN) is 0, a perfectly legal persisted
    // value — so a read taken before the player's handshake could write
    // silence. Only a player that has actually said "ready" may persist.
    let readySeen = false;
    // The level applied (or found) at ready — the baseline a later read must
    // differ from before it counts as the VIEWER's change.
    let appliedAtReady: number | null = null;
    // Started at the first ready (a player that never readies has nothing playing to measure).
    let stopDelay: (() => void) | null = null;

    // Persists the iframe's level ONLY when the viewer evidently set it:
    // post-ready, unmuted, above the floor, and moved since ready
    // (shouldPersistAdapterRead). Writing whatever the iframe reports on every
    // event would let one embed's 3% reach every player. Called on every
    // event below AND at teardown: teardown's own capture does not run on a
    // tab close, so a level set and then closed would otherwise be lost.
    const captureVolume = () => {
      if (!readySeen) return;
      const v = adapter.readVolume();
      if (shouldPersistAdapterRead(v, appliedAtReady) && v) lsSet(VOLUME_KEY, String(clampVolume(v.volume)));
    };

    const off = adapter.on((e: PlayerEvent) => {
      if (e.kind === "ready") {
        readySeen = true;
        // The one honest moment to apply our persisted level: before this,
        // the player has not finished its handshake and a setVolume() call
        // is silently lost. Level only. Restoring a level must
        // NEVER unmute: muted is how the player satisfies autoplay policy,
        // and clearing it here would turn a working stream into a refused
        // one (playerVolume.ts, rule 1).
        // Each embed keeps its OWN stored volume, so it is always set: to
        // the device's one level, or the default with none — so a source
        // switch never changes how loud it is, and an embed stuck at a
        // poisoned level of its own is brought back.
        migrateVolume(lsGet, lsSet, lsRemove);
        const level = clampVolume(restorableVolume(lsGet(VOLUME_KEY)) ?? DEFAULT_VOLUME);
        adapter.setVolume(level);
        appliedAtReady = level;
        // The visit's muted-or-not, once a player of this visit has gone
        // (visitMute.ts); the first player keeps what its frame started with.
        // A player that cannot unmute (PeerTube) takes it in its address.
        const m = visitMuted();
        if (m !== null && adapter.capabilities.mute) adapter.setMuted(m);
        // A recording (PeerTube's) is never the Live tab's stream: no delay behind live.
        if (reportDelay && !stopDelay && source !== "peertube") {
          // Twitch's figure is seconds to the broadcaster; 0 is what it says before it plays.
          stopDelay = startDelaySampler(source, null, () => {
            if (!adapter.capabilities.latency) return { seconds: null, method: "none" };
            const s = adapter.drift();
            return { seconds: s !== null && s > 0 ? s : null, method: "api" };
          });
        }
      }
      else if (e.kind === "blocked") setBlocked(true);
      else if (e.kind === "error") setFailure({ code: e.code, reason: e.reason });
      else if (e.kind === "online") setPlayerLiveHint(true);
      else if (e.kind === "offline") setPlayerLiveHint(false);
      else if (e.kind === "seekedBack") viewerSeekedRef.current = true;
      else if (e.kind === "video") onVideoRef.current?.({ title: e.title, channel: e.channel });
      // Not on ready itself: what an embed reports in the same tick as the
      // level just set may still be its own, and would be kept as the viewer's.
      if (e.kind !== "ready") captureVolume();
    });

    // Drift is sampled at the two visibility EDGES and nowhere else. Polling it
    // would be both waste and a temptation to correct mid-watch, which is ruled
    // out: the trigger is returning from a hidden tab.
    const tellPosition = () => {
      const cb = onPositionRef.current;
      const p = readySeen && cb ? adapter.nowPlaying?.() ?? null : null;
      if (p && cb) cb(p);
    };
    const onVisibility = () => {
      const a = adapterRef.current;
      if (!a) return;
      if (document.visibilityState === "hidden") {
        tellPosition();
        // A reload or a closed tab runs no teardown: a level set and not
        // followed by any player event is kept here.
        captureVolume();
        hiddenAtRef.current = Date.now();
        driftAtHideRef.current = a.drift();
        return;
      }
      const hiddenAt = hiddenAtRef.current;
      hiddenAtRef.current = null;
      if (hiddenAt === null || !liveEdge) return;
      const action = liveEdgeAction({
        driftAtHide: driftAtHideRef.current,
        driftOnReturn: a.drift(),
        hiddenMs: Date.now() - hiddenAt,
        sinceLoadMs: Date.now() - mountedAtRef.current,
        viewerSeeked: viewerSeekedRef.current,
        lever: a.capabilities.liveEdge,
      });
      if (action.kind !== "none") a.goLive();
    };
    document.addEventListener("visibilitychange", onVisibility);

    // Device-health telemetry: the reporter asks what this player sounds like on its
    // own timer. Unreadable stays unknown (null) — never guessed. Measurement only.
    const offProbe = registerAudioProbe(() => {
      if (!readySeen) return null;
      const v = adapter.readVolume();
      return v ? { silent: v.muted || v.volume === 0, vol: clampVolume(v.volume) } : null;
    });

    return () => {
      tellPosition();
      offProbe();
      stopDelay?.();
      document.removeEventListener("visibilitychange", onVisibility);
      // Belt-and-suspenders: every event above already captures the level,
      // but a viewer's LAST change before navigating away may never produce
      // another player event, so cleanup captures once more here too.
      captureVolume();
      // How the viewer leaves this player is how the visit's next one starts
      // — where the player can say (PeerTube's reports never say muted).
      const left = readySeen && adapter.capabilities.mute ? adapter.readVolume() : null;
      if (left) leaveMuted(left.muted);
      off();
      adapter.destroy();
      adapterRef.current = null;
    };
  }, [create, key, source, liveEdge, reportDelay]);

  return {
    blocked,
    failure,
    playerLiveHint,
    dismissFailure: useCallback(() => setFailure(null), []),
    play: useCallback(() => {
      setBlocked(false);
      adapterRef.current?.play();
    }, []),
  };
}
