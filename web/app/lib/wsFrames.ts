import type { ChatMsg } from "./chatMsg";
import type { PublicSnapshot } from "./platformLiveness.generated.mjs";
import type { CaptionsFrame } from "./captions";

// ─────────────────────────────────────────────────────────────────────────────
// The WS frame registry: every frame the stream-api socket (site.apiWsOrigin)
// broadcasts, as one variant of `StreamFrame`. Features talk to each other over
// these typed frames, never by importing one another. The producers are plain JS
// in stream-api, so this is the contract they are held to (wsFrameContract.test.ts
// diffs the frame SET against their broadcast() calls) and where typed consumers
// narrow. Type-only: nothing here runs on the money or broadcast path.
//
// CONSUMER: `web` (the Next.js app), `overlay` (the OBS browser sources),
// `brain` (stream-ingest's bot), `none`; a `+`-joined set with no spaces, because
// overlayFrames.test.ts parses that column. PRODUCER names the module only — grep
// `type: '<frame>'` in stream-api/*.js for the line.
//
//  FRAME              PRODUCER (stream-api)              CONSUMER     NOTES
//  hello              ws-hub.js (first frame)            internal     the hub's verdict on the secret
//  history            ws-hub.js (on connect)             web          replay of the message buffer
//  message            chat.js, money.js, poll.js, alert.js web+overlay full ChatMsg row; money cards ride it
//  delete             chat-mod.js                        web
//  purge              chat-mod.js                        web          bulk delete, one frame
//  pin                chat-mod.js                        web          forwarded to PinnedBanner
//  vote               chat-mod.js                        web          score correction
//  chat_settings      chat-mod.js                        web          slow mode, the GIF settings
//  showSticker        money.js                           overlay
//  stickerMove        money.js                           web          re-sorted ChatMsg row
//  stickerTotal       chat-mod.js (/chat/sticker-total)  web          a sticker's size, in place
//  showSupportBubble  lifecycle.js                       overlay      support-bubble.html
//  resetSupportBar    supportbar.js                      overlay      support-bar.html
//  updateSupportBar   supportbar.js                      overlay      support-bar.html
//  showAlert          alert.js                           overlay      alert-overlay.html; presentation only
//  timerState         timer.js snapshot()                web+overlay  heartbeat: deltaSec 0
//  sponsorState       sponsors.js buildFrame()           web+overlay  the credit line
//  badges_changed     chat-mod.js                        web          nudge a badge refetch
//  announce           chat-mod.js (/chat/announce)       web          never buffered
//  spotlight          chat-mod.js (/chat/spotlight)      web          replays on connect
//  pollUpdate         poll.js                            web+overlay  live tally, in place
//  pollEnd            poll.js                            web+overlay  final poll state
//  bot_mode           site plugin (bot config)           brain
//  bot_active         site plugin (bot config)           brain        runtime pause/resume
//  bot_tools          site plugin (bot config)           brain        disabled-tool set
//  config_changed     instance-config.js afterWrite()    web+brain    key NAMES only
//  config_test        instance-config.js test()          brain        answers on /config/report
//  config_ai_probe    ai.js check() via ask()            brain        answers on /config/report
//  config_content_changed content.js after()             brain        stream-ingest re-reads /content
//  platformStates     platform-states.js                 web          per-platform live state; replays on connect
//  captions           captions.js                        web          live subtitles' word events; replays on connect
//  live_line          captions.js                        brain        a finished subtitle line; internal sockets only
// ─────────────────────────────────────────────────────────────────────────────

/** A message id on the wire is a platform string id or a numeric native id. */
type WireId = string | number;

/**
 * The full chat-row frame. Its payload IS a `ChatMsg` (built by stream-api and
 * consumed straight into the buffer), tagged with the `message` discriminant.
 * The /chat/event celebration cards (gift/donation/sub/cheer/sticker — the
 * money path) are `message` frames whose `system` field selects the card.
 */
export type MessageFrame = ChatMsg & { type: "message" };

/**
 * A sticker-boost reorder: the SAME row (same platform+id) re-sent so live
 * clients move it to the bottom and grow it in place. Carries a full ChatMsg.
 */
