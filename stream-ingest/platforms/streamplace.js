// stream.place connector — connects to stream.place's own per-channel chat
// WebSocket (wss://stream.place/api/websocket/{streamerDid}), discovered by
// inspecting the official chat popout. Browser-free, no auth; frames are
// fully-hydrated JSON discriminated by $type. The chat frame
// (place.stream.chat.defs#messageView) carries author DID + handle + badges +
// text inline, so no DID->handle resolution is needed.
//
// Why not the public ATProto Jetstream: stream.place chat federates to the main
// relay too unreliably for live use (the streamer's own messages did not
// show up there in real time). This per-channel socket is the feed the
// stream.place player/popout itself uses, so it's complete and immediate.

import WebSocket from 'ws';
import { processMessage } from '../lib/pipeline.js';
import { instanceConfig } from '../lib/instanceConfig.js';
import { payloadShape } from '../lib/logShape.js';
import { noteHint } from '../lib/liveHints.js';
import { createReaderGap } from '../lib/readerGap.js';

const CHAT_MSG = 'place.stream.chat.defs#messageView';

// chatProfile.color is {red,green,blue} (0-255) → "#rrggbb".
function rgbToHex(c) {
  if (!c || !Number.isFinite(c.red)) return undefined;
  const h = (n) => Math.max(0, Math.min(255, n | 0)).toString(16).padStart(2, '0');
  return `#${h(c.red)}${h(c.green)}${h(c.blue)}`;
}

function flagsFromBadges(badges) {
  const types = (badges || []).map((b) => (b?.badgeType || '').toLowerCase());
  const has = (s) => types.some((t) => t.includes(s));
  return {
    isMod: has('streamer') || has('moderator'), // streamer = the broadcaster
    isVip: has('vip'),
    isMember: has('subscriber') || has('member'),
    tier: '',
  };
}

// Liveness. The socket sends the channel's `place.stream.livestream#livestreamView` on
// connect and about every 30 s while the channel streams; its record carries `lastSeenAt` (renewed
// while video arrives), `idleTimeoutSeconds` (stream.place's own "gone" window, 300 observed) and,
// once the stream is over, `endedAt`. A channel that has never streamed sends no such frame at all,
// only viewerCount frames (count 0). Observed against stream.place 2026-10-21: one live channel,
// one ended, one that never streamed.
const DEFAULT_IDLE_S = 300;
// The socket has to have been up this long with no livestream frame before "no frame" means "no
// stream" — the frame arrives within a second of connecting.
const NO_RECORD_AFTER_MS = 20_000;
// A socket that has sent nothing for this long is not evidence of anything.
const QUIET_MS = 90_000;

/**
 * Pure: the poller's observation from what the socket has shown — live / offline / unknown, with
 * the evidence code. Only the ended stamp is CERTAIN ("not supposed to start up again"); an idle
 * record still needs the poller's second reading. `uri` is the livestream record's own uri, the
 * broadcast's key.
 * @param {{ connected: boolean, connectedAt: number, lastFrameAt: number, record: object|null, uri?: string, now: number }} s
 * @returns {{ raw: 'live'|'offline'|'unknown', certain: boolean, key: string, evidence: string }}
 */
export function streamplaceObservation({ connected, connectedAt, lastFrameAt, record, uri = '', now }) {
  const o = (raw, evidence) => ({ raw, certain: evidence === 'ended-stamp', key: record ? uri || '' : '', evidence });
  if (!connected || now - lastFrameAt > QUIET_MS) return o('unknown', 'socket-quiet');
  if (!record) return o(now - connectedAt >= NO_RECORD_AFTER_MS ? 'offline' : 'unknown', 'no-record');
  if (record.endedAt) return o('offline', 'ended-stamp');
  const seen = Date.parse(record.lastSeenAt || '');
  if (!Number.isFinite(seen)) return o('unknown', 'no-record');
  const idleS = Number(record.idleTimeoutSeconds) > 0 ? Number(record.idleTimeoutSeconds) : DEFAULT_IDLE_S;
  return now - seen <= idleS * 1000 ? o('live', 'record-live') : o('offline', 'record-idle');
}

