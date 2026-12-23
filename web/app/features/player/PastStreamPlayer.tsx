"use client";
// A past stream in the site's player (the Replay tab's slot in StreamPlayerArea): its recordings
// joined into one timeline (pastStreamTimeline.ts) on the stream's clock (replayClock.ts). The frame
// fills the video box; the position bar across the whole stream is the band's (ReplayBand).
//
// ONE FRAME AT A TIME. The frame plays one recording (PeerTube's through its embed API, YouTube's
// through the IFrame API, Twitch's through its player API) from the platform the viewer chose in
// Watch on; a moment that platform lacks plays from one that has it. At the end of the stretch a
// recording plays, the next stretch's recording is loaded at its offset, and a gap is skipped. A
// seek inside the recording playing is the player's own seek; to another recording, or on a source
// whose API did not load, the frame is loaded again at the offset (the embed's own start).
//
// What plays now (the stream time, the platform) goes to replayState.ts for the bars and the band
// around the player; a seek they ask for comes back the same way.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { usePlayerAdapter } from "./usePlayerAdapter";
import { PlayerFailurePanel } from "./PlayerFailurePanel";
import { createYouTubeAdapter } from "./adapters/youtube";
import { createPeerTubeAdapter, frameChannel } from "./adapters/peertube";
import { createTwitchAdapter } from "./adapters/twitch";
import { playerScriptLoader } from "@/app/lib/playerScripts";
import { YT_EMBED_PARAMS } from "@/app/lib/playerSource";
import type { PlayerAdapter } from "@/app/lib/playerAdapter";
import { buildTimeline, locate, type TimelinePiece } from "@/app/lib/pastStreamTimeline";
import type { PastStream } from "@/app/lib/pastStreams";
import { momentOf, type Recording, type RecordingPlatform } from "@/app/lib/replayClock";
import { noteReplayRead, setReplayNow, takeReplaySeeks } from "@/app/lib/replayState";
import { PastCaptionsOverlay } from "./Captions";
import { rememberPosition, resumeAt } from "@/app/lib/replayResume";
import { visitMuted } from "@/app/lib/visitMute";

/** How often the player reads where the recording is (the band's bar, the chapter marked, the joins). */
const TICK_MS = 500;
/** How late a read may find the loaded piece past the end of its stretch and still move on (a
 *  hidden tab's timers run once a second at best). Wider would let a fresh frame's first read
 *  (0 before its own `start` applies) look like the end of an earlier stretch. */
const SLACK_S = 5;
/** How often the place reached is kept on the device while it plays (replayResume.ts). */
const KEEP_MS = 5000;
/** PeerTube's embed without its own title and link: the bar under the video names the stream. */
const PEERTUBE_PARAMS = "api=1&title=0&warningTitle=0&peertubeLink=0&autoplay=1";

/** A frame: the piece, where in it, a count that reloads it, and whether it starts muted — fixed
 *  when the visit or the frame before says so, so the address never changes under a playing frame;
 *  null = as the setting says (`startMuted`, which the server render cannot read: it follows it). */
type Loaded = { piece: TimelinePiece; offset: number; n: number; muted: boolean | null };

function frameSrc(l: Loaded, peertube: string | null, startMuted: boolean): string {
  const start = Math.max(0, Math.floor(l.offset));
  const muted = l.muted ?? startMuted;
  return l.piece.platform === "peertube"
    ? `${peertube}/videos/embed/${encodeURIComponent(l.piece.recordingId)}?${PEERTUBE_PARAMS}&start=${start}${muted ? "&muted=1" : ""}`
    : `https://www.youtube.com/embed/${encodeURIComponent(l.piece.recordingId)}?${YT_EMBED_PARAMS}&start=${start}${muted ? "&mute=1" : ""}`;
}

const same = (p: TimelinePiece, r: Recording) => p.platform === r.platform && p.recordingId === r.recordingId;