export type StickerMoveFrame = ChatMsg & { type: "stickerMove" };

/** Every frame stream-api broadcasts, as a discriminated union on `type`. */
export type StreamFrame =
  // ── chat / content (consumer: web) ─────────────────────────────────────────
  | { type: "hello"; internal: boolean }
  // `delta: true` = only the lines changed since the position the socket resumed from (a deleted
  // one as its emptied envelope) — merge it, never replace with it. `epoch` + `seq` = that position.
  | { type: "history"; messages: ChatMsg[]; delta?: boolean; epoch?: string; seq?: number }
  | MessageFrame
  | { type: "delete"; messageId: WireId; platform: string | null }
  | { type: "purge"; ids: { platform: string; id: WireId }[]; batchId: string | null }
  | { type: "pin"; pin: unknown }
  | { type: "vote"; platform: string; messageId: WireId; score: number }
  // Carries what changed: slow mode, the room's GIF mode (off | subscribers | everyone), or both.
  | { type: "chat_settings"; slowModeSeconds?: number; gifMode?: string; gifGapSeconds?: number; gifRating?: string }
  // ── sticker / support / alert (consumer: web + overlay) ─────────────────────
  | { type: "showSticker"; emoteUrl: string; emoteName: string; username: string; ts: number }
  | StickerMoveFrame
  /** A sticker's stored size changed with no boost to show (a refused boost released and refunded):
   *  the row's `boostCoins` becomes this, in place: no move, no grow-in, no entrance. */
  | { type: "stickerTotal"; platform: string; messageId: WireId; boostCoins: number }
  | { type: "showSupportBubble" }
  | { type: "resetSupportBar" }
  /**
   * The OBS alert-overlay payload (`alert.js buildShowAlert`). There is no
   * separate money-bearing `alert` frame: nothing branched on one across web,
   * the overlays and the brain. Every field is string-coerced by the builder.
   */
  | {
      type: "showAlert";
      platform: string;
      eventType: string;
      username: string;
      userImage: string;
      amount: string;
      message: string;
      recipient: string;
      label: string;
      tier: string;
      months: string;
      /** Stamped by the hub (stream-api ws-hub.js broadcastAlert): a random part of the server's start and
       *  a counter, nothing of the payment. An alert overlay skips an id it has shown. */
      alertId: string;
    }
  /** Support-bar running total (supportbar.js:47). `total`/`delta` are numbers. */
  | { type: "updateSupportBar"; username: string; total: number; delta: number }
  /**
   * Marathon timer state (timer.js `snapshot()`). Broadcast on every change AND
   * as a periodic heartbeat — `deltaSec` is 0 for the heartbeat and non-zero to
   * drive the overlay's +/- popup, so consumers must not treat 0 as "no change".
   */
  | {
      type: "timerState";
      running: boolean;
      remainingSec: number;
      capEnabled: boolean;
      capSec: number;
      usdPerHour: number;
      fillUsd: number;
      baseSec: number;
      deltaSec: number;
      /** The support bar's running $ total, so a viewer loading mid-stream can
       *  render the bar immediately — `updateSupportBar` only fires ON a
       *  contribution, so it alone would leave a fresh page blank until the
       *  next donation. Rides this frame's 15s heartbeat instead.
       *  wsFrameContract.test.ts asserts on frame TYPE NAMES, not fields — the
       *  guard for this one is stream-api's timer.test.js. */
      barTotal: number;
      /** Floor lock: at zero, donations stop buying time. Config, not state. */
      lockAtZero: boolean;
      /** Broadcaster master switch for the whole low-timer treatment. */
      lowPulseEnabled: boolean;
      lowThresholdSec: number;
      lowRampRate: number;
      lowGlowMax: number;
      /** DERIVED server-side: at the cap ceiling OR the zero floor. */
      locked: boolean;
      /**
       * Fund the Night. Additive: every field above is untouched, so a
       * consumer that has never heard of a night keeps rendering exactly what
       * it did. `active: false` is the legacy/marathon world (every other
       * `night.*` field is inert then — 0 or false).
       *
       * `remainingSec` above (and `night.gapSec`, its restatement) MAY BE
       * NEGATIVE while `night.active` is true — the deficit, no floor by
       * design (timer.js: "a negative gap means the night is unfunded ahead of
       * now"). The legacy marathon floor at 0 still holds whenever no night is
       * active. A consumer that renders `remainingSec` as a plain countdown
       * (formatTimer, timerLowState) must floor it itself — see
       * useStreamTimer.ts / timerLowState.ts, which already do.
       */
      night: {
        active: boolean;
        /** The whole night, in streamed seconds. */
        durationSec: number;
        /** How much of the night has been streamed (the "ember"). */
        elapsedSec: number;
        /** Restates `remainingSec` inside the block — same sign, same value. */
        gapSec: number;
        /** Free pre-funded territory at the top of the night. */
        seedSec: number;
        /** How far into the night is funded — `elapsedSec + gapSec`, clamped
         *  to the night's own [seedSec, durationSec] bounds while active.
         *  Approximately, not exactly: the producer rounds all three of these
         *  from three separate `Date.now()` reads, so the identity can be off
         *  by 1. Never re-derive one of the three from the other two. */
        frontierSec: number;
        /** `frontierSec >= durationSec` while active — the fuse overlay's
         *  "NIGHT FUNDED" signal. Always false with no night active. */
        funded: boolean;
        /** The MAGNITUDE of a negative gap (0 when in the black, which with
         *  no night active it always is). */
        deficitSec: number;
        /** When this night began (ms since epoch); null with no night. Read by
         *  stream-api's liveness watchdog to tell an outage from a night the
         *  stream has never been live during. Nothing on the site renders it. */
        startedAtMs: number | null;
      };
    }
  /**
   * Fund the Night: the sponsor credit pool (sponsors.js `buildFrame()`) — who
   * is currently keeping tonight's clock funded, sorted biggest weight first.
   * The credit-line overlay rotates through every name. `clockRemainSec <= 0`
   * means "not currently funding," not "never has."
   */
  | {
      type: "sponsorState";
      sponsors: {
        /** The name chat shows for this person: the linked site account's
         *  display_name when there is one (a Streamlabs "GadgetFan" is credited
         *  under their site name), else the name the money arrived under. */
        name: string;
        /** Other names this identity was credited under — the platform
         *  donation names when `name` is a site display name. The chat clock
         *  badge matches on these too, so a Twitch-side line from the same
         *  person still lights. Usually empty. Always sent; typed optional so a
         *  reader tolerates an older frame without it. */
        aliases?: string[];
        /** Share of the FULL pool (not just what's rendered) — a capped
         *  frame's percentages can legitimately sum to under 100. */
        weightPct: number;
        /** Seconds of tonight's clock this donor is currently keeping alive.
         *  0 = in the pool (they've given) but not funding the CURRENT
         *  moment — never negative (server-clamped). */
        clockRemainSec: number;
        /** Length of the CURRENT unbroken badge window (stacking extends it,
         *  a mint after expiry restarts it) — `clockRemainSec / clockTotalSec`
         *  is the sweep badge's fill. */
        clockTotalSec: number;
      }[];
    }
  // ── badges ──────────────────────────────────────────────────────────────────
  | { type: "badges_changed" }
  // ── direct messages + announcements ─────────────────────────────────────────
  /** A mod's announcement: plain text, not Matrix, not respondable. `by` is the mod's name. */
  | { type: "announce"; id: string; text: string; by: string; at: number }
  /**
   * The streamer's highlighted message (chatSpotlight.ts): the one row being
   * answered on stream, shown to everyone with the highlight-card look. In
   * memory on stream-api and replayed to every connecting client, so it is also
   * a connect-time frame (after `history`). `null` clears it.
   */
  | { type: "spotlight"; spotlight: { platform: string; messageId: WireId } | null }
  // ── polls (consumer: web) ────────────────────────────────────────────────────
  | { type: "pollUpdate"; poll: NonNullable<ChatMsg["poll"]> }
  | { type: "pollEnd"; poll: NonNullable<ChatMsg["poll"]>; endedBy: string | null }
  // ── Bot control (consumer: brain / stream-ingest) ────────────────────────────
  | { type: "bot_mode"; mode: string }
  | { type: "bot_active"; active: "auto" | "on" | "off" }
  | { type: "bot_tools"; disabled: string[] }
  // ── instance settings (consumer: web server + brain) ──────────────────────────
  /** Instance settings were written (stream-api instance-config.js). Carries key NAMES, never
   *  values: this frame reaches every browser and overlay on the socket. */
  | { type: "config_changed"; keys: string[] }
  /** Ask stream-ingest to run one credential's provider check; it reports the result, with
   *  this nonce, to stream-api's /config/report. Key name + nonce only. */
  | { type: "config_test"; key: string; nonce: string }
  /** Ask stream-ingest to run the AI page's Detect (a connection's models) or Test (a slot's
   *  route); it answers with a fixed code + ids, with this nonce, on /config/report. */
  | { type: "config_ai_probe"; op: "detect" | "test"; id: string; nonce: string }
  /** Instance content was written (stream-api content.js): content key NAMES only, sent to
   *  internal sockets; stream-ingest re-reads GET /content. */
  | { type: "config_content_changed"; keys: string[] }
  // ── per-platform liveness (consumer: web) ────────────────────────────────────
  /**
   * Each platform's public live state (stream-api platform-states.js, from stream-ingest's poller):
   * sent on connect and whenever the picture changes. Same shape as /stream/current's `liveness`
   * (PLATFORM_LIVENESS.publicSnapshot). A platform absent from `platforms` is not configured or not
   * yet reported — keep what is shown; a silent poller reads `unknown`.
   */
  | ({ type: "platformStates" } & PublicSnapshot)
  // ── live subtitles (consumer: web) ─────────────────────────────────────────────
  /** The transcriber's word events, times on the server's clock (ms), with the server's `now`
   *  (stream-api captions.js). A snapshot of the words showing is sent on connect. */
  | CaptionsFrame
  /** A finished subtitle line (stream-api captions.js keepLine), sent to internal sockets only
   *  (ws-hub.js sendInternal), never to a viewer; the bot reads it. `a`/`b` in ms on the server's
   *  clock; `label` is the source's speaker label, null for the streamer. */
  | { type: "live_line"; src: string; label: string | null; a: number; b: number; text: string };

