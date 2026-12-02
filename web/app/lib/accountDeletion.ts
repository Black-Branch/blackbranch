// Self-serve "Delete my account" (Settings → Privacy). SERVER ONLY.
//
// WHO: only the signed-in account itself — its id from the server-signed session, never from the
// request — from a FRESH sign-in (this session's site.user_sessions.signed_in_at, set by the
// sign-in callbacks only and never by a token refresh, within FRESH_MS), typing its account name,
// with no active subscription (cancel it first — the ONLY thing that blocks a deletion). Runs at
// once; cannot be undone.
// OPEN MODERATION CASES never block it (anyone could file a report to stop a deletion forever);
// instead the deletion keeps what the case depends on, detached from the profile and visible to
// moderators only: with an active ban, an open mark, a message held for review or an open report,
// their messages keep their TEXT (rows marked deleted = mods-only; the author is the tombstone),
// and with an active ban their platform links stay on the tombstone so the same platform
// identities cannot be linked again by a fresh account (a platform account belongs to one site
// account) — the ban keeps holding them.
//
// REMOVES: profile and settings, badges and unlocked styles shown, platform links and their
// stored tokens, their site messages (text removed, rows kept as tombstones so threads stay
// intact; quotes of them in other people's replies too), our copies of the platform lines of
// identities that are theirs ALONE, their AI memory (every plugin's too — never shared notes),
// votes, the points balance, sessions, support conversations, and the copies the forum mirror
// published on Discord of their forum posts, comments
// and reactions (queued here, sent by the mirror —
// forumMirror/mirror.ts; they wait while the mirror is off or the bridge is down). The Matrix
// account is deactivated with erase.
// KEEPS (and the confirm screen says so): payment records the law requires — amount, date,
// processor ids — with the name and message stripped; and moderation records — bans (by account
// id), the mod log, reports, review rows (with their text), suspicious marks (cleared ones: there
// can be no open one), slow mode. On Discord, where the bridge's bot may not remove a whole post
// (no Manage Threads), a mirrored post's TITLE and other people's replies under it stay (its words
// go). What they posted on Discord itself, mirrored into the site, is their Discord account's
// (a bridge account, not this one): it stays, and goes when they remove it on Discord. And
// a copy the bridge can no longer find or prove its own waits for an admin to remove by hand
// (the Forum card lists each one; mirror.ts ADMIN_REMOVAL_REASONS).
//
// The account row itself is NOT deleted: chat rows and bans reference it and several of those
// keys cascade, so it stays as a tombstone (personal columns cleared, deleted_at set).
// Order: the AI memory and stream-side copies (stream-api, while the identity links still
// exist) → the site erase (ONE transaction, which also reads the credentials it removes) → those
// credentials revoked at their issuers → the Matrix account. Nothing is revoked before the erase
// commits, so a deletion that stops early leaves the person signed in to an intact account.
// site.account_deletions records how far it got, so a Matrix step that failed is visible to the
// operator and can be redone.

import { eraseFromLedgerCredits } from "./ledgerCredits.ts";
import { randomUUID } from "node:crypto";
import pool from "../../lib/db.ts";
import { DELETION_IN_PROGRESS } from "./deletionInProgress.generated.mjs";
import { streamApiFetch } from "./streamApi.ts";
import { isLockTimeout, lockTimeoutSql, LOCK_WAIT_MS } from "./lockWait.ts";
import { forfeitCoinsForDeletion } from "./coinsServer.ts";
import { eraseMatrixAccount, localpartOf, matrixEraseAvailable } from "./matrixAccountErase.ts";
import { markAccountDeleted } from "./deletedAccounts.ts";
import { decToken } from "./tokenCrypto.ts";
import { endUpstream, loadSessionRowsFor, type SessionRow } from "./matrixSessionCore.ts";
import { upstreamDeps } from "./matrixSessionUpstream.ts";
import { revokePlatformGrant } from "./platformRevoke.ts";
import { DROP_PUPPET_SQL } from "./platformUnlink.ts";
import { NATIVE_SQL } from "./nativePlatform.ts";
import { LINK_PAIRS_SQL } from "./canonicalFromMatrix.ts";import { BILLED_PROVIDERS, stillBills } from "./subscriptions/entitlement.ts";
import { cancelPaypalForDeletion, PaypalCancelError } from "./subscriptions/paypal.ts";
import { isLastAdmin, releaseAdminInTx } from "./adminRole.ts";
import { AUTOMOD_HELD_RETENTION_DAYS } from "../legal/automodRetention.ts";
import { AUTHOR_LOCK_SQL, ERASE_ITEMS_SQL, ERASE_JOBS_SQL, ERASE_REACTIONS_SQL, ERASE_REMOVALS_SQL, ERASE_UNSURE_SQL } from "./forumMirror/mirror.ts";

/** The refusal for the site's only admin (the screen shows the same words before they try). */
const LAST_ADMIN_DELETE = "You're this site's only admin. Make someone else an admin first (Admin Panel → Site → Moderators), then delete your account.";

export const FRESH_MS = 15 * 60_000;

/** The name a person types to confirm: their account's local name (the part before ':'). Pure.
 *  @test-only exported so the confirm rule is tested directly; this module is its caller. */
export function accountNameOf(matrixId: string): string {
  const m = /^@([^:]+):/.exec(matrixId);
  return m ? m[1]! : matrixId;
}

/** Does the typed text confirm this account? Exact, after trimming and case-folding. Pure.
 *  @test-only exported so the confirm rule is tested directly; deleteAccount is its caller. */
