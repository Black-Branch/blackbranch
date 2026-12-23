// PeerTube embed API adapter (`/videos/embed/<uuid>?api=1`), for past streams' recordings.
//
// THE PROTOCOL, NOT THE PACKAGE. PeerTube's own `@peertube/embed-api` is a wrapper over jschannel;
// its built file assigns a window global and its module form requires jschannel without declaring
// it. What it sends is small, so this file speaks it directly (jschannel 1.0, scope "peertube"):
//   • every message is a JSON string; a method is "peertube::<name>";
//   • the handshake: each side sends `__ready` { type: "publish-request", publish: [] }; the side
//     that receives a request answers `__ready` { type: "publish-reply", publish: [] }. The embed
//     builds its channel only once its player is up and then sends its request once. Ours goes out
//     once, when the adapter is made: an embed not up yet drops it and its own request comes later
//     (answered), an embed already up answers it. The embed can be up first: the page arrives with
//     the frame in it, and a fast server's embed sends its request before the page's scripts run,
//     so nothing hears it, nor the frame's load event (measured on production 2026-12-14: its
//     request at 577 ms, never answered, no position ever read). Nothing else sends `__ready` (a
//     second one to a side already ready makes jschannel throw in the embed);
//   • a call is { id, method, params } and is answered { id, result } or { id, error };
//   • the embed's notifications: `ready` (true), `playbackStatusUpdate` { position, volume,
//     duration, playbackState } a few times a second, `playbackStatusChange` "playing" | "paused" |
//     "ended".
//
// NO MUTE in this API: muting is a volume of 0, and unmuting puts the level back.
//
// THE POSITION NOW, not at the last update. An update is up to one update's interval old when it is
// read (about 0.5 s; measured on production 2026-12-18: words shown 0.38 s late). While the embed
// says it plays, the position is the update's plus the rate times the time since it arrived, at most
// one interval on (a stall holds there, it never runs ahead). The updates carry no rate: it is the
// last two updates' own (position moved over time between), so a person's speed setting is followed.
// Paused, ended, no update yet, a first update after a seek: the update's position as it is.
import { CAPABILITIES, type AdapterVolume, type PlayerAdapter, type PlayerEvent } from "@/app/lib/playerAdapter";

const SCOPE = "peertube";

export type PeerTubeChannel = {
  /** Post one message to the embed's window. */
  post(data: string): void;
  /** Subscribe to the embed's messages (already filtered to its window and origin). */
  listen(handler: (data: unknown) => void): () => void;
};

/** The real channel over an embed <iframe> whose origin is `origin`. */
export function frameChannel(frame: HTMLIFrameElement, origin: string): PeerTubeChannel {
  return {
    post: (data) => frame.contentWindow?.postMessage(data, origin),
    listen(handler) {
      const on = (e: MessageEvent) => {
        if (e.source === frame.contentWindow && e.origin === origin) handler(e.data);
      };
      window.addEventListener("message", on);
      return () => window.removeEventListener("message", on);
    },
  };
}

/** The fastest speed taken as a rate (PeerTube's menu stops at 2): a faster move is a seek. */
const MAX_RATE = 2.1;
/** The longest an update's interval may carry the position on (s). */
const MAX_CARRY_S = 1;