export function PastStreamPlayer({ stream, peertubeOrigin, startAt, prefer, startMuted = false, embedHost = "", captions = false }: {
  stream: PastStream;
  peertubeOrigin: string | null;
  /** Stream time to open at (`?t=`); null = where this device left it, else the start. */
  startAt: number | null;
  /** The platform chosen in Watch on; absent = none chosen (the timeline's own order). */
  prefer?: RecordingPlatform;
  startMuted?: boolean;
  /** Twitch's player checks the page's host. */
  embedHost?: string;
  /** The subtitles module is on: a stream with a kept transcript draws the caption window. */
  captions?: boolean;
}) {
  const tl = useMemo(() => buildTimeline(stream.pieces, stream.length, prefer, stream.order), [stream, prefer]);
  /** Where stream time `x` plays (the timeline: the chosen platform's recording wherever it holds the
   *  moment, a short lack not counted, another one's where not), and a gap carries on where playback does. */
  const place = useCallback((from: number): { piece: TimelinePiece; offset: number } | null => {
    let x = Math.max(0, from);
    while (x < tl.length) {
      const g = locate(tl, x);
      if (g.kind === "piece") return { piece: g.piece, offset: g.offset };
      if (g.kind !== "gap" || g.next === null || g.next <= x) return null;
      x = g.next;
    }
    return null;
  }, [tl]);

  const [loaded, setLoaded] = useState<Loaded | null>(() => {
    const p = place(startAt ?? 0) ?? place(0);
    return p ? { ...p, n: 0, muted: null } : null;
  });
  const [t, setT] = useState(() => (loaded ? loaded.piece.at + loaded.offset : 0));
  const tRef = useRef(t);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const twitchBox = `replay-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const adapterRef = useRef<PlayerAdapter | null>(null);
  const loadedRef = useRef(loaded);
  useEffect(() => { loadedRef.current = loaded; tRef.current = t; });

  // What plays, for the bars and the band around the player; nothing once it is gone.
  useEffect(() => { setReplayNow(t, loaded?.piece.platform ?? null); }, [t, loaded]);
  useEffect(() => () => { setReplayNow(0, null); noteReplayRead(null); }, []);

  const [scripts, setScripts] = useState({ youtube: false, twitch: false });
  const source = loaded?.piece.platform ?? "youtube";
  useEffect(() => {
    if (source === "peertube" || scripts[source]) return;
    let cancelled = false;
    void playerScriptLoader().load(source).then((ok) => { if (ok && !cancelled) setScripts((s) => ({ ...s, [source]: true })); });
    return () => { cancelled = true; };
  }, [source, scripts]);

  /** Muted or not for the next frame: the frame playing, where its player can say (its own mute
   *  button included), else what it started with (PeerTube never says, capabilities.mute). */
  const mutedNow = useCallback((): boolean | null => {
    const a = adapterRef.current;
    const v = a?.capabilities.mute ? a.readVolume() : null;
    return v ? v.muted : loadedRef.current?.muted ?? null;
  }, []);

  /** Move to stream time `to`: the playing recording seeks, another loads, a gap goes to its end. */
  const goTo = useCallback((to: number) => {
    const p = place(to);
    if (!p) return;
    const cur = loadedRef.current;
    const a = adapterRef.current;
    setT(p.piece.at + p.offset);
    // The subtitles move at once, not at the next read.
    noteReplayRead(p.piece.at + p.offset, true);
    if (cur && cur.piece === p.piece && a?.seek) a.seek(p.offset);
    else setLoaded({ piece: p.piece, offset: p.offset, n: (cur?.n ?? 0) + 1, muted: mutedNow() });
  }, [place, mutedNow]);
  useEffect(() => takeReplaySeeks(goTo), [goTo]);

  // Where it opens (replayResume.ts): `?t=`, else where this device left the stream, else 0; and
  // muted or not as the visit's last player was left (visitMute.ts), else as the setting says.
  // Read after mount: the server has no storage and the first render must match its markup, and
  // only by then has the player before this one gone and said how it was left. The frame already
  // loading is loaded again when either differs, before it has played.
  const openedRef = useRef(false);
  useEffect(() => {
    if (openedRef.current) return;
    openedRef.current = true;
    // The end is where the recordings end on the timeline played, not the stream's length: the
    // last one may end short of it, and a place at its end would open on its end screen.
    const end = tl.spans.reduce((m, s) => (s.piece ? Math.max(m, s.piece.length === null ? s.to : Math.min(s.to, s.piece.at + s.piece.length)) : m), 0);
    const at = resumeAt(stream.streamId, end, startAt);
    const muted = visitMuted();
    if (at === (startAt ?? 0) && (muted === null || muted === startMuted)) return;
    const p = place(at);
    if (!p) return;
    // Loaded again, never sought: a seek sent before the player is ready is lost (measured on the
    // preview: PeerTube played from 0). A microtask off the mount effect (the house pattern): no
    // setState in the effect pass itself.
    void Promise.resolve().then(() => {
      setT(p.piece.at + p.offset);
      setLoaded((cur) => ({ piece: p.piece, offset: p.offset, n: (cur?.n ?? 0) + 1, muted }));
    });
  }, [stream, startAt, startMuted, place, tl]);

  // The place reached, kept as it plays and when the page is left — only once the player has said
  // where it is, so a reload before that never overwrites the place with the opening second.
  const heardRef = useRef(false);
  const keptAtRef = useRef(0);
  useEffect(() => {
    const keep = () => { if (heardRef.current) rememberPosition(stream.streamId, tRef.current); };
    window.addEventListener("pagehide", keep);
    return () => { window.removeEventListener("pagehide", keep); keep(); };
  }, [stream.streamId]);

  // Another platform chosen: the same moment, from that platform when it holds it.
  const preferRef = useRef(prefer);
  useEffect(() => {
    if (preferRef.current === prefer) return;
    preferRef.current = prefer;
    const p = place(tRef.current);
    const cur = loadedRef.current;
    if (p && cur && p.piece !== cur.piece) setLoaded({ piece: p.piece, offset: p.offset, n: cur.n + 1, muted: mutedNow() });
  }, [prefer, place, mutedNow]);

  /** The stretch the loaded piece plays has ended: carry on with what follows it. */
  const carryOn = useCallback((now: number) => {
    const cur = loadedRef.current;
    if (!cur) return;
    const span = tl.spans.find((s) => s.piece === cur.piece && now >= s.from - 1 && now < s.to + SLACK_S);
    if (span && span.to < tl.length) goTo(span.to);
  }, [tl, goTo]);
  // The adapter reads it through a ref: `carryOn` changes with the Watch on choice (the timeline
  // does), and a new `create` would tear the adapter down and build another on the same frame.
  const carryOnRef = useRef(carryOn);
  useEffect(() => { carryOnRef.current = carryOn; });

  /** Stream time of a position in the loaded recording, on the clock. */
  const streamTime = useCallback((l: Loaded, pos: number) => {
    const rec = stream.recordings.find((r) => same(l.piece, r));
    return rec ? (momentOf(rec, pos) - stream.zero) / 1000 : l.piece.at + pos;
  }, [stream]);

  const create = useCallback((): PlayerAdapter | null => {
    const cur = loadedRef.current;
    if (!cur) return null;
    let a: PlayerAdapter | null = null;
    try {
      const el = frameRef.current;
      const w = window as unknown as { YT?: never; Twitch?: never };
      if (cur.piece.platform === "peertube" && peertubeOrigin && el) {
        a = createPeerTubeAdapter({ channel: frameChannel(el, peertubeOrigin), uuid: cur.piece.recordingId });
      } else if (cur.piece.platform === "youtube" && scripts.youtube && el && w.YT) {
        a = createYouTubeAdapter({ YT: w.YT, element: el });
      } else if (cur.piece.platform === "twitch" && scripts.twitch && w.Twitch) {
        a = createTwitchAdapter({
          Twitch: w.Twitch, containerId: twitchBox, channel: "", parent: embedHost, muted: cur.muted ?? startMuted,
          video: { id: cur.piece.recordingId, time: cur.offset },
        });
      }
    } catch { a = null; }
    if (!a) return null;
    adapterRef.current = a;
    a.on((e) => {
      if (e.kind !== "ended") return;
      const l = loadedRef.current;
      const pos = a?.currentTime?.();
      if (l) carryOnRef.current(streamTime(l, pos ?? l.piece.length ?? 0));
    });
    return a;
  }, [peertubeOrigin, scripts, streamTime, twitchBox, embedHost, startMuted]);

  // The frame's key: a new piece or a reload. Not the script's arrival: YouTube's API attaches to
  // the frame already playing (a new `create`), it never reloads it.
  const key = loaded ? `${loaded.piece.platform}:${loaded.piece.recordingId}:${loaded.n}` : "none";
  const { blocked, failure, dismissFailure, play } = usePlayerAdapter({ source, create: loaded ? create : null, key, liveEdge: false });
  useEffect(() => () => { adapterRef.current = null; }, [key, create]);

  // Where the recording is, a few times a second: the band's bar, the chapter marked, and the joins.
  useEffect(() => {
    const id = window.setInterval(() => {
      const l = loadedRef.current;
      const pos = adapterRef.current?.currentTime?.();
      if (!l || pos === null || pos === undefined) return;
      const now = streamTime(l, pos);
      setT(now);
      tRef.current = now;
      noteReplayRead(now);
      heardRef.current = true;
      if (Date.now() - keptAtRef.current >= KEEP_MS) {
        keptAtRef.current = Date.now();
        rememberPosition(stream.streamId, now);
      }
      const span = tl.spans.find((s) => s.piece === l.piece && now >= s.from - 1 && now < s.to + SLACK_S);
      if (span && now >= span.to && span.to < tl.length) goTo(span.to);
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [tl, goTo, streamTime, stream.streamId]);

  // The frame alone fills the video box, as the live player's does: the position across the whole
  // stream is the band's (ReplayBand), and a folded band leaves the platform's own bar.
  return (
    <div className="absolute inset-0">
      {loaded && loaded.piece.platform === "twitch" ? (
        // Twitch's API builds its own frame inside this box (adapters/twitch.ts).
        <div key={key} id={twitchBox} className="absolute inset-0" />
      ) : loaded && (
        <div key={key} className="absolute inset-0">
          <iframe
            ref={frameRef}
            src={frameSrc(loaded, peertubeOrigin, startMuted)}
            title={stream.title}
            className="absolute inset-0 h-full w-full border-0"
            allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
          />
        </div>
      )}
      {/* Over the frame and taking no pointer (as over a live embed); its CC control is the top bar's. */}
      {captions && stream.transcriptLangs.length > 0 && <PastCaptionsOverlay streamId={stream.streamId} langs={stream.transcriptLangs} />}
      <PlayerFailurePanel blocked={blocked} failure={failure} onPlay={play} onDismiss={dismissFailure} />
    </div>
  );
}
