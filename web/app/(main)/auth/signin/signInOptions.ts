// What the sign-in page offers and says, from the install's settings. Pure: the page's server half
// reads the settings and passes them in.
import type { SignupDecision } from "@/app/lib/lockdown";

export type SignInOptions = {
  /** The "use a Matrix account from another server" box: hidden when federated sign-in is off. */
  federated: "off" | "on" | "allowlist";
  /** What the page can say about new accounts on this site's own homeserver. "paused" = the raid
   *  switch (site.lockdown_now) is on. */
  signup: "open" | "closed" | "paused" | "unknown";
};

/** Whether a new person can make an account here, as far as this install knows. A Create button must
 *  never lead into a refusal, so:
 *  - the raid switch first, through `gate` = checkSignupAllowed(null), the callbacks' own gate
 *    (paused; unreadable = no promise);
 *  - the bundle renders password AND provider sign-up from `matrix.registration` (unset = closed),
 *    closed while setup runs, and the account server saying no (`advertised` false) means no;
 *  - a homeserver the bundle does not run keeps its own setting: `advertised` (MAS lists `create`
 *    only for PASSWORD sign-up) true = open; false or unstated = not known, never "closed" — such a
 *    server may still take new people through Google/Discord/Twitch, which the site cannot read. */
export function signupState(o: { bundle: boolean; registration: string | null; setupDone: boolean; advertised: boolean | null; gate: SignupDecision }): SignInOptions["signup"] {
  if (!o.gate.allowed) return o.gate.reason === "signups_disabled" ? "paused" : "unknown";
  if (!o.bundle) return o.advertised === true ? "open" : "unknown";
  if (o.advertised === false) return "closed";
  return o.setupDone && o.registration === "open" ? "open" : "closed";
}

/** The line under the Sign in button about new accounts; null = nothing known, so nothing said. */
export function signupLine(signup: SignInOptions["signup"], site: string): string | null {
  if (signup === "open") return `New here? Create account makes your free ${site} account.`;
  if (signup === "closed") return `New accounts are not open on ${site} right now — existing accounts can sign in.`;
  // The callback's own sentence for the same refusal (SignInForm SIGNUP_REFUSED.signups_disabled).
  if (signup === "paused") return "New accounts are paused on this site right now.";
  return null;
}

/** The sentence under the "another server" divider, or null when the box is not shown. */
export function federatedLine(mode: SignInOptions["federated"]): string | null {
  if (mode === "off") return null;
  if (mode === "allowlist") return "Only accounts on the servers this site allows can sign in this way.";
  return "";
}