/** The `type` discriminant of any frame — the set of legal frame names. */
export type StreamFrameType = StreamFrame["type"];

// Exhaustiveness lock. `Record<StreamFrameType, true>` requires EVERY frame type
// as a key exactly once: add a variant to `StreamFrame` without registering it
// here and TypeScript errors (missing key); leave a stale key behind and it
// errors too (excess key). So the wire vocabulary and this registry can't drift
// apart silently — the whole reason the frame bus is a real, checkable layer and
// not a scatter of magic strings across three codebases.
const REGISTERED: Record<StreamFrameType, true> = {
  hello: true,
  history: true,
  message: true,
  delete: true,
  purge: true,
  pin: true,
  vote: true,
  chat_settings: true,
  showSticker: true,
  stickerMove: true,
  stickerTotal: true,
  showSupportBubble: true,
  resetSupportBar: true,
  showAlert: true,
  updateSupportBar: true,
  timerState: true,
  sponsorState: true,
  badges_changed: true,
  announce: true,
  spotlight: true,
  pollUpdate: true,
  pollEnd: true,
  bot_mode: true,
  bot_active: true,
  bot_tools: true,
  config_changed: true,
  config_test: true,
  config_ai_probe: true,
  config_content_changed: true,
  platformStates: true,
  captions: true,
  live_line: true,
};

/** Runtime list of every legal frame name (derived from the exhaustiveness lock). */
// @test-only wsFrameContract.test.ts diffs the registry against stream-api broadcast() calls.
export const STREAM_FRAME_TYPES = Object.keys(REGISTERED) as StreamFrameType[];
