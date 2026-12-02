// The DM window's and the announcement's signals.
// Core cannot import a feature (check-structure rule 4), so the `/dm` command, the user card's Message
// button and the chat socket WRITE here and the feature (app/features/dm) LISTENS. Module-level
// stores, the dismissStack house pattern: no provider, node-testable.
// Pure: no React, no DOM.

/** A person a DM can go to — from /api/dm/resolve, or a user card. */
export type DmPerson = { matrixId: string; username: string; displayName: string | null };

export type DmRequest =
  /** Open (or make) the conversation with `to`; send `text` into it first when given. */
  | { kind: "open"; to: DmPerson; text?: string }
  /** The name matched several people: the window opens on a short picker. */
  | { kind: "pick"; query: string; people: DmPerson[]; text?: string };

/** A mod's announcement as the socket delivered it (wsFrames `announce`). */
export type Announcement = { id: string; text: string; by: string; at: number };

function channel<T>() {
  const fns = new Set<(v: T) => void>();
  return {
    /** → whether anyone was listening. */
    emit: (v: T): boolean => { for (const fn of fns) fn(v); return fns.size > 0; },
    on: (fn: (v: T) => void): (() => void) => { fns.add(fn); return () => { fns.delete(fn); }; },
  };
}

const requests = channel<DmRequest>();
const announcements = channel<Announcement>();

/** Ask the DM window to open. With no listener (a page without the chat column) nothing happens,
 *  which the caller learns from the return value. */
export function requestDm(r: DmRequest): boolean {
  if (!hasDmHost()) return false;
  requests.emit(r);
  return true;
}
export const onDmRequest = requests.on;

let hosts = 0;
/** The DM host's mount: while one is mounted, requestDm has somewhere to go. */
export function registerDmHost(): () => void {
  hosts++;
  return () => { hosts = Math.max(0, hosts - 1); };
}
function hasDmHost(): boolean {
  return hosts > 0;
}

// The conversation on screen. The Community timeline writes it; an arriving DM line for that room
// opens no window over the conversation the viewer is already reading. "On screen" is asked at
// the moment of the arrival through `shown` (mounted, its pane the active one, the tab visible),
// so nothing here has to follow pane switches or visibility.
let onScreen: { roomId: string; shown: () => boolean } | null = null;

/** Register `roomId` as the conversation on screen while `shown()` holds; null clears. The
 *  returned release clears only this registration, so an older timeline's unmount after a newer
 *  one mounted does nothing. */
export function setRoomOnScreen(roomId: string | null, shown: () => boolean = () => true): () => void {
  const mine = roomId === null ? null : { roomId, shown };
  onScreen = mine;
  return () => { if (onScreen === mine) onScreen = null; };
}

/** The room on screen right now, or null. */
export function roomOnScreen(): string | null {
  return onScreen && onScreen.shown() ? onScreen.roomId : null;
}

// The DM windows' conversations, each on screen while its own `shown()` holds — several may be
// open at once. Read only by the notifications (push/pushRoomBridge.ts): a message in a
// conversation the person is reading does not also arrive as a notification on this device.
const dmWindows = new Set<{ roomId: string; shown: () => boolean }>();

/** Register a DM window's room while it is mounted; the returned release removes this one only. */
export function setDmWindowOnScreen(roomId: string, shown: () => boolean): () => void {
  const mine = { roomId, shown };
  dmWindows.add(mine);
  return () => { dmWindows.delete(mine); };
}

/** Every room on screen right now: the Community timeline's and each shown DM window's. */
export function roomsOnScreen(): string[] {
  const out = new Set<string>();
  const main = roomOnScreen();
  if (main) out.add(main);
  for (const w of dmWindows) if (w.shown()) out.add(w.roomId);
  return [...out];
}

// "Open in Community": the DM window parks its room and signals. The chat column switches to the
// Matrix tab on the signal; the Community view takes the room on the signal AND when it mounts, so
// a view that mounts after the signal (the tab's first open) still opens it. Taken once.
const openRooms = channel<string>();
let parkedRoom: string | null = null;

/** Show `roomId` in the Community view (the Matrix tab). → whether a view on this page heard it
 *  (none: the room stays parked for the next one to mount). */
export function requestOpenRoom(roomId: string): boolean {
  parkedRoom = roomId;
  return openRooms.emit(roomId);
}
export const onOpenRoomRequest = openRooms.on;

/** The room waiting to be opened, cleared as it is returned. */
export function takeOpenRoom(): string | null {
  const id = parkedRoom;
  parkedRoom = null;
  return id;
}

export const publishAnnouncement = announcements.emit;
export const onAnnouncement = announcements.on;
