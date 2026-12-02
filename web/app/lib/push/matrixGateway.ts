// The site's Matrix push gateway: POST /_matrix/push/v1/notify (Matrix Push Gateway API). A person's
// homeserver calls it once per notification for each pusher the site set (matrixPusher.ts), after
// evaluating that person's own push rules: their mutes, their mentions, their DMs. The gateway turns
// a direct message or a mention into one Web Push notification for that one device.
//
// The endpoint is unauthenticated by the spec, so every call is treated as hostile:
//   • a device is found ONLY by the pushkey the site minted (32 random bytes; the database holds its
//     hash). An unknown pushkey is answered `rejected`, which tells the homeserver to drop that
//     pusher — so a pusher the site no longer knows (a stopped device, a sign-out) is gone after one
//     more call.
//   • a call never chooses where a notification goes (the device is the stored one) and chooses its
//     words only as far as the homeserver's own fields: the sender's and the room's display names,
//     cleaned and clipped. Message content, when a homeserver sends it, is never read: no message
//     text is shown, in any room — an encrypted room's cannot be read and must not be, and one rule
//     for every room keeps it private and predictable.
//   • caps: a body size (the route) and at most 4 devices per call, so junk — a bad shape, or no
//     pushkey the site knows — is answered after one indexed lookup at most and spends no budget;
//     the only rate is per KNOWN device (a call matching nothing never counts against a real one,
//     and a per-address bucket would be meaningless behind the router and Cloudflare).
//   • the words a failure answers are fixed; nothing the call sent is echoed.
// A homeserver that gets no 2xx retries the same notification later (Synapse: backing off, for up
// to 24 h); the event is keyed per (device, event id), so a retry makes nothing new.
// Pure over injected dependencies; pushServer.ts wires the real ones.

import { createHash } from "node:crypto";
import type { MatrixTake, Payload, Query } from "./pushSender.ts";
import { ROOM_ID } from "./pushDevices.ts";
import { pushkeyHash } from "./matrixPusher.ts";

const EVENT_ID = /^\$[\x21-\x7e]{1,254}$/;
const USER_ID = /^@[\x21-\x7e]{1,254}$/;
const MAX_DEVICES = 4;
/** Notifications one device is sent per minute; past it a call is answered and dropped. */
const DEVICE_PER_MINUTE = 30;
/** The message kinds a direct message or a mention can be (the default push rules' types). */
const MESSAGE_TYPES = new Set(["m.room.message", "m.room.encrypted", "m.sticker", "m.poll.start", "org.matrix.msc3381.poll.start"]);

export type GatewayAnswer = { status: number; body: Record<string, unknown> };
export type GatewayDeps = {
  query: Query;
  sender: { takeMatrix: (m: MatrixTake) => Promise<boolean>; kick: () => void };
  /** on = the owner's switch (modules.push); ready = a usable push key right now. */
  settings: () => { on: boolean; ready: boolean; site: string; icon: string };
  /** Is this event an announcements post? Those already notify as "An announcement" / a go-live.
   *  (A separate account: anything it sends; the owner's own account: only the posts the site made.) */
  isAnnouncement: (e: { sender: string; roomId: string; eventId: string }) => boolean | Promise<boolean>;
  now?: () => number;
  log?: Pick<Console, "warn">;
};

/** A display name as the notification shows it: no control or direction characters, one line. */
function cleanName(v: unknown, max = 64): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
  if (!s) return null;
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/** What one notification is for this device, or null (nothing to show for it). */
export function classify(n: Record<string, unknown>, tweaks: Record<string, unknown>): { kind: "dm" | "mention"; body: string } | null {
  const sender = cleanName(n.sender_display_name) ?? "Someone";
  const roomName = cleanName(n.room_name);
  // A two-person room with no name of its own: the homeserver names it after the other person.
  const oneToOne = !roomName || roomName === sender;
  if (n.type === "m.room.member") {
    if (n.membership === "invite" && n.user_is_target === true && oneToOne) return { kind: "dm", body: `New message request from ${sender}` };
    return null;
  }
  if (typeof n.type !== "string" || !MESSAGE_TYPES.has(n.type)) return null;
  const highlight = tweaks.highlight === true;
  // The one-to-one rules ring (a sound); a room message does not. A mention highlights.
  if (oneToOne && (highlight || typeof tweaks.sound === "string")) return { kind: "dm", body: `New message from ${sender}` };
  if (highlight) return { kind: "mention", body: roomName ? `${sender} mentioned you in ${roomName}` : `${sender} mentioned you` };
  return null;
}

