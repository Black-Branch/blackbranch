// A site line's Twitch copy, sent from the sender's OWN browser.
//
// Twitch hides chat from people who are not moderators when it comes from the site's one server
// address in the home channel (since 2026-11-25), so a viewer's copy cannot leave from the
// server. When the send route decides so (twitchSend.ts), it answers with the exact Helix request
// it would have made itself and a short-lived access token; this module makes that one call and
// judges the answer with the server's own rule (sendDelivery.ts twitchAnswer). Nothing here is
// trusted for the copy's id: the site records the copy from Twitch's own echo (stream-api's
// held-copy arm), never from what the browser says.
//
// The token is used for this one call and dropped: never stored, never logged.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { twitchAnswer, fetchRejection, withFollow, type TwitchAnswer, type FollowTarget } from "./sendDelivery.ts";

/** Helix Send Chat Message. The ONE address a copy is sent to, by the server or the browser. */
export const TWITCH_CHAT_URL = "https://api.twitch.tv/helix/chat/messages";

/** The request body Helix is sent for a copy. Built only by twitchSend.ts's twitchRequest. */
export type TwitchChatBody = {
  broadcaster_id: string;
  sender_id: string;
  message: string;
  reply_parent_message_id?: string;
};

/** What the send route hands the browser: the link's access token, the app's client id, the body,
 *  and where a followers-only refusal's Follow button goes (followTarget.ts), when the channel has one. */
export type TwitchHandOff = { clientId: string; token: string; body: TwitchChatBody; follow?: FollowTarget };

/** The headers of a Send Chat Message call, wherever it is made. */
export function twitchChatHeaders(token: string, clientId: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, "Client-Id": clientId, "Content-Type": "application/json" };
}

// How long a copy may take. stream-api knows a copy by its echo for 30 s from the moment it is armed
// (chat.js HELD_COPY_TTL), and a later copy would have no record: a delete on the site would miss it.
//   A new line is armed after its request starts, so everything (the request, the queue below and
//   the call) ends within 24 s of that start: 6 s are left for Twitch's echo.
//   A replayed line's instruction may already be 20 s old (twitchSend.ts KEEP_MS): 8 s from its answer.
const CALL_MS = 12_000;
const NEW_LINE_MS = 24_000;
const REPLAY_MS = 8_000;

/** When a line's copy must be over: `askedAt` is when its request to the site started. */
export function copyDeadline(askedAt: number, replayed: boolean): number {
  return replayed ? Date.now() + REPLAY_MS : askedAt + NEW_LINE_MS;
}

/** The instruction as the route answered it, or null when it is not that shape. */
function handOffOf(raw: unknown): TwitchHandOff | null {
  const h = raw as { clientId?: unknown; token?: unknown; body?: Record<string, unknown>; follow?: { url?: unknown; name?: unknown } } | null;
  const b = h?.body;
  if (!h || typeof h.clientId !== "string" || !h.clientId || typeof h.token !== "string" || !h.token || !b) return null;
  if (typeof b.broadcaster_id !== "string" || typeof b.sender_id !== "string" || typeof b.message !== "string") return null;
  if (b.reply_parent_message_id !== undefined && typeof b.reply_parent_message_id !== "string") return null;
  return {
    clientId: h.clientId, token: h.token,
    body: {
      broadcaster_id: b.broadcaster_id, sender_id: b.sender_id, message: b.message,
      ...(b.reply_parent_message_id ? { reply_parent_message_id: b.reply_parent_message_id } : {}),
    },
    // Checked again where it is shown (sendDelivery.ts failureOf keeps only an https link).
    ...(typeof h.follow?.url === "string"
      ? { follow: { url: h.follow.url, ...(typeof h.follow.name === "string" ? { name: h.follow.name } : {}) } }
      : {}),
  };
}

// The composed lines whose copy this tab already sent: a replayed answer for the same line
// carries the instruction again, and a line goes to Twitch at most once.
const sentLines = new Set<string>();
const MAX_LINES = 500;

// This tab's copies go one at a time, each when the one before it was answered or given up on: the
// message box does not wait for them, and Twitch must get them in the order they were sent. A FAILED
// copy's report is also waited for, up to REPORT_MS: stream-api takes a copy that lands for the first
// line still waiting with those words (chat.js heldCopies), so it must know this one will not come.
const REPORT_MS = 2_000;
let lastCopy: Promise<unknown> = Promise.resolve();

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** Tell the site what Twitch answered for the line `siteMsgId` (POST /api/chat/copy-outcome), so a copy
 *  sent from here is recorded like one the server sent. Settles when the site answered; never throws. */
export async function reportTwitchCopy(siteMsgId: number, r: TwitchAnswer, fetcher: Fetcher = (u, i) => fetch(u, i)): Promise<void> {
  const body = r.ok
    ? { id: siteMsgId, ok: true }
    : { id: siteMsgId, ok: false, error: r.error, ...("reason" in r && r.reason ? { reason: r.reason } : {}), ...("code" in r ? { code: r.code } : {}), ...("dropCode" in r && r.dropCode ? { dropCode: r.dropCode } : {}) };
  await fetcher("/api/chat/copy-outcome", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true,
  }).catch(() => {});
}

/**
 * Send one line's Twitch copy as the route instructed. Null when there is nothing to send: no
 * valid instruction, or this line's copy already went from this tab. Never throws: a timeout or a
 * network failure is the same `unavailable` the server reports. The copy's place in the queue is
 * taken before this returns its promise. `report` is called once with a sent copy's answer.
 */
export async function sendTwitchCopy(
  lineId: string, raw: unknown, doneBy: number,
  report: (r: TwitchAnswer) => Promise<void> = async () => {}, fetcher: Fetcher = (u, i) => fetch(u, i),
): Promise<TwitchAnswer | null> {
  const handOff = handOffOf(raw);
  if (!handOff || sentLines.has(lineId)) return null;
  sentLines.add(lineId);
  if (sentLines.size > MAX_LINES) { const oldest = sentLines.values().next().value; if (oldest !== undefined) sentLines.delete(oldest); }
  const copy = lastCopy.then(() => callTwitch(handOff, doneBy, fetcher));
  lastCopy = copy.then((r) => {
    const told = report(r);
    return r.ok ? undefined : Promise.race([told, new Promise((done) => setTimeout(done, REPORT_MS))]);
  });
  return copy;
}

async function callTwitch(handOff: TwitchHandOff, doneBy: number, fetcher: Fetcher): Promise<TwitchAnswer> {
  try {
    const left = Math.min(CALL_MS, doneBy - Date.now());
    if (left <= 0) throw new DOMException("timeout", "TimeoutError");
    const res = await fetcher(TWITCH_CHAT_URL, {
      method: "POST",
      headers: twitchChatHeaders(handOff.token, handOff.clientId),
      body: JSON.stringify(handOff.body),
      signal: AbortSignal.timeout(left),
    });
    return withFollow(twitchAnswer(res.status, await res.text().catch(() => "")), handOff.follow);
  } catch (err) {
    return { ok: false, ...fetchRejection(err) };
  }
}
