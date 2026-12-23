// A site line's Twitch copy that Twitch's AutoMod held, being allowed by a mod (task 59).
//
// Twitch posts the allowed copy ~0.1 s after the Allow, from the sender's own Twitch account and
// under a NEW message id — one the send never got back (Helix answered `automod_held`, no id). So
// before the resolve route asks Twitch to allow it, stream-api is told what is coming
// (`/chat/echo-copies` with a `heldCopy`): its echo is then taken as the site line's copy — not
// shown a second time, and recorded in site.chat_message_platform_copies so a later site delete
// reaches it. Built from the held ROW, so it works however long the hold sat and across a restart
// of either process. A Deny never arms; an Allow Twitch did not accept takes the arm back.
//
// The same arm announces a copy the sender's own browser is about to send (twitchSend.ts): it too
// comes back under an id the server was never handed.

import { streamApiFetch } from "./streamApi.ts";

/** The held row's fields the arm needs (site.automod_held, a Twitch row linked to its site line). */
export type HeldCopyRow = { site_msg_id: number | null; user_id: string | null; text: string };

type Fetcher = (path: string, init?: RequestInit, timeoutMs?: number) => Promise<Response>;

/** The body for stream-api, or null when the row is not a site line's copy (a Twitch chatter's own
 *  line is not a copy of anything: it shows on the site as itself once Twitch posts it). */
function heldCopyBody(row: HeldCopyRow, cancel = false): string | null {
  const siteMsgId = Number(row.site_msg_id);
  if (row.site_msg_id == null || !Number.isSafeInteger(siteMsgId) || siteMsgId <= 0) return null;
  if (!row.user_id || !row.text) return null;
  return JSON.stringify({
    nativeMsgId: siteMsgId,
    heldCopy: { platform: "twitch", platformUserId: row.user_id, message: row.text },
    ...(cancel ? { cancel: true } : {}),
  });
}

/** Arm (or, with `cancel`, take back) stream-api for the allowed copy. Best-effort and short: the
 *  Allow itself never waits on it for more than 3 s and never fails because of it — without the
 *  arm the copy still goes out on Twitch; only the site's record of it is lost. */
export async function armHeldCopy(row: HeldCopyRow, cancel = false, fetcher: Fetcher = streamApiFetch): Promise<boolean> {
  const body = heldCopyBody(row, cancel);
  return body ? tell(body, cancel ? "cancel" : "arm", fetcher) : false;
}

/** The sender's browser reported this line's copy failed: another line's copy with the same words
 *  that lands now is not this line's (stream-api chat.js heldCopies). Best-effort, as the arm is. */
export async function heldCopyFailed(siteMsgId: number, fetcher: Fetcher = streamApiFetch): Promise<boolean> {
  return tell(JSON.stringify({ nativeMsgId: siteMsgId, heldCopyFailed: true }), "failure", fetcher);
}

async function tell(body: string, what: "arm" | "cancel" | "failure", fetcher: Fetcher): Promise<boolean> {
  try {
    const res = await fetcher("/chat/echo-copies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    }, 3_000);
    if (!res.ok) console.warn(`[heldCopyArm] held-copy ${what} refused:`, res.status);
    return res.ok;
  } catch {
    console.warn(`[heldCopyArm] held-copy ${what} unreachable`);
    return false;
  }
}
