// One Twitch EventSub WebSocket session as the BROADCASTER, kept up for the life of the process: the
// welcome, the subscriptions, the keepalive watchdog, Twitch's own reconnect handoff, and a growing
// wait between tries. Each user of it is its own socket (Twitch allows three per account and app):
// the automod queue (automodEventSub.ts) and the subscription hints (subscriptions/platformSubs.ts).
//
// Dormant while `token` answers null (the streamer's link lacks the scope): one log line, and it is
// asked again only by the next `ensure()`.
//
// Relative imports only: node --test loads this with no "@/" alias.
import { EVENTSUB_WS_URL, isEventSubReconnectUrl } from "./twitchEventSubUrl.ts";

export type EventSubFrame<E> = {
  metadata?: { message_type?: string };
  payload?: {
    session?: { id?: string; keepalive_timeout_seconds?: number; reconnect_url?: string };
    subscription?: { type?: string };
    event?: E;
  };
};

export type EventSubDeps<E> = {
  /** The log prefix: `[automod]`. */
  name: string;
  /** The broadcaster's token with the scope these subscriptions need, or null (dormant). */
  token: () => Promise<{ token: string; actorPlatformId: string } | null>;
  clientId: () => string;
  subscriptions: readonly { type: string; version: string; condition: (broadcasterId: string) => Record<string, string> }[];
  onEvent: (type: string | undefined, event: E | undefined) => void;
  /** After a FRESH session's subscriptions (never after a handoff, which loses nothing). */
  onFresh?: () => void;
  words: { dormant: string; connected: string };
  /** @test-only stand-ins for the socket and Helix. */
  WebSocketImpl?: typeof WebSocket;
  fetchImpl?: typeof fetch;
  log?: Pick<Console, "log" | "warn" | "error">;
};

export function createTwitchEventSub<E>(d: EventSubDeps<E>) {
  const log = d.log ?? console;
  let ws: WebSocket | null = null;
  let wanted = false;
  let opening = false;
  let keepaliveTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let keepaliveMs = 30_000;
  let backoffMs = 1_000;
  let dormantLogged = false;
  let badReconnectLogged = false;

  /** Open the session when there is none and the token is there. Safe to call as often as wanted. */
  async function ensure(): Promise<void> {
    wanted = true;
    if (ws || opening || retryTimer) return;
    opening = true;
    try {
      const cap = await d.token().catch(() => null);
      if (!wanted || ws) return;
      if (!cap) {
        if (!dormantLogged) { log.log(`[${d.name}] ${d.words.dormant}`); dormantLogged = true; }
        return;
      }
      dormantLogged = false;
      connect(EVENTSUB_WS_URL, false);
    } finally {
      opening = false;
    }
  }

  /** Close the session and stay closed until the next `ensure()`. */
  function stop(): void {
    wanted = false;
    clearKeepalive();
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    const socket = ws;
    ws = null;
    try { socket?.close(); } catch { /* already closed */ }
  }

  function connect(url: string, isReconnect: boolean): void {
    let socket: WebSocket;
    try {
      socket = d.WebSocketImpl ? new d.WebSocketImpl(url) : new WebSocket(url);
    } catch (e) {
      log.error(`[${d.name}] WebSocket construction failed:`, e);
      scheduleReconnect();
      return;
    }
    ws = socket;

    socket.addEventListener("message", (ev) => {
      armKeepalive(socket);
      let frame: EventSubFrame<E>;
      try {
        frame = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      const type = frame.metadata?.message_type;

      if (type === "session_welcome") {
        const s = frame.payload?.session;
        if (s?.keepalive_timeout_seconds) keepaliveMs = (s.keepalive_timeout_seconds + 10) * 1000;
        armKeepalive(socket);
        // Subscriptions carry over across a session_reconnect handoff; only a
        // fresh session needs them created.
        if (isReconnect) backoffMs = 1_000;
        else if (s?.id) void subscribe(s.id, socket);
      } else if (type === "session_reconnect") {
        const next = frame.payload?.session?.reconnect_url;
        if (isEventSubReconnectUrl(next)) {
          // Twitch keeps delivering on the old socket until the new one gets its
          // welcome; it then closes the old one — our close handler ignores
          // sockets that are no longer current.
          connect(next, true);
        } else if (next) {
          // Not Twitch's EventSub host: never dial it. Start a fresh session on the
          // fixed address instead (it subscribes again) and drop the old socket.
          if (!badReconnectLogged) {
            log.warn(`[${d.name}] session_reconnect named an address off Twitch's EventSub host — starting a fresh session instead`);
            badReconnectLogged = true;
          }
          connect(EVENTSUB_WS_URL, false);
          try { socket.close(); } catch { /* already closing */ }
        }
      } else if (type === "notification") {
        d.onEvent(frame.payload?.subscription?.type, frame.payload?.event);
      } else if (type === "revocation") {
        log.warn(`[${d.name}] subscription revoked — connecting again if the permission is still there`);
        try { socket.close(); } catch { /* already closing */ }
      }
      // session_keepalive needs no handling beyond the watchdog reset above.
    });

    socket.addEventListener("close", () => {
      if (ws !== socket) return; // superseded by a session_reconnect handoff, or stopped
      ws = null;
      clearKeepalive();
      scheduleReconnect();
    });

    socket.addEventListener("error", () => {
      // close always follows error; reconnect is handled there.
    });
  }

  function armKeepalive(socket: WebSocket): void {
    if (ws !== socket) return;
    clearKeepalive();
    keepaliveTimer = setTimeout(() => {
      log.warn(`[${d.name}] keepalive timeout — recycling EventSub socket`);
      try { socket.close(); } catch { /* already closed */ }
    }, keepaliveMs);
  }

  function clearKeepalive(): void {
    if (keepaliveTimer) { clearTimeout(keepaliveTimer); keepaliveTimer = null; }
  }

  function scheduleReconnect(): void {
    if (!wanted || retryTimer) return;
    const delay = backoffMs;
    backoffMs = Math.min(backoffMs * 2, 60_000);
    retryTimer = setTimeout(() => { retryTimer = null; void ensure(); }, delay);
  }

  async function subscribe(sessionId: string, socket: WebSocket): Promise<void> {
    const cap = await d.token().catch(() => null);
    if (!cap) { try { socket.close(); } catch { /* noop */ } return; }

    let accepted = 0;
    for (const s of d.subscriptions) {
      try {
        const res = await (d.fetchImpl ?? fetch)("https://api.twitch.tv/helix/eventsub/subscriptions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${cap.token}`,
            "Client-Id": d.clientId(),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            type: s.type,
            version: s.version,
            condition: s.condition(cap.actorPlatformId),
            transport: { method: "websocket", session_id: sessionId },
          }),
          signal: AbortSignal.timeout(10_000),
        });
        // 409 = already subscribed on this session — fine.
        if (res.ok || res.status === 409) accepted++;
        else log.error(`[${d.name}] subscribe ${s.type} failed:`, res.status, (await res.text().catch(() => "")).slice(0, 300));
      } catch (e) {
        log.error(`[${d.name}] subscribe ${s.type} threw:`, e);
      }
    }
    // A session Twitch gave no subscription is closed by Twitch within seconds: the wait before the
    // next try keeps growing until one is accepted.
    if (!accepted) return;
    backoffMs = 1_000;
    log.log(`[${d.name}] ${d.words.connected}`);
    d.onFresh?.();
  }

  return { ensure, stop };
}
