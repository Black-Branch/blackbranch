"use client";
// Settings › Behavior › Notifications: the way to this device's notifications (the account card's
// Notifications page, NotificationsSettings.tsx) from where the sound and unread settings are. One
// place holds the switches; this row only opens it.
import { dispatchClaimable } from "@/app/lib/claimableEvent";
import { Row } from "./SettingsControls";

const BTN = "h-5 px-2 rounded text-xs bg-surface-2 text-body hover:bg-surface-3 outline-none focus-visible:ring-1 focus-visible:ring-edge-bright disabled:opacity-50";

export default function NotificationsLinkPanel() {
  return (
    <Row label="On your devices">
      <button type="button" className={BTN} onClick={() => { dispatchClaimable("bb:open-notifications"); }}>
        Open
      </button>
    </Row>
  );
}