/**
 * @param {object} [opts]
 * @param {string} [opts.socketUrl] the channel socket (default: stream.place's own for the DID)
 */
export async function startStreamplace(opts = {}) {
  const did = instanceConfig.get('platform.streamplace.did');
  if (!did) { console.warn('[streamplace] platform.streamplace.did is not set (STREAMPLACE_STREAMER_DID) — not connecting'); return { stop() {}, getViewers: () => null, getObservation: () => null }; }
  const url = opts.socketUrl || `wss://stream.place/api/websocket/${did}`;
  let ws = null;
  let stopped = false;
  let backoff = 1000;
  let connectedAt = 0;
  const seen = new Set(); // message uris — intra-session dedup across reconnects
  // Each stretch without the socket is a recorded fact (lib/readerGap.js).
  const gap = createReaderGap('streamplace');

  // Latest viewer count off the socket's livestream frames, read by the viewer
  // poller via the handle's getViewers(). Staleness-capped so a dead/quiet WS
  // reads as "unknown" (null), never a frozen number.
  let lastViewers = null; // { count, at }
  let loggedViewerFrame = false;
  // The latest livestream record this socket has shown, and when any frame last arrived.
  let liveRecord = null;
  let liveUri = '';
  let lastFrameAt = 0;
  let connected = false;
  let loggedLiveness = null;
  // Push hints (lib/liveHints.js), from the livestream frames as read: the first frame whose record
  // is stamped ended → stop; a live reading after a non-live one → live. Kept across reconnects, so
  // the record a reconnect replays is not a new end.
  let hintEnded = false;
  let hintLive = false;
  const VIEWER_STALE_MS = 5 * 60 * 1000;

  // Half-open-socket watchdog: reconnect-on-close alone cannot notice a socket
  // that goes silent WITHOUT firing 'close' (TCP still up, no frames, hung
  // forever). kick.js has the same guard. Difference here: a
  // live-but-quiet chat produces no application frames, so we drive it off a
  // WebSocket-level ping — stream.place's server auto-answers with a pong, and
  // `lastActiveAt` advances on ANY frame OR a pong. Only a truly dead socket
  // (no frames AND no pong reply) trips the STALE_MS terminate → 'close' →
  // reconnect. So a silent-but-alive stream is never torn down by mistake.
  const STALE_MS = Number(process.env.STREAMPLACE_STALE_MS || 180_000);
  let lastActiveAt = Date.now();
  let watchdog = null;
  const stopWatchdog = () => { if (watchdog) { clearInterval(watchdog); watchdog = null; } };

  const connect = () => {
    if (stopped) return;
    // handshakeTimeout: without it a handshake that never completes emits no
    // event at all — the watchdog is only armed inside 'open', so the connector
    // would hang forever with no log. See the same guard in kick.js.
    ws = new WebSocket(url, { headers: { Origin: 'https://stream.place' }, handshakeTimeout: 15_000 });

    ws.on('open', () => {
      connectedAt = Date.now();
      connected = true;
      liveRecord = null; // a reconnect re-sends it; an old one must not outlive the socket
      liveUri = '';
      lastActiveAt = Date.now();
      console.log(`[streamplace] connected (${did})`);
      gap.up();
      backoff = 1000;
      stopWatchdog();
      watchdog = setInterval(() => {
        if (stopped) return;
        if (Date.now() - lastActiveAt > STALE_MS) {
          console.warn(`[streamplace] no frames/pong for ${Math.round((Date.now() - lastActiveAt) / 1000)}s — socket is half-open, forcing reconnect`);
          try { ws.terminate(); } catch { /* already gone */ } // terminate() runs the 'close' handler → reconnect
          return;
        }
        try { ws.ping(); } catch { /* socket already dead; watchdog will terminate next tick */ }
      }, Math.min(STALE_MS / 3, 30_000)).unref?.();
    });

    ws.on('pong', () => { lastActiveAt = Date.now(); });

    ws.on('message', (buf) => {
      lastActiveAt = Date.now();
      lastFrameAt = lastActiveAt;
      let e;
      try {
        e = JSON.parse(buf.toString());
      } catch {
        return;
      }
      // place.stream.livestream#viewerCount frames carry the concurrent-viewer
      // count — capture it for the snapshot poller. Exact field name unconfirmed
      // until seen live: probe, and log one frame's SHAPE (id + keys, never values —
      // lib/logShape.js) for mapping if none matches.
      // (#livestreamView is the stream-status record — read for liveness below.)
      if (typeof e.$type === 'string' && e.$type.endsWith('#viewerCount')) {
        const raw = e.viewerCount ?? e.count ?? e.viewers ?? e.record?.viewerCount ?? e.record?.count;
        const n = Number(raw);
        if (Number.isFinite(n) && n >= 0) {
          lastViewers = { count: n, at: Date.now() };
        } else if (!loggedViewerFrame) {
          loggedViewerFrame = true;
          console.log(`[streamplace] viewerCount frame (map viewer field): ${payloadShape(e)} record=${payloadShape(e.record)}`);
        }
        return;
      }
      if (typeof e.$type === 'string' && e.$type.endsWith('#livestreamView')) {
        // Only this channel's own record counts (the socket is per channel; checked anyway).
        if (!e.author?.did || e.author.did === did) {
          liveRecord = e.record && typeof e.record === 'object' ? e.record : null;
          liveUri = typeof e.uri === 'string' ? e.uri : '';
        }
        // One line per change, so the journal shows what the live vote saw (the poller votes on it).
        const seen = streamplaceObservation({ connected, connectedAt, lastFrameAt, record: liveRecord, now: Date.now() }).raw;
        if (seen !== loggedLiveness) {
          loggedLiveness = seen;
          console.log(`[streamplace] livestream record says ${seen}${liveRecord?.endedAt ? ' (ended)' : ''}`);
        }
        const ended = Boolean(liveRecord?.endedAt);
        const live = seen === 'live';
        if (ended && !hintEnded) noteHint('streamplace', 'stop');
        if (live && !hintLive) noteHint('streamplace', 'live');
        hintEnded = ended;
        hintLive = live;
        return;
      }
      if (e.$type !== CHAT_MSG) return; // ignore livestreamView / segment / other non-chat frames

      const uri = e.uri;
      if (uri) {
        if (seen.has(uri)) return;
        seen.add(uri);
        if (seen.size > 5000) seen.clear();
      }
      const rec = e.record || {};
      // The socket replays a recent backlog on connect — skip it and only ingest
      // genuinely live messages, like every other platform connector.
      const ts = Date.parse(rec.createdAt || '');
      if (Number.isFinite(ts) && ts < connectedAt - 10000) return;

      // Native ATProto threading: the messageView hydrates the parent as `replyTo`
      // (author + record) when the message is a reply. (record.reply carries the
      // raw root/parent strong-refs if deeper resolution is ever needed.)
      const replyToUsername = e.replyTo?.author?.handle || undefined;
      const replyToText = e.replyTo?.record?.text || undefined;

      processMessage({
        platform: 'streamplace',
        userId: e.author?.did || '',
        username: e.author?.handle || e.author?.did || 'streamplace',
        message: rec.text || '',
        ...flagsFromBadges(e.badges),
        replyToUsername,
        replyToText,
        platformMsgId: e.uri || undefined,
        usernameColor: rgbToHex(e.chatProfile?.color),
      });
    });

    ws.on('close', () => {
      connected = false;
      stopWatchdog(); // no socket to watch until the next 'open'
      if (stopped) return;
      gap.down('socket closed');
      console.warn(`[streamplace] disconnected; reconnecting in ${backoff}ms`);
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 30000);
    });

    ws.on('error', (err) => console.warn('[streamplace] ws error:', err.message));
  };

  connect();
  console.log(`[streamplace] watching chat for ${did}`);
  return {
    stop: () => {
      stopped = true;
      stopWatchdog();
      gap.stop();
      if (ws) ws.close();
    },
    // Latest viewer count, or null if none seen within the staleness window.
    getViewers: () =>
      lastViewers && Date.now() - lastViewers.at < VIEWER_STALE_MS ? lastViewers.count : null,
    // The live observation for lib/poller.js (see streamplaceObservation).
    getObservation: () => streamplaceObservation({ connected, connectedAt, lastFrameAt, record: liveRecord, uri: liveUri, now: Date.now() }),
  };
}
