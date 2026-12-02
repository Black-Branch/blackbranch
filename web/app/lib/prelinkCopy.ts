// The words for a platform identity linked by a sign-in (signinPrelink.ts) — linked, not yet
// allowed to post. ONE set, so Linked accounts, the Send-to menu, the chat box's refusal and the
// Stream info card say the same thing.

/** A sign-in through a platform that could not link it (site.prelink_marks, v180). */
export type PrelinkNote = { platform: string; kind: "held_elsewhere" | "other_account_here" };

/** The connect button on an identity-only link: the posting step. */
export function allowSendingLabel(label: string): string {
  return `Allow sending to ${label}`;
}

/** The line under an identity-only link's name. */
export function identityOnlyLine(label: string): string {
  return `linked by signing in with ${label}`;
}

/** The calm line for a refused pre-link. Nothing was changed either way. */
export function prelinkNoteWords(kind: PrelinkNote["kind"], label: string): string {
  return kind === "held_elsewhere"
    ? `This ${label} account is linked to another account here.`
    : `You signed in with a different ${label} account from the one linked here, so nothing was changed.`;
}

/** A message aimed at a platform the person is linked to by sign-in only. */
export function postingStepWords(label: string): string {
  return `Allow sending to ${label} first — Settings → Linked accounts`;
}

/** Platforms whose link is the identity and nothing more (no posting step exists): Discord, whose
 *  link joins the person to the bridge's account for them (ADR 0158). */
export const IDENTITY_PLATFORMS: readonly string[] = ["discord"];

/** What a Discord link does for THIS person right now, as the state label on their linked row
 *  (ADR 0158; task 104: a label, not a sentence): whether their Discord lines wear their look. What
 *  turns it on is the row's own button; that a ban covers both is the wiki's. */
export function discordLookLabel(state: "on" | "off" | "waiting", label: string): string {
  if (state === "on") return "Shows as you";
  if (state === "waiting") return "Waiting for your first post";
  return `Shows your ${label} name`;
}

/** A link refused because another site account holds that platform account. Nothing was changed. */
export function heldElsewhereWords(label: string): string {
  return `That ${label} account is linked to another account here, so nothing was changed. Unlink it there first.`;
}

/** An identity link refused because this account already holds a different one of that platform. */
export function otherIdentityWords(label: string): string {
  return `Your account here is already linked to a different ${label} account, so nothing was changed. Unlink that one first.`;
}

/** The connect flow refused: the person already holds another account of that platform from a sign-in. */
export function otherAccountConnectWords(label: string): string {
  return `That is a different ${label} account from the one linked here by signing in. Sign in to ${label} as that account to allow sending, or unlink it first.`;
}