export function confirmsName(typed: unknown, matrixId: string): boolean {
  return typeof typed === "string" && typed.trim().toLowerCase().replace(/^@/, "") === accountNameOf(matrixId).toLowerCase();
}

export type DeletionCheck = {
  accountName: string;
  /** When this browser session signed in, and whether that is recent enough. */
  signedInAt: string | null; fresh: boolean;
  /** An active subscription blocks deletion until it is cancelled. */
  activeSubscription: boolean;
  /** An active ban: the deletion keeps the platform links (the ban holds them) and the evidence. */
  banned: boolean;
  /** When the active ban ends — the latest end of a timeout; null when there is none or one is permanent. */
  banEndsAt: string | null;
  /** Open moderation cases: the deletion keeps their evidence (message text), mods-only. */
  openCases: { mark: boolean; held: boolean; report: boolean };
  /** Can this site deactivate the Matrix account itself? If not, the operator does it. */
  matrixErase: "automatic" | "operator" | "elsewhere";
  /** The site's only admin: deleting would leave the site with no admin (adminRole.ts). */
  lastAdmin: boolean;
};

export async function deletionCheck(matrixId: string, sessionId: string | null, now = Date.now()): Promise<DeletionCheck> {
  const [sess, active, ban] = await Promise.all([
    sessionId
      ? pool.query<{ signed_in_at: Date }>(`SELECT signed_in_at FROM site.user_sessions WHERE session_id = $1 AND matrix_id = $2`, [sessionId, matrixId])
      : Promise.resolve({ rows: [] as { signed_in_at: Date }[] }),
    // A subscription the SITE bills that will still charge them (subscription records, §9 of the
    // subscription-sources design): a deleted account must not keep being charged by us.
    stillBills(pool, matrixId),
    pool.query<{ active: boolean; permanent: boolean; ends: Date | null }>(
      `SELECT COUNT(*) > 0 AS active, COALESCE(bool_or(expires_at IS NULL), false) AS permanent, MAX(expires_at) AS ends
         FROM site.bans WHERE matrix_id = $1 AND (expires_at IS NULL OR expires_at > NOW())`, [matrixId]),
  ]);
  const cases = (await pool.query<{ mark: boolean; held: boolean; report: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM site.user_marks WHERE matrix_id = $1 AND cleared_at IS NULL)
              OR EXISTS (SELECT 1 FROM site.user_marks m JOIN site.platform_links p ON p.canonical_id = m.canonical_id
                          WHERE p.matrix_id = $1 AND m.cleared_at IS NULL) AS mark,
            EXISTS (SELECT 1 FROM site.automod_held WHERE matrix_id = $1 AND status IN ('pending', 'blocked')) AS held,
            EXISTS (SELECT 1 FROM site.reports WHERE reported_id = $1 AND status <> 'resolved') AS report`, [matrixId])).rows[0];
  const signedIn = sess.rows[0]?.signed_in_at ? new Date(sess.rows[0].signed_in_at) : null;
  const local = localpartOf(matrixId);
  return {
    accountName: accountNameOf(matrixId),
    signedInAt: signedIn ? signedIn.toISOString() : null,
    fresh: !!signedIn && now - signedIn.getTime() <= FRESH_MS,
    activeSubscription: active,
    banned: !!ban.rows[0]?.active,
    banEndsAt: ban.rows[0]?.active && !ban.rows[0].permanent && ban.rows[0].ends ? new Date(ban.rows[0].ends).toISOString() : null,
    openCases: { mark: !!cases?.mark, held: !!cases?.held, report: !!cases?.report },
    matrixErase: !local ? "elsewhere" : (await matrixEraseAvailable().catch(() => false)) ? "automatic" : "operator",
    lastAdmin: await isLastAdmin((sql, params) => pool.query(sql, params), matrixId),
  };
}

/** When the restriction a deletion leaves on the account's platform ids ends (stream.erased_restrictions,
 *  v156), like a live account's: a permanent ban → null (until a mod lifts it — LIFT_BAN_SQL ends it
 *  then); a timeout → its end; an open case → the held-message retention (ADR 0104), when the case's
 *  evidence goes; a timeout with an open case → the later of the two.
 *  @test-only exported for accountDeletion.test.ts; deleteAccount (this file) is its caller. */
export function restrictionExpiry(check: Pick<DeletionCheck, "banned" | "banEndsAt" | "openCases">, now = Date.now()): string | null {
  const open = check.openCases.mark || check.openCases.held || check.openCases.report;
  if (check.banned && !check.banEndsAt) return null;
  const caseEnd = open ? new Date(now + AUTOMOD_HELD_RETENTION_DAYS * 86_400_000).toISOString() : null;
  if (!check.banned || !check.banEndsAt) return caseEnd;
  if (!caseEnd) return check.banEndsAt;
  return Date.parse(caseEnd) > Date.parse(check.banEndsAt) ? caseEnd : check.banEndsAt;
}

/** The site erase, in the caller's transaction.
 *  @test-only exported for its real-Postgres test; deleteAccount is its caller. */
export async function eraseSiteData(client: { query: typeof pool.query }, matrixId: string,
  keep: { evidence: boolean; links: boolean } = { evidence: false, links: false }): Promise<Record<string, number>> {
  const n: Record<string, number> = {};
  const run = async (label: string, sql: string) => { n[label] = (await client.query(sql, [matrixId])).rowCount ?? 0; };
  // FIRST: the account's viewer lock (`billing:viewer:<id>`; stream-api membership-lock.js has the
  // order), so a Patreon membership write or a Link Patreon in flight for this person finishes before
  // these deletes run, and every later one sees the deletion in progress and refuses.
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`billing:viewer:${matrixId}`]);
  // Then the forum mirror's per-author lock, held to the end of this transaction, so a copy the
  // mirror records at this moment is either seen by the erase below or sees the deletion itself.
  await client.query(AUTHOR_LOCK_SQL, [matrixId]);
  // Quotes of them inside OTHER people's replies are public — gone either way.
  await run("quotesOfThem", `UPDATE site.chat_messages SET reply_to_text = NULL, reply_to_username = NULL
    WHERE reply_to_id IN (SELECT id FROM site.chat_messages WHERE matrix_id = $1) AND (reply_to_text IS NOT NULL OR reply_to_username IS NOT NULL)`);
  if (keep.evidence) {
    // An open case: the text stays as evidence, mods-only (a deleted row reaches moderators only),
    // its author the tombstone. Hidden text and cards go; the visible words a case is about stay.
    await run("messagesKeptForModerators", `UPDATE site.chat_messages SET encrypted_text = NULL, event_json = NULL,
      reply_to_text = NULL, reply_to_username = NULL, is_deleted = true WHERE matrix_id = $1`);
  } else {
    // Tombstones: text, hidden text, emotes, cards and quotes gone; the row stays for the thread.
    await run("messages", `UPDATE site.chat_messages SET message = '', encrypted_text = NULL, emotes = NULL, event_json = NULL,
      reply_to_text = NULL, reply_to_username = NULL, is_deleted = true WHERE matrix_id = $1`);
  }
  // Pins are snapshots of a message: a pin of theirs is unpinned and its copy blanked (the read
  // path re-checks the source too, messageVisibility.ts — this is what makes the copy itself go).
  // A pin still up ends as a take-down (v186 ended_by); one already ended keeps how it ended.
  await run("pins", `UPDATE site.pinned_messages SET active = FALSE, unpinned_at = COALESCE(unpinned_at, now()),
      ended_by = CASE WHEN active THEN 'takedown' ELSE ended_by END,
      message = '', username = 'Deleted account', emotes = NULL
    WHERE platform IN ${NATIVE_SQL} AND message_id IN (SELECT id FROM site.chat_messages WHERE matrix_id = $1)`);
  // Payment records stay; the name and the message on them go.
  await run("donations", `UPDATE site.donations SET display_name = NULL, message = NULL, anonymous = true WHERE matrix_id = $1`);
  // A payment's support-ledger credit still owed or refused (ledgerCredits.ts, task 96) carries the
  // card it will send: the person comes off it (ledgerCredits.ts eraseFromLedgerCredits says how),
  // the money stays, so the credit still lands once, as an anonymous one.
  n.ledgerCredits = await eraseFromLedgerCredits(client, matrixId);
  n.pointsForfeited = await forfeitCoinsForDeletion(client, matrixId);
  // Subscription records of services the site does NOT bill (Patreon, Ko-fi, Twitch, Kick): the
  // service is the merchant and keeps its own record, and ours carry ids that lead back to the
  // person there — deleted, with their payments and events (bodies included). The site-billed
  // ones (Stripe, PayPal) are payment records and stay on the tombstone (DELETION_DECLARATION).
  const notBilled = `SELECT provider, external_id FROM site.subscription_records WHERE matrix_id = $1 AND provider <> ALL($2::text[])`;
  n.subscriptionEvents = (await client.query(
    `DELETE FROM site.subscription_events WHERE (provider, external_id) IN (${notBilled})`, [matrixId, BILLED_PROVIDERS])).rowCount ?? 0;
  n.subscriptionPayments = (await client.query(
    `DELETE FROM site.subscription_payments WHERE record_id IN (SELECT id FROM site.subscription_records WHERE matrix_id = $1 AND provider <> ALL($2::text[]))`,
    [matrixId, BILLED_PROVIDERS])).rowCount ?? 0;
  n.subscriptionRecords = (await client.query(
    `DELETE FROM site.subscription_records WHERE matrix_id = $1 AND provider <> ALL($2::text[])`, [matrixId, BILLED_PROVIDERS])).rowCount ?? 0;
  // PayPal: every subscription of theirs that could still charge — a live record, or one an approval
  // popup created and no webhook has reported yet — is cancelled AT PAYPAL before the intents that
  // name them are erased. A refusal there throws and refuses the deletion, so it is retried whole.
  n.paypalCancelled = (await cancelPaypalForDeletion(matrixId, client)).cancelled;
  for (const [label, sql] of [
    ["atprotoSessions", `DELETE FROM site.atproto_sessions WHERE did IN (SELECT a.provider_account_id FROM site.accounts a WHERE a.matrix_id = $1 AND a.provider = 'streamplace'
       AND NOT EXISTS (SELECT 1 FROM site.accounts o WHERE o.provider = 'streamplace' AND o.provider_account_id = a.provider_account_id AND o.matrix_id <> $1))`],
    // The bridge puppet of their Discord link: gone with the link, unless the restriction this
    // deletion left on that Discord id (the stream erase above, while banned or with an open case)
    // still names it — then the puppet stays covered by the ban (discordPuppets.ts).
    ["discordPuppets", DROP_PUPPET_SQL],
    ["accounts", "DELETE FROM site.accounts WHERE matrix_id = $1"],
    // Their devices that get notifications (v182) — before the sessions they are bound to, so the
    // count says what went.
    ["pushDevices", "DELETE FROM site.push_subscriptions WHERE matrix_id = $1"],
    // Their own push addresses (an ntfy topic, its sealed token) and their quiet hours (v184).
    ["pushAddresses", "DELETE FROM site.push_addresses WHERE matrix_id = $1"],
    ["pushPerson", "DELETE FROM site.push_person WHERE matrix_id = $1"],
    // The stream titles they sent from Stream info, as an admin (v185): gone, their titles are
    // nobody's, so a post under another admin's own account leaves them out.
    ["streamTitleSets", "DELETE FROM site.stream_title_sets WHERE matrix_id = $1"],
    // The forum mirror (v188): the key Discord fetched their picture by, their words and name on its
    // records (the mapping rows stay: they point at posts, not at the person; its queue rows stay
    // without words, so a send already on its way to Discord is still found and removed).
    // Their posts and comments the mirror published on Discord: a removal of each copy is queued
    // (the mirror's own webhook messages; it waits while the mirror is off or the bridge is down).
    ["forumMirrorRemovals", ERASE_REMOVALS_SQL],
    ["forumMirrorUnsure", ERASE_UNSURE_SQL],
    // Their reactions the mirror carried to Discord (task 78): a removal of each is queued, then their id goes.
    ["forumMirrorReactions", ERASE_REACTIONS_SQL],
    ["forumMirrorFaces", "DELETE FROM site.forum_mirror_faces WHERE matrix_id = $1"],
    // Their words and name off the mirror's records (the ids stay: they point at posts, not people).
    ["forumMirrorItems", ERASE_ITEMS_SQL],
    ["forumMirrorJobs", ERASE_JOBS_SQL],
    // ...and their id off the reaction rows (after their removals were queued from them).
    ["forumMirrorReactors", "UPDATE site.forum_mirror_reactions SET sender_matrix_id = NULL WHERE sender_matrix_id = $1"],
    ["sessions", "DELETE FROM site.user_sessions WHERE matrix_id = $1"],
    ["settings", "DELETE FROM site.user_settings WHERE matrix_id = $1"],
    ["presets", "DELETE FROM site.setting_presets WHERE matrix_id = $1"],
    ["behavior", "DELETE FROM site.user_behavior WHERE matrix_id = $1"],
    ["nudges", "DELETE FROM site.user_nudges WHERE matrix_id = $1"],
    ["signupAnswers", "DELETE FROM site.signup_answers WHERE matrix_id = $1"],
    ["presence", "DELETE FROM site.presence WHERE matrix_id = $1"],
    ["badgeSlots", "DELETE FROM site.badge_slots WHERE matrix_id = $1"],
    ["badgeUnlocks", "DELETE FROM site.badge_unlocks WHERE matrix_id = $1"],
    ["styleUnlocks", "DELETE FROM site.user_style_unlocks WHERE matrix_id = $1"],
    ["emotes", "DELETE FROM site.user_emotes WHERE matrix_id = $1"],
    ["radioLikes", "DELETE FROM site.radio_likes WHERE matrix_id = $1"],
    ["terminalAccounts", "DELETE FROM site.term_accounts WHERE matrix_id = $1"],
    ["terminalFiles", "DELETE FROM site.term_files WHERE matrix_id = $1"],
    ["terminalSnapshots", "DELETE FROM site.term_snapshots WHERE matrix_id = $1"],
    ["messageVotes", "DELETE FROM site.message_votes WHERE voter_matrix_id = $1"],
    ["forumVotes", "DELETE FROM site.forum_votes WHERE voter_matrix_id = $1"],
    // The points-for-upvotes tally: the votes they gave, and who voted for them. What was paid
    // stays in the ledger.
    ["upvoteTallies", "DELETE FROM site.coin_earn_upvotes WHERE voter = $1 OR recipient = $1"],
    ["supportTickets", "DELETE FROM site.support_tickets WHERE matrix_id = $1"],
    ["earnRows", "DELETE FROM site.coin_earn_stream WHERE matrix_id = $1"],
    ["deviceHealth", "DELETE FROM site.device_health WHERE matrix_id = $1"],
    ["pendingSignIns", "DELETE FROM site.federated_pending WHERE matrix_id = $1"],
    ["memoryOptOut", "DELETE FROM site.memory_opt_outs WHERE matrix_id = $1"],
    // What a sign-in pre-link remembered for them (v180): their unlinks and its refusals.
    ["prelinkMarks", "DELETE FROM site.prelink_marks WHERE matrix_id = $1"],
    // Membership links, PayPal subscribe intents, and Ko-fi claims open or closed (a typed email
    // goes with its claim).
    ["subscriptionAccounts", "DELETE FROM site.subscription_accounts WHERE matrix_id = $1"],
    ["subscriptionIntents", "DELETE FROM site.subscription_intents WHERE matrix_id = $1"],
    ["subscriptionClaims", "DELETE FROM site.subscription_claims WHERE matrix_id = $1"],
    ["clientErrors", "UPDATE site.client_errors SET matrix_id = NULL WHERE matrix_id = $1"],
    // An admin's nickname for them (ADR 0148), on the account and its linked identities — before
    // the links go below.
    // …and its text in the Mod history: the set/clear rows stay (that an admin acted is the
    // record), the nickname they carried in the reason goes.
    ["adminNicknameHistory", `UPDATE site.mod_log SET reason = NULL
       WHERE action IN ('nickname_set', 'nickname_cleared') AND reason IS NOT NULL AND (target_id = $1
         OR target_id IN (SELECT l.canonical_id FROM ${LINK_PAIRS_SQL} l WHERE l.matrix_id = $1))`],
    ["adminNicknames", `DELETE FROM site.admin_nicknames WHERE matrix_id = $1
       OR canonical_id IN (SELECT l.canonical_id FROM ${LINK_PAIRS_SQL} l WHERE l.matrix_id = $1)`],
  ] as const) await run(label, sql);
  // Platform links: removed — unless a ban is active, when they stay on the tombstone so the ban
  // keeps holding those platform identities (no other account can link one; the tokens are gone).
  if (!keep.links) await run("platformLinks", "DELETE FROM site.platform_links WHERE matrix_id = $1");
  // The account row: a tombstone (bans, kept chat rows and payment rows reference it).
  await run("profile", `UPDATE site.users SET display_name = 'Deleted account', email = NULL, avatar_url = NULL, username_color = NULL,
    username_style = NULL, banner_mxc = NULL, bio = NULL, mx_refresh_token = NULL, mx_access_token = NULL, mx_token_expires = NULL,
    oidc_token_endpoint = NULL, oidc_client_id = NULL, mx_device_id = NULL, display_name_changed_at = NULL, profile_synced_at = NULL,
    is_admin = false, is_mod = false, is_staff = false, show_links = false, tip_hide_styling = false, deleted_at = now() WHERE matrix_id = $1`);
  return n;
}

/**
 * What the erase does with every per-person column of the site schema, declared in one place.
 * `deletionCoverage.test.ts` reads the generated baseline schema (migrations/baseline/schema.sql)
 * and fails when a `site.*` column ending in `matrix_id`, or any `site.users` column, is in none of
 * these lists or in two — so a new per-person table or profile column cannot ship without someone
 * deciding whether a deletion removes it. Keys are `table.column` (schema `site`).
 *   erased       — the person's rows are deleted, or detached / blanked (eraseSiteData above);
 *   kept         — rows the deletion keeps, with the reason;
 *   resetColumns — `site.users` columns the tombstone UPDATE writes (the test holds the UPDATE to it);
 *   keptColumns  — `site.users` columns the tombstone keeps, with the reason.
 * @test-only the completeness test is its reader; eraseSiteData is what acts on it.
 */
export const DELETION_DECLARATION = {
  erased: [
    "accounts.matrix_id", "push_subscriptions.matrix_id", "push_addresses.matrix_id", "push_person.matrix_id", "stream_title_sets.matrix_id", "forum_mirror_faces.matrix_id", "forum_mirror_reactions.sender_matrix_id", "user_sessions.matrix_id", "user_settings.matrix_id", "setting_presets.matrix_id",
    "user_behavior.matrix_id", "user_nudges.matrix_id", "signup_answers.matrix_id", "presence.matrix_id",
    "badge_slots.matrix_id", "badge_unlocks.matrix_id", "user_style_unlocks.matrix_id", "user_emotes.matrix_id",
    "radio_likes.matrix_id", "term_accounts.matrix_id", "term_files.matrix_id", "term_snapshots.matrix_id",
    "message_votes.voter_matrix_id", "forum_votes.voter_matrix_id", "coin_earn_upvotes.voter", "coin_earn_upvotes.recipient",
    "support_tickets.matrix_id", "coin_earn_stream.matrix_id", "device_health.matrix_id", "federated_pending.matrix_id",
    "memory_opt_outs.matrix_id", "client_errors.matrix_id", "prelink_marks.matrix_id",
    // An admin's nickname for them, with the rows of their linked platform identities.
    "admin_nicknames.matrix_id",
    "subscription_accounts.matrix_id", "subscription_intents.matrix_id", "subscription_claims.matrix_id",
    // Rows kept so threads stay intact; text, hidden text, emotes and quotes blanked (evidence of an
    // open case is kept for moderators only).
    "chat_messages.matrix_id",
    // Removed — unless a ban is active, when they stay on the tombstone so the ban keeps holding them.
    "platform_links.matrix_id",
    // A credit still owed or refused (task 96): the card it carries — a tip's donor and message, a
    // gift's gifter and recipients, a sub's subscriber — loses the person; its money stays.
    "ledger_credits.payload",
  ],
  kept: {
    "users.matrix_id": "the tombstone row itself: bans, kept chat rows and payment rows reference it",
    "account_deletions.matrix_id": "the deletion's own progress record (which steps finished), for the operator",
    "donations.matrix_id": "a payment record the law requires; the name and the message on it are removed",
    "payment_events.matrix_id": "a payment record the law requires (amount, date, processor ids)",
    "paypal_coin_orders.matrix_id": "a payment record the law requires (amount, date, processor ids)",
    "stripe_customers.matrix_id": "the payment processor's customer id, kept with the payment records",
    "subscriptions.matrix_id": "a billing record; a deletion is refused while one is active",
    "subscription_records.matrix_id": "a billing record of a service the site bills (Stripe, PayPal); a deletion is refused while one still renews. The records of services it does not bill are deleted by the erase",
    "gift_pending.gifter_matrix_id": "a paid gift: a payment record",
    "gift_subscriptions.gifter_matrix_id": "a paid gift: a payment record",
    "gift_subscriptions.recipient_matrix_id": "a gift someone else paid for: their payment record",
    "sticker_boosts.booster_matrix_id": "a paid boost: a payment record",
    "coin_ledger.matrix_id": "the points ledger is append-only; the forfeit of the balance is its last row",
    "coin_wallets.matrix_id": "the balance is forfeited to zero; the row is the ledger's account",
    "forum_votes.author_matrix_id": "votes other people cast on their posts: the voters' records, now naming the tombstone",
    "bans.matrix_id": "moderation record: a ban outlives the account it was placed on",
    "community_unbans.matrix_id": "moderation record: a lifted ban (an audit log), pruned after 30 days",
    "user_marks.matrix_id": "moderation record (suspicious marks)",
    "user_slow_mode.matrix_id": "moderation record (slow mode)",
    "automod_held.matrix_id": "moderation record: messages held for review, with their text",
    "reports.reported_id": "moderation record: reports about them",
    "reports.reporter_id": "moderation record: reports they filed",
    "mod_log.target_id": "moderation record: the mod log (an admin's nickname for them is blanked from its rows' reason; the rows stay)",
  },
  resetColumns: [
    "display_name", "email", "avatar_url", "username_color", "username_style", "banner_mxc", "bio",
    "mx_refresh_token", "mx_access_token", "mx_token_expires", "oidc_token_endpoint", "oidc_client_id", "mx_device_id",
    "display_name_changed_at", "profile_synced_at", "is_admin", "is_mod", "is_staff",
    // Off, so the one consent predicate (linkConsent.ts) reads "not consenting" for a canonical the
    // tombstone still holds through a ban's kept platform links.
    "show_links",
    // The tip page's remembered "Hide my username styling" box (v178): a preference, reset.
    "tip_hide_styling",
    "deleted_at",
  ],
  keptColumns: {
    matrix_id: "the key the kept rows reference",
    created_at: "when the account was made: not personal, and ordering ties on it",
    homeserver: "the server part of the account id, which the key already carries",
    is_bot: "whether the account was a bot account: decides how its kept rows are read",
  },
} as const;

type Credentials = {
  /** Each browser session whole — tokens AND the issuer they belong to (an outside account's
   *  tokens go back to their own server, never to ours). */
  sessions: SessionRow[];
  grants: { provider: string; access_token: string | null; refresh_token: string | null }[];
};

/**
 * Every credential the site holds for this account, read in the erase's own transaction just
 * before the rows go — so what is revoked is exactly what was deleted. Not a grant whose
 * platform account another site account also links: revoking it at the provider would cut that
 * other account's link too (a shared identity) — only this account's rows go, in the erase.
 */
async function readCredentials(client: { query: typeof pool.query }, matrixId: string): Promise<Credentials> {
  // site.user_sessions WHERE matrix_id = $1, read the way sign-out reads one session.
  const sessions = await loadSessionRowsFor((sql, params) => client.query(sql, params), matrixId);
  const acc = await client.query<Credentials["grants"][number]>(
    `SELECT a.provider, a.access_token, a.refresh_token FROM site.accounts a
      WHERE a.matrix_id = $1 AND a.type = 'oauth'
        AND NOT EXISTS (SELECT 1 FROM site.accounts o WHERE o.provider = a.provider AND o.provider_account_id = a.provider_account_id AND o.matrix_id <> $1)`, [matrixId]);
  return { sessions, grants: acc.rows };
}

/**
 * Revoke them at their issuers: each browser session ended the way sign-out ends one
 * (matrixSessionCore.ts endUpstream: the refresh token revoked at THAT session's issuer — ours, or
 * an outside server's — /logout as the fallback; MAS then ends the session and its device), and
 * each linked platform's OAuth grant. Runs only AFTER the erase committed — a
 * deletion that stops earlier leaves the person signed in, not locked out of an account that
 * still exists. Best-effort per token (an issuer that is down must not undo a finished
 * deletion); the session callback refuses the account from then on (deletedAccounts.ts).
 */
async function revokeAtIssuers(c: Credentials): Promise<{ matrixSessions: number; platformGrants: number }> {
  const upstream = upstreamDeps(decToken);
  await Promise.allSettled(c.sessions.map((r) => endUpstream(upstream, r)));
  await Promise.allSettled(c.grants.map((r) => revokePlatformGrant(r.provider, { access: decToken(r.access_token), refresh: decToken(r.refresh_token) })));
  return { matrixSessions: c.sessions.length, platformGrants: c.grants.length };
}

/** The 503 when the account's lock was held past the bound (lockWait.ts): nothing was started. */
const DELETION_BUSY = "Your account is busy right now — nothing was deleted. Try again in a moment.";

/** The 409 for an attempt a newer request took over: the newer one finishes the deletion. */
const SUPERSEDED = "A newer request to delete this account took over; it finishes the deletion. Nothing more was done by this one.";

/** The 502 when the stream side did not answer: the account, its sign-ins and its site data are
 *  all still there; only part of the AI memory may already be gone (that call is idempotent). */
const STREAM_FAILED = "The chat service didn't answer, so your account was not deleted and you are still signed in. Some of what the AI remembers about you may already be gone. Try again in a minute.";

export type DeletionResult =
  | { ok: true; matrix: "erased" | "operator" | "elsewhere"; counts: Record<string, number> }
  | { ok: false; status: number; error: string };

/** The whole deletion. Every precondition is re-checked HERE, on the server. */
/** SQL of a deletion attempt's start: a new attempt (its own id) every time the person asks (P1 — a
 *  retry is never outside the window), its end and outcome cleared. */
const START_ATTEMPT_SQL = `INSERT INTO site.account_deletions (matrix_id, attempt_started_at, attempt_id) VALUES ($1, now(), $2)
  ON CONFLICT (matrix_id) DO UPDATE SET attempt_started_at = now(), attempt_id = $2, attempt_ended_at = NULL, attempt_outcome = NULL, stall_notified_at = NULL`;

/** SQL, $1 the account: its open attempt (started, not ended, the site not erased), and whether it is
 *  young enough to have a live process behind it (config/deletion-in-progress.mjs LIVE_ATTEMPT_MINUTES). */
const OPEN_ATTEMPT_SQL = `SELECT attempt_id, attempt_started_at > now() - make_interval(mins => ${DELETION_IN_PROGRESS.LIVE_ATTEMPT_MINUTES}) AS live
  FROM site.account_deletions WHERE matrix_id = $1
    AND attempt_started_at IS NOT NULL AND attempt_ended_at IS NULL AND site_erased_at IS NULL`;

/** The refusal while another attempt of the account is live — true in every case it is said: one
 *  started less than LIVE_ATTEMPT_MINUTES ago, so it is running or is superseded once that time is up.
 *  @test-only exported so patreon.test.ts checks the refusal says it; deleteAccount is its user. */
export const DELETION_RUNNING = `Your account is being deleted right now — a deletion started less than ${DELETION_IN_PROGRESS.LIVE_ATTEMPT_MINUTES} minutes ago. If your account is still here in ${DELETION_IN_PROGRESS.LIVE_ATTEMPT_MINUTES} minutes, press Delete again.`;

/** Start an attempt under the account's viewer lock (the order: stream-api membership-lock.js) and
 *  return its id — or null when another attempt of this account is LIVE (younger than
 *  LIVE_ATTEMPT_MINUTES: two requests at once are serialised here, the second is told, nothing of it
 *  runs). An OLDER open attempt has no process behind it (web restarted mid-deletion): this request
 *  SUPERSEDES it — the row now names the new attempt, so the old one's end (endAttempt) and its site
 *  erase (isCurrentAttempt) find their id is no longer current and do nothing.
 *  "busy" when the lock wait ran out (lockWait.ts): nothing written, the connection destroyed.
 *  @test-only exported so patreon.test.ts drives it on a real database; deleteAccount is its caller. */
export async function startAttempt(matrixId: string, db: { connect: typeof pool.connect } = pool, lockWaitMs: number = LOCK_WAIT_MS): Promise<string | null | "busy"> {
  const c = await db.connect();
  let rollbackErr: Error | undefined; // a failed ROLLBACK → the connection is destroyed, never returned
  try {
    await c.query("BEGIN");
    await c.query(lockTimeoutSql(lockWaitMs));
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`billing:viewer:${matrixId}`]);
    const open = (await c.query<{ attempt_id: string | null; live: boolean }>(OPEN_ATTEMPT_SQL, [matrixId])).rows[0];
    if (open?.live) { await c.query("ROLLBACK"); return null; }
    if (open) console.warn(`[account] a deletion attempt older than ${DELETION_IN_PROGRESS.LIVE_ATTEMPT_MINUTES} min with no end was superseded by a new request`);
    const id = randomUUID();
    await c.query(START_ATTEMPT_SQL, [matrixId, id]);
    await c.query("COMMIT");
    return id;
  } catch (e) {
    await c.query("ROLLBACK").catch((re: unknown) => { rollbackErr = re instanceof Error ? re : new Error(String(re)); });
    if (isLockTimeout(e)) { rollbackErr ??= e as Error; return "busy"; }
    throw e;
  } finally {
    c.release(rollbackErr);
  }
}

/** THIS attempt ended without erasing the site (the person still exists; nothing is held any more).
 *  A no-op for any other attempt — a superseded one included.
 *  @test-only exported so patreon.test.ts runs a superseded attempt's late end; deleteAccount is its caller. */
export async function endAttempt(matrixId: string, attemptId: string, outcome: string, db: { query: typeof pool.query } = pool): Promise<void> {
  await db.query(`UPDATE site.account_deletions SET attempt_ended_at = now(), attempt_outcome = $3
    WHERE matrix_id = $1 AND attempt_id = $2 AND attempt_ended_at IS NULL`, [matrixId, attemptId, outcome]);
}

/** Inside the site transaction, under the account's viewer lock: is `attemptId` still the account's
 *  current, open attempt? A superseded one (a newer request took over) stops here and erases nothing.
 *  @test-only exported so patreon.test.ts asks it for a superseded and a current attempt; deleteAccount is its caller. */
export async function isCurrentAttempt(client: { query: typeof pool.query }, matrixId: string, attemptId: string): Promise<boolean> {
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`billing:viewer:${matrixId}`]);
  return ((await client.query(`SELECT 1 FROM site.account_deletions WHERE matrix_id = $1 AND attempt_id = $2 AND attempt_ended_at IS NULL`, [matrixId, attemptId])).rowCount ?? 0) > 0;
}

/** SQL, $1 the account and $2 its attempt: the site erase committed — this attempt ends `done`.
 *  @test-only exported so patreon.test.ts finishes a superseding attempt with it; deleteAccount is its user. */
export const FINISH_ATTEMPT_SQL = `UPDATE site.account_deletions SET site_erased_at = now(),
        attempt_ended_at = CASE WHEN attempt_id = $2 THEN now() ELSE attempt_ended_at END,
        attempt_outcome = CASE WHEN attempt_id = $2 THEN 'done' ELSE attempt_outcome END WHERE matrix_id = $1`;

export async function deleteAccount(matrixId: string, sessionId: string | null, typedName: unknown): Promise<DeletionResult> {
  if (!confirmsName(typedName, matrixId)) return { ok: false, status: 400, error: "Type your account name exactly to confirm." };
  const check = await deletionCheck(matrixId, sessionId);
  if (!check.fresh) return { ok: false, status: 403, error: "Sign in again first — deleting needs a sign-in from the last 15 minutes." };
  if (check.activeSubscription) return { ok: false, status: 409, error: "Cancel your subscription first, then delete your account." };
  if (check.lastAdmin) return { ok: false, status: 409, error: LAST_ADMIN_DELETE };
  // What an open case depends on is kept (see the header) — decided here, from server-side facts.
  const keep = { evidence: check.banned || check.openCases.mark || check.openCases.held || check.openCases.report, links: check.banned };

  // A new ATTEMPT (config/deletion-in-progress.mjs): stamped under the account's viewer lock, so a
  // Patreon membership write in flight finishes first and every later one sees it and refuses; every
  // attempt has its own start, and its end is stamped on every way out below.
  const attempt = await startAttempt(matrixId);
  if (attempt === "busy") return { ok: false, status: 503, error: DELETION_BUSY };
  if (!attempt) return { ok: false, status: 409, error: DELETION_RUNNING };
  // 1. Stream side + AI memory, while the identity links still exist. Idempotent, so a retry
  // after a failure here or later simply runs it again. Nothing is revoked yet.
  const res = await streamApiFetch("/account/erase", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ matrixId, keepEvidence: keep.evidence, keepLinks: keep.links, restrictionExpiresAt: restrictionExpiry(check) }),
  }, 30_000).catch(() => null);
  if (!res?.ok) { await endAttempt(matrixId, attempt, "failed:stream"); return { ok: false, status: 502, error: STREAM_FAILED }; }
  const stream = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  await pool.query(`UPDATE site.account_deletions SET memory_erased_at = now() WHERE matrix_id = $1`, [matrixId]);

  // 2. The site, in one transaction.
  const client = await pool.connect();
  let rollbackErr: Error | undefined; // a failed ROLLBACK → the connection is destroyed, never returned
  let released = false;
  let counts: Record<string, number>;
  let credentials: Credentials;
  try {
    await client.query("BEGIN");
    // Every lock wait of this transaction is bounded (lockWait.ts): a holder past it fails the attempt
    // with nothing of the site erased ("try again"), never a connection held for ever.
    await client.query(lockTimeoutSql());
    // A newer request superseded this attempt (this one sat past the live bound): it stops, erases nothing.
    if (!(await isCurrentAttempt(client, matrixId, attempt))) {
      await client.query("ROLLBACK");
      return { ok: false, status: 409, error: SUPERSEDED };
    }
    // The last-admin rule again, under the admin rows' lock and inside this transaction: two admins
    // deleting themselves at the same moment serialise here, and the second is refused (adminRole.ts).
    if (await releaseAdminInTx((sql, params) => client.query(sql, params), matrixId) === "last") {
      await client.query("ROLLBACK");
      // On THIS client (rolled back, still ours): never a second pool connection while one is held.
      await endAttempt(matrixId, attempt, "failed:last-admin", client);
      return { ok: false, status: 409, error: LAST_ADMIN_DELETE };
    }
    credentials = await readCredentials(client, matrixId);
    // A moderator's role ends with the account (the erase clears is_mod): recorded like every
    // other removal of it, appended to the mod log the erase itself never touches.
    await client.query(`INSERT INTO site.mod_log (action, target_id, performed_by, reason)
      SELECT 'mod_revoked', matrix_id, matrix_id, 'account deleted' FROM site.users WHERE matrix_id = $1 AND is_mod`, [matrixId]);
    counts = await eraseSiteData(client, matrixId, keep);
    await client.query(FINISH_ATTEMPT_SQL, [matrixId, attempt]);
    await client.query("COMMIT");
    // Every session of this account, on every device, is refused from the next request on.
    markAccountDeleted(matrixId);
    // Open screens drop a pin that was theirs (GET /api/chat/pin re-checks on every load too).
    if (counts.pins) await streamApiFetch("/chat/pin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin: null }) }).catch(() => {});
  } catch (e) {
    await client.query("ROLLBACK").catch((re: unknown) => { rollbackErr = re instanceof Error ? re : new Error(String(re)); });
    if (isLockTimeout(e)) rollbackErr ??= e as Error;
    // The attempt's end on THIS client when it is sound; a broken one is released (destroyed) first,
    // so no second pool connection is ever asked for while one is held.
    if (rollbackErr) { client.release(rollbackErr); released = true; }
    await endAttempt(matrixId, attempt, "failed:site", released ? pool : client).catch(() => {});
    console.error("[account] site erase failed:", (e as Error).message);
    if (e instanceof PaypalCancelError) {
      return { ok: false, status: 502, error: "PayPal could not be reached to cancel your PayPal subscription, so nothing else was deleted (your AI memory is already gone). Try again in a few minutes; it picks up where it stopped." };
    }
    return { ok: false, status: isLockTimeout(e) ? 503 : 500, error: "Deleting stopped partway — your AI memory is gone, the rest is not. Try again; it picks up where it stopped." };
  } finally {
    if (!released) client.release(rollbackErr);
  }
  // 3. Every credential the erase removed, revoked at its issuer — only now that it committed.
  const revoked = await revokeAtIssuers(credentials);
  for (const [k, v] of Object.entries(stream)) if (typeof v === "number") counts[`stream.${k}`] = v;
  counts.revokedMatrixSessions = revoked.matrixSessions;
  counts.revokedPlatformGrants = revoked.platformGrants;

  // 4. The Matrix account.
  if (check.matrixErase === "elsewhere") return { ok: true, matrix: "elsewhere", counts };
  const m = await eraseMatrixAccount(matrixId);
  if (m.ok) {
    await pool.query(`UPDATE site.account_deletions SET matrix_erased_at = now(), matrix_error = NULL WHERE matrix_id = $1`, [matrixId]);
    return { ok: true, matrix: "erased", counts };
  }
  await pool.query(`UPDATE site.account_deletions SET matrix_error = $2 WHERE matrix_id = $1`, [matrixId, m.code]);
  console.error(`[account] Matrix account not deactivated (${m.code}) — the operator must do it; see site.account_deletions`);
  await streamApiFetch("/ops/notify", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "account.matrix-erase", title: "Account deleted — Matrix account left", message: `A deleted site account's Matrix account was not deactivated (${m.code}). See site.account_deletions.` }),
  }).catch(() => {});
  return { ok: true, matrix: "operator", counts };
}