export function createMatrixGateway(deps: GatewayDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? console;
  const perDevice = new Map<string, { minute: number; n: number }>();

  function overDevice(id: string): boolean {
    const m = Math.floor(now() / 60_000);
    const c = perDevice.get(id);
    if (!c || c.minute !== m) {
      if (perDevice.size > 10_000) perDevice.clear();
      perDevice.set(id, { minute: m, n: 1 });
      return false;
    }
    return ++c.n > DEVICE_PER_MINUTE;
  }

  /** One call. `text` is the body as read under the route's cap (null = over it or unreadable). */
  async function handle(text: string | null): Promise<GatewayAnswer> {
    let parsed: unknown = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    const n = (parsed as { notification?: unknown } | null)?.notification;
    if (!n || typeof n !== "object" || Array.isArray(n)) return { status: 400, body: { errcode: "M_BAD_JSON", error: "not a notification" } };
    const note = n as Record<string, unknown>;
    const devices = Array.isArray(note.devices) ? (note.devices as unknown[]) : null;
    if (!devices || devices.length === 0 || devices.length > MAX_DEVICES) return { status: 400, body: { errcode: "M_BAD_JSON", error: "not a notification" } };
    const asked = devices
      .map((d) => (d && typeof d === "object" ? (d as Record<string, unknown>) : {}))
      .filter((d) => typeof d.pushkey === "string" && d.pushkey.length > 0 && d.pushkey.length <= 512);

    let rows: Record<string, unknown>[];
    try {
      // A browser's pusher, or one of a person's own addresses (only while it is on: a stopped or
      // unconfirmed one is rejected, and its pusher set again when it is on again).
      rows = asked.length === 0 ? [] : (await deps.query(
        `SELECT 's' AS t, id, matrix_id, kinds, matrix_pushkey_hash FROM site.push_subscriptions WHERE matrix_pushkey_hash = ANY($1::text[])
         UNION ALL
         SELECT 'a', id, matrix_id, CASE WHEN state = 'on' THEN kinds ELSE '{}'::text[] END, matrix_pushkey_hash FROM site.push_addresses WHERE matrix_pushkey_hash = ANY($1::text[])`,
        [asked.map((d) => pushkeyHash(d.pushkey as string))])).rows;
    } catch (e) {
      log.warn(`[push] the gateway could not read its devices: ${e instanceof Error ? e.message : "error"}`);
      return { status: 503, body: { errcode: "M_UNKNOWN", error: "unavailable" } };
    }
    const byHash = new Map(rows.map((r) => [String(r.matrix_pushkey_hash), r]));
    const rejected: string[] = [];
    const set = deps.settings();
    const eventId = typeof note.event_id === "string" && EVENT_ID.test(note.event_id) ? note.event_id : null;
    const roomId = typeof note.room_id === "string" && ROOM_ID.test(note.room_id) ? note.room_id : null;
    const senderId = typeof note.sender === "string" && USER_ID.test(note.sender) ? note.sender : null;
    let made = false;
    // `rejected` makes the homeserver DELETE that pusher, so it is said only of a pushkey the site
    // does not know or a device that no longer takes a DM or a mention — never because of the
    // site's own state, which would end everyone's closed-site notifications at once.
    const takers = asked.filter((d) => {
      const row = byHash.get(pushkeyHash(d.pushkey as string));
      const kinds = Array.isArray(row?.kinds) ? (row!.kinds as string[]) : [];
      if (row && (kinds.includes("dm") || kinds.includes("mention"))) return true;
      rejected.push(d.pushkey as string);
      return false;
    });
    if (takers.length) {
      // Switched off by the owner: answered and dropped; the pushers stay and resume when it is on.
      if (!set.on) return { status: 200, body: { rejected } };
      // No usable push key right now (being made, unreadable, a settings read that failed): the
      // homeserver retries with a backoff and keeps the pusher (Synapse: 1 s doubling to 1 h; after
      // 24 h it skips that one notification, never the pusher).
      if (!set.ready) {
        log.warn("[push] the gateway has no usable push key: the homeserver will retry");
        return { status: 503, body: { errcode: "M_UNKNOWN", error: "unavailable" } };
      }
    }
    for (const d of takers) {
      const row = byHash.get(pushkeyHash(d.pushkey as string))!;
      const kinds = row.kinds as string[];
      // A badge-only call (no event), an unreadable event, the announcements account: nothing to show.
      if (!eventId || !roomId) continue;
      if (senderId && await Promise.resolve(deps.isAnnouncement({ sender: senderId, roomId, eventId })).catch(() => false)) continue;
      // Only the homeserver's own words about this ONE device's notification.
      const tweaks = d.tweaks && typeof d.tweaks === "object" && !Array.isArray(d.tweaks) ? (d.tweaks as Record<string, unknown>) : {};
      const c = classify(note, tweaks);
      if (!c || !kinds.includes(c.kind)) continue;
      const id = String(row.id);
      const address = row.t === "a";
      if (overDevice(`${address ? "a" : "s"}${id}`)) continue;
      const payload: Payload = {
        title: set.site.slice(0, 80), body: c.body, url: `/community?room=${encodeURIComponent(roomId)}`,
        tag: `room-${createHash("sha256").update(roomId).digest("base64url").slice(0, 16)}`, icon: set.icon, room: roomId,
      };
      try {
        if (await deps.sender.takeMatrix({ ...(address ? { addressId: id } : { subscriptionId: id }), kind: c.kind, eventId, roomId, payload })) made = true;
      } catch (e) {
        log.warn(`[push] the gateway could not queue a notification: ${e instanceof Error ? e.message : "error"}`);
        if (made) deps.sender.kick();
        return { status: 503, body: { errcode: "M_UNKNOWN", error: "unavailable" } };
      }
    }
    if (made) deps.sender.kick();
    return { status: 200, body: { rejected } };
  }

  return { handle };
}
