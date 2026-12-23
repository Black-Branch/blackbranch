// Twitch automod-held queue — a process-lifetime EventSub session (twitchEventSub.ts),
// started from instrumentation.ts (the web app is the only holder of
// TOKEN_ENC_KEY, so this can't live in stream-api/stream-ingest).
//
// Subscribes to automod.message.hold + automod.message.update (both v2) as the
// BROADCASTER (Helix requires the websocket transport's token user == the
// subscription's moderator_user_id, and resolves happen as him too). Held
// messages land in site.automod_held; the mod panel polls GET /api/mod/automod
// (mod-only data must NOT ride the public stream-api WS bus).
//
// Dormant until the broadcaster's stored Twitch link carries
// `moderator:manage:automod` — rechecked hourly, so his relink activates the
// queue without a redeploy. Held messages expire on Twitch's side after ~5 min;
// messages held while this socket is down (e.g. during a web deploy) are missed
// here but stay visible in Twitch's own mod view.

import pool from "@/lib/db";
import { getBroadcasterToken } from "@/app/lib/platformMod/shared";
import { twitchClientId } from "@/app/lib/twitch";
import { createTwitchEventSub } from "@/app/lib/twitchEventSub";

const SCOPE_AUTOMOD = "moderator:manage:automod";

let started = false;

type AutomodEvent = {
  message_id?: string;
  user_id?: string;
  user_login?: string;
  user_name?: string;
  message?: { text?: string };
  reason?: string;                                   // v2: "automod" | "blocked_term"
  automod?: { category?: string; level?: number };
  status?: string;                                   // update event: approved | denied | expired
};

export function startAutomodEventSub(): void {
  if (started) return;
  started = true;
  if (typeof WebSocket === "undefined") {
    console.error("[automod] global WebSocket unavailable on this Node — automod queue disabled");
    return;
  }
  const asBroadcaster = (id: string) => ({ broadcaster_user_id: id, moderator_user_id: id });
  const session = createTwitchEventSub<AutomodEvent>({
    name: "automod",
    token: () => getBroadcasterToken("twitch", SCOPE_AUTOMOD),
    clientId: twitchClientId,
    subscriptions: [
      { type: "automod.message.hold", version: "2", condition: asBroadcaster },
      { type: "automod.message.update", version: "2", condition: asBroadcaster },
    ],
    onEvent: (type, ev) => void handleNotification(type, ev),
    words: {
      dormant: "dormant: Twitch link lacks moderator:manage:automod",
      connected: "EventSub connected — automod queue live",
    },
  });
  void session.ensure();
  // Hourly: dormant → active once the relink lands; also a safety net if a
  // failed reconnect chain ever gave up.
  setInterval(() => void session.ensure(), 60 * 60 * 1000);
}

async function handleNotification(subType: string | undefined, ev: AutomodEvent | undefined): Promise<void> {
  if (!ev?.message_id) return;

  if (subType === "automod.message.hold") {
    await pool.query(
      `INSERT INTO site.automod_held (twitch_msg_id, user_id, user_login, user_name, text, category, level)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (twitch_msg_id) DO NOTHING`,
      [
        ev.message_id,
        ev.user_id ?? "",
        ev.user_login ?? null,
        ev.user_name ?? null,
        ev.message?.text ?? "",
        ev.automod?.category ?? ev.reason ?? null,
        ev.automod?.level ?? null,
      ]
    ).catch((e) => console.error("[automod] hold insert failed:", e));

    // The held message can be the TWITCH COPY of a cross-posted native send —
    // published on the site (and other platforms) before Twitch held its copy.
    // Without a link back to the origin, a mod's Deny resolves a copy Twitch
    // never showed while the message stays up where the community reads it
    // (ticket #4). Helix returns NO message id for a dropped send, so the link
    // can't be captured at send time; match here instead: the held Twitch user's
    // linked site account, most recent identical still-visible message. The site
    // row always exists first (native insert precedes the fan-out), so there is
    // no arrival race. A fallback reply cross-post ("@name …") won't text-match
    // its origin — that row stays unlinked and Deny behaves as before.
    if (ev.user_id && ev.message?.text) {
      await pool.query(
        `UPDATE site.automod_held h
            SET site_msg_id = m.id, matrix_id = m.matrix_id
           FROM (SELECT cm.id, cm.matrix_id
                   FROM site.chat_messages cm
                   JOIN site.accounts a
                     ON a.matrix_id = cm.matrix_id
                    AND a.provider = 'twitch' AND a.type = 'oauth'
                    AND a.provider_account_id = $2
                  WHERE cm.message = $3
                    AND cm.created_at > now() - interval '2 minutes'
                    AND NOT cm.is_deleted
                  ORDER BY cm.id DESC LIMIT 1) m
          WHERE h.twitch_msg_id = $1 AND h.site_msg_id IS NULL`,
        [ev.message_id, ev.user_id, ev.message.text]
      ).catch((e) => console.error("[automod] origin link failed:", e));
    }
  } else if (subType === "automod.message.update") {
    // Resolved — by our own resolve route (it triggers this event too; its row
    // update overwrites with the real resolver), in Twitch's own mod view, or
    // by expiry. Only pending rows move; resolved_by stays NULL for external.
    const status =
      ev.status === "approved" ? "allowed"
      : ev.status === "denied" ? "denied"
      : ev.status === "expired" ? "expired"
      : "external";
    await pool.query(
      `UPDATE site.automod_held SET status = $2, resolved_at = now()
       WHERE twitch_msg_id = $1 AND status = 'pending'`,
      [ev.message_id, status]
    ).catch((e) => console.error("[automod] update failed:", e));
  }
}
