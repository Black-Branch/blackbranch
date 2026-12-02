// "Open the Stream tab": any surface (the Admin Panel's Announcements page) asks for it with
// openStreamTab(); the host that owns the Stream tab for this viewport — the dock on a computer,
// the chat panel's row on a phone — claims the event, arms the tab if it was closed and opens it.
// The same handshake as the forum-thread deep link (forumLinks.ts).
//
// `.ts` relative import: node --test loads this module (dockState.ts says why).
import { dispatchClaimable } from "./claimableEvent.ts";

export const OPEN_STREAM_TAB_EVENT = "bb:open-stream-tab";

/** Ask whichever host is mounted to open the Stream tab. True when one claimed it. */
export function openStreamTab(): boolean {
  return dispatchClaimable(OPEN_STREAM_TAB_EVENT);
}
