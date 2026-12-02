// The sentence a person reads when linking an account fails: the link callbacks send the browser to
// "/?error=<code>&platform=<p>" (app/api/auth/link/*/callback, patreonLink.ts redirectFor) and
// AccountLinkPanel's banner shows the code's sentence from here. ONE list, so every code is a written
// sentence the spelling gate reads, never a code with its underscores turned into spaces; a code the list
// does not know (a crafted link) gets one fixed sentence and is never echoed.
import { PLATFORM_LABELS } from "./platforms.ts";
import { heldElsewhereWords, otherAccountConnectWords, otherIdentityWords, IDENTITY_PLATFORMS } from "./prelinkCopy.ts";

const FAILED = "Could not link account. Try again.";
const RETRY = "Could not link account: the link did not finish. Try again.";

/** A sentence that names the platform: only one this site knows (never the raw param); else the fixed one. */
function named(words: (label: string) => string): (platform: string) => string {
  return (platform) => {
    const label = Object.hasOwn(PLATFORM_LABELS, platform) && platform !== "native" && platform !== "all" ? PLATFORM_LABELS[platform] : undefined;
    return label ? words(label) : FAILED;
  };
}

const WORDS: Record<string, (platform: string) => string> = {
  cancelled: () => "Could not link account: canceled.",
  invalid_callback: () => RETRY,
  invalid_state: () => RETRY,
  state_mismatch: () => RETRY,
  atproto_callback_failed: () => RETRY,
  session_expired: () => "Could not link account: the link expired. Try again.",
  session_mismatch: () => "Could not link account: you were signed in as someone else. Sign in again and retry.",
  unsupported_platform: named((l) => `Could not link account: ${l} is not set up on this site.`),
  not_set_up: named((l) => `Could not link account: ${l} is not set up on this site.`),
  token_exchange_failed: named((l) => `Could not link account: ${l} did not answer. Try again in a few minutes.`),
  user_info_failed: named((l) => `Could not link account: ${l} did not answer. Try again in a few minutes.`),
  user_info_parse_failed: named((l) => `Could not link account: ${l} did not answer. Try again in a few minutes.`),
  patreon_unavailable: named((l) => `Could not link account: ${l} did not answer. Try again in a few minutes.`),
  busy_try_again: () => "Could not link account: the site was busy. Try again.",
  account_being_deleted: () => "Could not link account: this account is being deleted.",
  no_youtube_channel: () => "That Google account has no YouTube channel — create one on youtube.com first, then re-link.",
  permission_declined: () => "A required permission was unchecked on the consent screen — re-link and keep every permission enabled (YouTube needs “Manage your YouTube account” to post chat).",
  other_account_here: (p) => named((l) => IDENTITY_PLATFORMS.includes(p) ? otherIdentityWords(l) : otherAccountConnectWords(l))(p),
  already_linked: named((l) => heldElsewhereWords(l)),
  already_linked_to_another_account: named((l) => heldElsewhereWords(l)),
  another_patreon_is_linked: named((l) => `Could not link account: another ${l} account is linked to yours. Unlink it first.`),
};

/** @test-only linkErrorWords.test.ts checks every code the link callbacks send is listed. */
export const LINK_ERROR_CODES: readonly string[] = Object.keys(WORDS);

/** The banner's sentence for a failed link: `code` is the ?error= param, `platform` the ?platform= one. */
export function linkErrorWords(code: string, platform: string): string {
  const words = Object.hasOwn(WORDS, code) ? WORDS[code] : undefined;
  return words ? words(platform) : FAILED;
}
