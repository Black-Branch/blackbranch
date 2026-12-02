// What the lockdown's account-age lever says it holds, per platform. The age lever never holds a
// platform whose account age cannot be checked (stream-api GET /lockdown/checkable, relayed in the
// lockdown view as `checkable`): Kick publishes no account age, Twitch needs the app's keys, YouTube
// an API key. So the lever's labels name the platforms it holds and, in one label, the ones it does
// not (task 104: labels, not sentences). Pure.

import { INGEST_PLATFORMS } from "../../lib/lockdownLevers.ts";
import { platformLabel } from "../../lib/platforms.ts";

/** stream-api's answer: per platform, whether an account's age can be read (native is the site's own). */
export type Checkable = Partial<Record<string, boolean>>;

const list = (names: string[]) =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

export type AgeLeverText = {
  /** The lever's state label: the platforms it holds ("Holds Twitch and YouTube"). */
  held: string;
  /** One label for the platforms whose age is unknown ("Not held: Kick and Streamplace"), "" when none. */
  notHeld: string;
  /** The note after switching it on. */
  armed: (days: number) => string;
};

export function ageLeverText(checkable: Checkable | null | undefined): AgeLeverText {
  if (!checkable) {
    // An answer this page could not read: no platform is named.
    return {
      held: "Where age is known",
      notHeld: "",
      armed: (d) => `Holding platform accounts under ${d} days where their age is known.`,
    };
  }
  const held = INGEST_PLATFORMS.filter((p) => checkable[p] === true).map(platformLabel);
  const notHeld = INGEST_PLATFORMS.filter((p) => checkable[p] !== true).map(platformLabel);
  const notHeldLabel = notHeld.length ? `Not held: ${list(notHeld)}` : "";
  if (!held.length) {
    return {
      held: "Holds no platform",
      notHeld: notHeldLabel,
      armed: () => "Account-age filter on — but no platform here says how old an account is, so nothing is held.",
    };
  }
  return {
    held: `Holds ${list(held)}`,
    notHeld: notHeldLabel,
    armed: (d) => `Holding ${list(held)} accounts under ${d} days.`,
  };
}
