// The device's record of the Admin Panel place a person left it on (features/instance/adminReopen.ts
// reads and writes it). It lives here, in core, so the one sign-out list (plugins/session.ts
// runSignOutHooks, called by every sign-out path) can forget it without reaching into a feature.
import { lsRemove } from "./safeLocalStorage.ts";

/** The localStorage key: `{ who: <a SHA-256 tag of the person's id, never the id>, at: <a place address> }`. */
export const ADMIN_LEFT_AT_KEY = "bb_admin_left_at";

/** Forget it: a sign-out ends whose place it was. Touches this one key and nothing else. */
export function forgetAdminPlace(): void {
  lsRemove(ADMIN_LEFT_AT_KEY);
}
