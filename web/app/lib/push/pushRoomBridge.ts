// The page's half of "a direct message" and "a mention" notifications (started once, from the
// service-worker registrar on every route):
//   • a tap on a room's notification while the site is open: the service worker focuses this window
//     and says which room; it opens in the Community view here (dm/bus.ts requestOpenRoom), or the
//     window goes to /community when this page has none.
//   • /community?room=<id> (a tap with the site closed): that room opens, and the address loses the id.
//   • while this device takes those kinds (the card marks it, MATRIX_MARK), the site is told which
//     room is on screen right now, so a message in it does not also arrive as a notification here;
//     and now and then it is asked to check this device's Matrix pusher is still in place.
// Browser only; every failure is silent (a notification too many is the worst case).

import { requestOpenRoom, roomsOnScreen } from "../dm/bus.ts";
import { pushApi } from "./pushClient.ts";

/** localStorage: "1" while this device takes a DM or a mention (NotificationsSettings writes it). */
export const MATRIX_MARK = "bb-push-matrix";
const ENSURED = "bb-push-ensured";
const ROOM = /^![\x21-\x7e]{1,254}$/;
const TICK_MS = 15_000;
const RESEND_MS = 60_000;
const ENSURE_MS = 3600_000;

const ls = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

// Through pushApi: an answer saying the session ended reaches the site's one handler for it.
function post(body: unknown, keepalive = false): void {
  void pushApi(body, { keepalive });
}

function openRoom(room: string, url: string | null): void {
  if (requestOpenRoom(room)) return;
  window.location.assign(url ?? `/community?room=${encodeURIComponent(room)}`);
}

let started = false;
export function startPushRoomBridge(): void {
  if (started || typeof window === "undefined") return;
  started = true;

  navigator.serviceWorker?.addEventListener("message", (e: MessageEvent) => {
    const d = e.data as { type?: unknown; room?: unknown; url?: unknown } | null;
    if (d?.type !== "bb:open-room" || typeof d.room !== "string" || !ROOM.test(d.room)) return;
    const url = typeof d.url === "string" && d.url.startsWith(window.location.origin) ? d.url : null;
    openRoom(d.room, url);
  });

  const here = new URL(window.location.href);
  const asked = here.searchParams.get("room");
  if (here.pathname === "/community" && asked && ROOM.test(asked)) {
    requestOpenRoom(asked);
    here.searchParams.delete("room");
    window.history.replaceState(window.history.state, "", here.pathname + here.search + here.hash);
  }

  let sent = "";
  let sentAt = 0;
  const report = () => {
    if (ls.get(MATRIX_MARK) !== "1") return;
    const rooms = document.visibilityState === "visible" ? roomsOnScreen().slice(0, 8).sort() : [];
    const key = rooms.join(" ");
    if (key === sent && (key === "" || Date.now() - sentAt < RESEND_MS)) return;
    sent = key;
    sentAt = Date.now();
    post({ action: "viewing", rooms }, key === "");
  };
  window.setInterval(report, TICK_MS);
  document.addEventListener("visibilitychange", report);
  window.addEventListener("pagehide", () => { if (sent !== "") { sent = ""; post({ action: "viewing", rooms: [] }, true); } });

  if (ls.get(MATRIX_MARK) === "1" && Date.now() - Number(ls.get(ENSURED) ?? 0) > ENSURE_MS) {
    ls.set(ENSURED, String(Date.now()));
    post({ action: "ensure" });
  }
}