export function createPeerTubeAdapter(deps: { channel: PeerTubeChannel; uuid: string; now?: () => number }): PlayerAdapter {
  const clock = deps.now ?? (() => performance.now());
  const listeners = new Set<(e: PlayerEvent) => void>();
  const emit = (e: PlayerEvent) => { for (const l of listeners) l(e); };

  let linked = false;
  let readySaid = false;
  let ended = false;
  let position: number | null = null;
  // The last update: when it arrived (clock ms) and whether it said playing; null after a seek.
  let last: { at: number; playing: boolean } | null = null;
  // The run-ahead from the last two updates: the rate and the interval between them (s); null = none.
  let carry: { rate: number; span: number } | null = null;
  const positionNow = (): number | null => {
    if (position === null || !last?.playing || !carry) return position;
    const since = Math.max(0, (clock() - last.at) / 1000);
    return position + carry.rate * Math.min(since, carry.span);
  };
  const noteUpdate = (pos: number, playing: boolean) => {
    const at = clock();
    carry = null;
    if (playing && last?.playing && position !== null) {
      const span = (at - last.at) / 1000;
      const rate = span > 0 ? (pos - position) / span : 0;
      if (rate > 0 && rate <= MAX_RATE) carry = { rate, span: Math.min(span, MAX_CARRY_S) };
    }
    position = pos;
    last = { at, playing };
  };
  let duration: number | null = null;
  let volume: number | null = null;
  let volumeBeforeMute = 1;
  let nextId = 1 + Math.floor(Math.random() * 1e6);
  const queue: string[] = [];
  const answers = new Map<number, (result: unknown) => void>();

  const send = (msg: object) => {
    const data = JSON.stringify(msg);
    if (linked) deps.channel.post(data);
    else queue.push(data);
  };
  const handshake = (type: "publish-request" | "publish-reply") =>
    deps.channel.post(JSON.stringify({ method: `${SCOPE}::__ready`, params: { type, publish: [] } }));
  const call = (method: string, params?: unknown, onResult?: (r: unknown) => void) => {
    const id = nextId++;
    if (onResult) answers.set(id, onResult);
    send(params === undefined ? { id, method: `${SCOPE}::${method}` } : { id, method: `${SCOPE}::${method}`, params });
  };
  const sayReady = () => {
    if (readySaid) return;
    readySaid = true;
    emit({ kind: "ready" });
  };
  const sawEnd = () => {
    if (ended) return;
    ended = true;
    emit({ kind: "ended" });
  };

  const link = () => {
    if (linked) return;
    linked = true;
    for (const data of queue.splice(0)) deps.channel.post(data);
  };

  const off = deps.channel.listen((raw) => {
    let m: { id?: unknown; method?: unknown; params?: unknown; result?: unknown };
    try { m = typeof raw === "string" ? JSON.parse(raw) : null; } catch { return; }
    if (!m || typeof m !== "object") return;
    if (typeof m.method === "string") {
      const [scope, name] = m.method.split("::");
      if (scope !== SCOPE) return;
      const p = m.params as Record<string, unknown> | string | boolean | undefined;
      if (name === "__ready") {
        if (typeof p === "object" && p?.type === "publish-request") handshake("publish-reply");
        link();
        call("isReady", undefined, (r) => { if (r === true) sayReady(); });
      } else if (name === "ready") {
        if (p === true) sayReady();
      } else if (name === "playbackStatusUpdate" && typeof p === "object" && p) {
        const pos = Number(p.position);
        const dur = Number(p.duration);
        const vol = Number(p.volume);
        if (Number.isFinite(pos)) noteUpdate(pos, p.playbackState === "playing");
        if (Number.isFinite(dur) && dur > 0) duration = dur;
        if (Number.isFinite(vol)) volume = vol;
        if (p.playbackState === "ended") sawEnd();
        else if (p.playbackState === "playing") ended = false;
      } else if (name === "playbackStatusChange") {
        if (p === "ended") sawEnd();
        else if (p === "playing") ended = false;
        // Stopped: hold where it is now, and run on again only from the next two playing updates.
        if (p !== "playing" && last) {
          position = positionNow();
          last = { at: clock(), playing: false };
          carry = null;
        }
      }
      return;
    }
    if (typeof m.id === "number" && answers.has(m.id)) {
      const done = answers.get(m.id)!;
      answers.delete(m.id);
      if ("result" in m) done(m.result);
    }
  });
  // Our side of the handshake, once (see THE PROTOCOL above).
  handshake("publish-request");

  return {
    source: "peertube",
    capabilities: CAPABILITIES.peertube,

    setVolume(v) {
      volume = v;
      if (v > 0) volumeBeforeMute = v;
      call("setVolume", v);
    },
    setMuted(muted) {
      if (muted) {
        if (volume !== null && volume > 0) volumeBeforeMute = volume;
        volume = 0;
        call("setVolume", 0);
      } else {
        volume = volumeBeforeMute;
        call("setVolume", volumeBeforeMute);
      }
    },
    readVolume(): AdapterVolume | null {
      return volume === null ? null : { volume, muted: volume === 0 };
    },

    drift: () => null,
    goLive() { /* a recording has no live edge */ },
    play() { call("play"); },

    seek(seconds) {
      ended = false;
      position = seconds;
      last = null;
      carry = null;
      call("seek", seconds);
    },
    currentTime: positionNow,
    nowPlaying() {
      const time = positionNow();
      return time === null ? null : { videoId: deps.uuid, time, duration };
    },

    on(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy() {
      listeners.clear();
      answers.clear();
      off();
    },
  };
}
