// The forum mirror: one site forum paired two ways with one Discord forum channel (ROADMAP 29d,
// option A). The site is the mirror's mind and the bridge's relay its only hand on Discord
// (install/ooye/forum.js, reached through the bridge's door): the site reads its forum room and the
// relay's event list, decides, and asks the relay to send. SERVER ONLY; deps are injected
// (mirrorServer.ts wires the real ones, the db tests a recording relay).
//
// The rules, each pinned by a test in mirror.db.test.ts:
//   • OFF by default. Nothing is read or sent until an admin pairs a forum and switches it on, and
//     nothing made before that moment is ever mirrored (new posts only: `paired_at`).
//   • One job per source event (site.forum_mirror_jobs UNIQUE (direction, source_key)), so a second
//     read of the same page, a restart or a second process makes no second job; one mapping row
//     per mirrored post or comment (site.forum_mirror_items), with the side it came FROM.
//   • Never an echo: the relay's own writes come from the bridge's Discord accounts, which the site
//     never reads as its own (`isGhost`), and an item that came from one side is never sent back to
//     it (edits and deletes included). The relay drops its own webhook's messages on Discord.
//   • Edits and deletes follow from the side a post came from. A removal by the OTHER side's
//     moderators stays on that side and is noted for mods ("stays on Discord" / "stays on the site").
//   • Moderation both ways: a site author banned on the site, or a Discord author banned on the site
//     (their linked identity or their bridge account), is not mirrored; every text passes the site's
//     word filter (blacklist.ts) before it is mirrored either way; a post removed on the site before
//     it was sent is never sent.
//   • Limits both ways (per author and per hour), so a flood on one side cannot flood the other.
//   • A failure is recorded with one of the fixed sentences below and shown to mods; a passing
//     failure is tried 5 times with growing waits, never forever; a refusal is not tried again; a
//     post whose answer was lost on the way to Discord is "unsure" and never sent twice.
//   • Task 78 — the mirror reads and writes exactly what the site's own composers write: a captioned
//     picture is one media event ↔ one Discord message with its file; a Discord message with several
//     files is the first file (captioned) and a bare media event per later file, each a real reply to
//     the first (site.forum_mirror_parts); emotes, replies and reactions (site.forum_mirror_reactions)
//     both ways. Each is sent only when the relay says it carries it (its status `features`): an older
//     relay gets today's shapes. Every rule above holds for each of them; reactions have their own
//     limits and budget, claimed after every other job of a pass.
import { discordComment, discordPost, sitePost, siteComment, siteEdit, filterText, webhookName, cleanTagMap, filterReadings, mediaOf, emotesOf, replyLine, cutTo, isUnicodeEmoji, type TagPair } from "./mirrorText.ts";
import { showsSomething, sanitizeDisplayName } from "../sanitize.ts";
import { filterForm } from "../blacklist.ts";
import { CANONICAL_STANDING } from "../canonicalStanding.generated.mjs";
import { ACCOUNT_CANONICALS_SQL, linkedMatrixIds, type LinkQuery } from "../canonicalIdentity.ts";
import { accountDeletedForSignIn } from "../deletedAccounts.ts";

export type Query = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;

/** `ghost`: the person's bridge account as the bridge records it; null = the bridge has none for them
 *  yet (so none can be banned); undefined = the relay could not say (the ban question has no answer). */
export type DiscordAuthor = { id: string; username: string; globalName: string | null; nick: string | null; bot: boolean; ghost?: string | null };
/** A file Discord sent with a message (task 78): what the site decides to carry from. */
export type DiscordFile = { id: string; filename: string; size: number; contentType: string | null; width: number | null; height: number | null; description: string | null; url: string };
/** A custom emoji a Discord message names. */
export type DiscordEmoji = { id: string; name: string; animated: boolean };
/** A reaction's emoji: a Unicode one, or a custom one. */
export type ReactionEmoji = { unicode: string } | DiscordEmoji;
/** What a message carries beside its words (task 78; an older relay sends none of these). */
type MessageExtras = { files?: DiscordFile[]; emoji?: DiscordEmoji[]; replyTo?: string };
export type RelayEvent = { seq: number; at?: number } & (
  | ({ kind: "post"; threadId: string; title: string; tags: string[]; author: DiscordAuthor; content: string; attachments: number } & MessageExtras)
  | ({ kind: "comment"; threadId: string; messageId: string; author: DiscordAuthor; content: string; attachments: number } & MessageExtras)
  | { kind: "react"; threadId: string; messageId: string; userId: string; emoji: ReactionEmoji; author: DiscordAuthor }
  | { kind: "unreact"; threadId: string; messageId: string; userId: string; emoji: ReactionEmoji }
  | { kind: "unreact-all"; threadId: string; messageId: string; emoji?: ReactionEmoji }
  | { kind: "edit"; threadId: string; messageId: string; content: string; attachments?: number }
  | { kind: "delete"; threadId: string; messageId: string }
  | { kind: "retitle"; threadId: string; title: string; tags: string[] }
  | { kind: "thread-delete"; threadId: string });
export type RelayAnswer =
  | { ok: true; threadId?: string; messageId?: string; eventId?: string; as?: string; whole?: boolean; gone?: boolean; webhookId?: string;
      /** Task 78: files carried and skipped by a send; a written message's later events (its files). */
      files?: number; skipped?: number; parts?: string[];
      /** The files a Matrix write carried (task 78, M1): each Discord file's address on the homeserver. */
      media?: CarriedFile[];
      /** A "reacted" read (task 78): whether the Discord person still has that reaction. */
      reacted?: boolean }
  | { ok: false; outcome: "refused" | "limited" | "unsure" | "unreachable"; words?: string;
      /** The relay's cause, where it has one: a refusal because the message cannot be proven the
       *  mirror's (notOurs); a lost send it cannot check (noRecord: its file lost · tooMany: too many
       *  posts went quiet since the send to search back to it). */
      why?: "notOurs" | "noRecord" | "tooMany" | "ambiguous" | "noEmoji" | "expired";
      /** A Matrix write that stopped half way (S3): what it wrote — kept at once by the site. */
      partial?: { eventId: string; as: string | null; parts: string[]; media: CarriedFile[] } };
/** A Discord file copied onto the homeserver: Discord's id for it, its address, its size. */
export type CarriedFile = { id: string; mxc: string; size: number };
export type RelayConfig = { channelId: string | null; guildId: string | null; roomId: string | null; hubId: string | null; on: boolean };
/** What a relay carries (task 78): an older one says none, and the site then sends none of it. */
export type RelayFeature = "files" | "emoji" | "reactions" | "replies" | "mediaDelete";
export type RelayLimits = { fileMax: number; filesMax: number; types: string[];
  /** The longest the relay holds a send before it hands it to Discord, after the site asked
   *  (forum.js siteWaitMs): stated by a relay that keeps the bound LOST_TWIN_S counts on (task 113a). */
  siteWaitMs?: number };
export type RelayStatus = { config: (RelayConfig & { since?: number | null }) | null; gateway: { state: string; words: string }; head: number; lastEventAt: number | null;
  features?: RelayFeature[]; limits?: RelayLimits | null; emojiTable?: string | null; janitor?: JanitorView | null };
/** One outcome count per kind of the media janitor's answers (install/ooye/janitor.js). */
export type JanitorCounts = Record<"deleted" | "gone" | "notOurs" | "limited" | "notAllowed" | "unsupported" | "unreachable" | "off", number>;
/** The bridge's media janitor, as its relay reports it: ready (a token and an inside address), whether
 *  its idea of the bridge's accounts is the bridge's own (`matches`), why its accounts file was
 *  refused, its hourly cap and when that was last hit, and its outcomes of the last hour and day. */
export type JanitorView = { ready: boolean; matches: boolean; accountsProblem: string | null; cap: number | null; capHitAt: number | null; hour: JanitorCounts; day: JanitorCounts };
export type ForumChannel = { id: string; name: string; tags: { id: string; name: string }[] };
/** The bridge's relay, as the site reaches it (mirrorDoor.ts). null = no answer. */
export type MirrorTransport = {
  status(): Promise<RelayStatus | null>;
  configure(c: RelayConfig): Promise<boolean>;
  /** `last`: the page's highest seq as the relay sent it — the cursor moves there even past events
   *  the door could not read (`skipped` of them), so no run of them is ever a wall (B2). */
  events(after: number): Promise<{ head: number; gap?: boolean; last?: number; skipped?: number; events: RelayEvent[] } | null>;
  discord(op: Record<string, unknown>): Promise<RelayAnswer>;
  matrix(op: Record<string, unknown>): Promise<RelayAnswer>;
  channels(guildId: string): Promise<ForumChannel[] | null>;
  /** The removal of a file the bridge copied from Discord, done BY THE BRIDGE beside the homeserver
   *  (the lead's decision): the site names the file and the event its own record ties it to; the
   *  bridge checks its own record, the event and the homeserver's uploader, then deletes. */
  mediaDelete?(op: { key: string; mxc: string; eventId: string; at: number }): Promise<MediaOutcome>;
};
export type MediaOutcome = "deleted" | "gone" | "notOurs" | "unsupported" | "notAllowed" | "unreachable" | "refused" | "off" | "limited" | "notOffered";
export type RoomEvent = { event_id: string; sender: string; type: string; origin_server_ts: number; content: Record<string, unknown>; redacts?: string };
/** The forum room, as the site's reader account reads it (mirrorRoom.ts). */
export type RoomReader = {
  /** A position at the room's newest event (reading on from it gives only what comes after). */
  head(roomId: string): Promise<string | null>;
  since(roomId: string, from: string): Promise<{ next: string; events: RoomEvent[] } | null>;
  member(roomId: string, userId: string): Promise<{ name: string | null; avatar: string | null } | null>;
  /** Did the homeserver APPLY a removal of this event (it only does for its author or someone with
   *  the room's power to remove)? null = could not tell. */
  redacted(roomId: string, eventId: string): Promise<boolean | null>;
};
export type MirrorDeps = {
  query: Query;
  transport: MirrorTransport;
  room: RoomReader;
  /** Is this Matrix account one of the Discord bridge's (discordSender.ts)? Never mirrored out. */
  isGhost: (userId: string) => boolean;
  /** The site's word filter (blacklist.ts classify): "allow" mirrors, "hold" and "block" do not. */
  verdict: (text: string) => "allow" | "hold" | "block";
  /** The address Discord fetches a site author's picture from — the site's own, never another — or null. */
  face: (matrixId: string) => Promise<string | null>;
  /** Is cross-posting locked by the raid switch (lockdown.ts isCrosspostLocked, fails closed)? */
  locked: () => Promise<boolean>;
  /** One transaction on one connection (the record-and-check after a send runs under the author's
   *  lock, the same lock the account deletion's erase takes). */
  tx: <T>(fn: (q: Query) => Promise<T>) => Promise<T>;
  hubRoomId: () => Promise<string | null>;
  /** The operator's alert (stream-api /ops/notify): keys and counts only, never a person or a file. */
  notify?: (key: string, title: string, message: string) => void;
  now?: () => number;
  log?: Pick<Console, "log" | "warn">;
};

/** Why something was not mirrored: the ONLY words a mod sees. */
export const REASONS = {
  filtered: "The word filter stopped it.",
  filteredEdit: "The word filter stopped the edit; the other side keeps the earlier words.",
  tooDeep: "Links nested more than 16 deep: not ordinary text, so the word filter stopped it.",
  tooLong: "Longer than the word filter reads (8,000 characters): stopped, never read in part.",
  banned: "Its author is banned on the site.",
  deleted: "Its author deleted their account.",
  limited: "Too many at once: the mirror's limit stopped it.",
  refusedDiscord: "Discord refused it.",
  refusedSite: "The site's server refused it.",
  unsure: "The bridge lost touch with Discord while sending it: it may or may not be on Discord. It is not sent again.",
  tries: "Not mirrored after 5 tries: the bridge could not be reached.",
  removedFirst: "Removed before it was sent.",
  stays: { discord: "Removed on the site; it stays on Discord.", site: "Removed on Discord; it stays on the site." },
  noPost: "Its post is not mirrored.",
  switchedOff: "The mirror was switched off, or paired again, before it was sent.",
  retitle: "Discord did not take the new title or tags (the bot needs Manage Threads).",
  held: "Held for more than a day by a lockdown or a moderator's pause: not mirrored.",
  queueFull: "Dropped: too many were waiting for the mirror's hourly limit.",
  lostRecord: "A deleted account's post may still be on Discord: the bridge lost its record of that send, so it cannot be checked. Look for it on Discord and remove it by hand.",
  refusedRemoval: "Discord refused to remove a deleted account's copy: an admin must fix the bot's permissions (it is tried again every 6 hours).",
  unprovable: "A deleted account's copy on Discord can no longer be proven the mirror's (the bridge lost its record, or the webhook that wrote it was deleted, or it is in a forum paired before), so the bridge will not remove it. Remove it by hand on Discord.",
  searchTooLong: "A deleted account's post may still be on Discord: too many posts went quiet since it was sent for the bridge to search back to it. Look for it on Discord and remove it by hand (it is searched again every 6 hours).",
  ambiguousCopy: "A deleted account's post may still be on Discord: more than one message with its words was found since it was sent, and the bridge cannot tell which is the copy, so it removes neither. Look for it on Discord and remove it by hand.",
  removedByHand: "Removed by hand on Discord by an admin.",
  superseded: "A newer edit replaced it before it was sent.",
  nothingToShow: "Nothing in it shows (only characters that cannot be seen): not mirrored.",
  unknownAuthor: "The bridge could not say which account this Discord person has here, so the site could not check for a ban. Not mirrored.",
  noDiscordEmoji: "A reaction with an emoji the other side does not have (a site emote the Discord server lacks, or a Discord emoji whose picture the bridge could not get): not mirrored.",
  fileSkipped: "Mirrored, but some of its files were not carried (too big, a kind the mirror does not carry, past the hour's file allowance, or files from Discord are switched off): the copy names them.",
  expired: "Held longer than the bridge keeps a Discord message (more than a day): not mirrored.",
  mediaNoRecord: "A file listed for removal is not one the mirror's own records say it copied for a message it made: it was not deleted. An admin can check it by hand.",
  mediaReferenced: "A file listed for removal is also used elsewhere on the site (a picture, a banner, an emote): it was not deleted.",
  mediaNotBridge: "The Discord bridge would not delete a file listed for removal: its own record, the message or the homeserver did not agree it is the mirror's copy. It was not deleted; an admin can check it by hand.",
  mediaNotOffered: "Files copied from Discord cannot be deleted yet: the Discord bridge does not offer it (an older bridge, or its media janitor is not set up). They wait here, listed, until it does.",
  mediaLimited: "More files copied from Discord were asked to be deleted within an hour than the Discord bridge's media janitor allows: these wait, and are tried again in 15 minutes.",
  mediaUnsupported: "The homeserver is too old to say who uploaded a file, so the Discord bridge will not delete it. An admin can delete it by hand.",
  mediaUnreachable: "The Discord bridge could not be reached to delete a file copied from Discord, after 20 tries: it is listed for an admin to delete by hand.",
  mediaNotAllowed: "A file copied from Discord is still on the homeserver after its message was removed: the homeserver refused the Discord bridge's media janitor (its token). It is tried again in 5 minutes.",
} as const;

/** The causes of an account deletion's removal that only an admin can end (by fixing the bot, or by
 *  removing the copy by hand and ticking it off on the card). */
export const ADMIN_REMOVAL_REASONS = [REASONS.refusedRemoval, REASONS.unprovable, REASONS.lostRecord, REASONS.searchTooLong, REASONS.ambiguousCopy] as const;

/** The most text the word filter reads for one post, comment or edit (Discord allows 4,000 with
 *  Nitro, a title 100; the site's copy is cut to 2,000): anything longer is stopped. */
const FILTER_MAX = 8000;

/** @test-only exported so the retry test counts to it; finish() is its reader */
export const MAX_TRIES = 5;
const BACKOFF_S = [30, 120, 600, 1800, 7200];
const LEASE_S = 120;
const BATCH = 20;
const KEEP_DAYS = 30;
const HOLD_S = 60;
const HOLD_MAX_MS = 24 * 3_600_000;
/** Jobs waiting for the hourly limit, per direction; past it the newest are dropped (and listed). */
const QUEUE_MAX = 300;
/** Reactions (task 78): their own queue bound and their own share of a pass, claimed last. */
const REACT_QUEUE_MAX = 500;
const REACT_BATCH = 20;
/** What a finished job keeps: ids and the author's id, never text or names. */
const KEEP_KEYS = ["eventId", "redacts", "target", "root", "sender", "author", "authorId", "threadId", "messageId", "as", "erase", "kind", "whole", "seq", "unsureKey", "userId", "rk"];
/** Out-name and in-name when the person's own name does not pass the word filter. */
const SITE_FALLBACK = "Site member";
/** [per hour for everyone, per author per 10 minutes]
 *  @test-only exported so the flood test counts to it; overLimit() is its reader */
export const LIMITS = {
  out: { post: [30, 5], comment: [300, 30], react: [600, 60] },
  in: { post: [30, 5], comment: [200, 20], react: [600, 60] },
} as const;
type Limited = "post" | "comment" | "react";

type Cfg = {
  enabled: boolean; guildId: string | null; channelId: string | null; roomRowId: number | null; tagMap: TagPair[];
  outCursor: string | null; inCursor: number; pairedAt: number | null; roomId: string | null; usable: boolean; why: string | null; paused: boolean;
  /** Files from Discord (task 78, M2/M3): copied at all, and the bytes an hour in total and per author. */
  carryFiles: boolean; bytesHour: number; bytesAuthorHour: number;
};
type Job = { id: number; direction: "out" | "in"; op: string; source_key: string; payload: Record<string, unknown>; tries: number; created_at: Date };
type Item = { id: number; kind: "post" | "comment"; origin: "site" | "discord"; post_id: number | null; matrix_event_id: string; discord_thread_id: string; discord_message_id: string; discord_webhook_id?: string | null; content: Record<string, unknown> | null; removed_at: Date | null };
type Result =
  | { state: "done"; reason?: string }
  | { state: "retry"; reason?: string }
  | { state: "hold"; reason?: string }
  | { state: "skipped" | "filtered" | "banned" | "limited" | "refused" | "unsure"; reason?: string | null;
      /** A send the relay holds a record of (the gate's deleted-author branch): it may have landed. */
      sent?: true };

const CONFIG_SQL = `
  SELECT m.enabled, m.discord_guild_id, m.discord_channel_id, m.room_row_id, m.tag_map, m.out_cursor, m.in_cursor, m.paired_at, m.paused_at,
         m.carry_discord_files, m.discord_bytes_hour, m.discord_bytes_author_hour,
         r.matrix_room_id, r.kind, r.see_rule, r.post_rule, r.archived, r.encrypted
    FROM site.forum_mirror m LEFT JOIN site.community_rooms r ON r.id = m.room_row_id WHERE m.id = 1`;

/** A forum the mirror may pair with: one everyone can see and post in (the reconciler then never
 *  removes anyone from it, the bridge's accounts included), unencrypted, made, not archived. */
export function pairable(r: { kind?: unknown; see_rule?: unknown; post_rule?: unknown; archived?: unknown; encrypted?: unknown; matrix_room_id?: unknown }): string | null {
  if (r.kind !== "forum") return "That room is not a forum.";
  if (r.see_rule !== "everyone" || r.post_rule !== "everyone") return "Only a forum everyone can see and post in can be mirrored.";
  if (r.encrypted === true) return "An encrypted forum cannot be mirrored.";
  if (r.archived === true) return "That forum is archived.";
  if (typeof r.matrix_room_id !== "string" || !r.matrix_room_id) return "That forum is not made yet.";
  return null;
}

const SITE_BANNED_SQL = `
  SELECT (EXISTS (SELECT 1 FROM site.bans WHERE matrix_id = $1 AND (expires_at IS NULL OR expires_at > now()))
       OR EXISTS (SELECT 1 FROM (${CANONICAL_STANDING}) s WHERE s.target_id IN (SELECT canonical FROM ${ACCOUNT_CANONICALS_SQL}))) AS banned`;
// A Discord person's site identities: their chat identity (stream.links, platform discord), the site
// accounts linked to it (canonicalIdentity.ts linkedMatrixIds, the one reader of both link tables),
// and their bridge account(s) — the one the bridge names now and any the mirror wrote as before.
const DISCORD_CANONICALS_SQL = `SELECT canonical FROM stream.links WHERE platform = 'discord' AND platform_id = $1`;
// The site person a Discord id IS (ADR 0158): their Discord link (site.accounts provider 'discord',
// proved by Discord's own sign-in — Link Discord or a sign-in through Discord), or the deleted account
// a live restriction on that id still names. stream.links holds no Discord ids (its few 'discord' rows
// are names from before the in-house ingest), so without this a linked person's site ban never
// reached their Discord posts.
const DISCORD_PERSON_SQL = `SELECT matrix_id FROM site.accounts WHERE provider = 'discord' AND provider_account_id = $1
  UNION SELECT matrix_id FROM stream.erased_restrictions
   WHERE platform = 'discord' AND platform_id = $1 AND (expires_at IS NULL OR expires_at > now())`;
const STANDING_BANNED_SQL = `SELECT EXISTS (SELECT 1 FROM (${CANONICAL_STANDING}) s WHERE s.target_id = ANY($1::text[])) AS banned`;
const ACCOUNTS_BANNED_SQL = `SELECT EXISTS (SELECT 1 FROM site.bans WHERE matrix_id = ANY($1::text[]) AND (expires_at IS NULL OR expires_at > now())) AS banned`;
const WROTE_AS_SQL = `SELECT DISTINCT payload->>'as' AS mxid FROM site.forum_mirror_jobs WHERE direction = 'in' AND payload->>'authorId' = $1 AND payload->>'as' IS NOT NULL`;
/** The account deletion's two steps for the mirror (accountDeletion.ts runs them in its erase, and
 *  the mirror runs them again for a copy it lands after the erase): a removal of every copy it
 *  published for that account, then the account's words and name off its records. */
export const ERASE_REMOVALS_SQL = `INSERT INTO site.forum_mirror_jobs (direction, op, source_key, payload)
  SELECT 'out', 'delete', 'erase:' || i.matrix_event_id, jsonb_build_object('redacts', i.matrix_event_id, 'erase', true)
    FROM site.forum_mirror_items i
   WHERE i.origin = 'site' AND i.removed_at IS NULL AND i.content->>'author' = $1
  ON CONFLICT (direction, source_key) DO NOTHING`;
/** A job whose outcome on Discord the site does not know (couldHaveLanded's table below, read after an
 *  attempt): its answer was lost (`unsure`) or never came (`failed`), or it was tried and is waiting or
 *  stopped since (`tries > 0`). The ONE condition the account deletion's
 *  search (ERASE_UNSURE_SQL) and the prune's keep rule (SEARCH_KEPT) read, and v198's
 *  forum_mirror_jobs_may_have_landed_idx is built on (with the direction and the ops), word for word. */
const UNANSWERED = (x: string) => `${x}.state <> 'done' AND ${x}.state <> 'refused' AND (${x}.state IN ('unsure', 'failed') OR ${x}.tries > 0)`;
/** An out post or comment the account deletion looks for on Discord: unanswered and finished (a waiting
 *  one is looked for by its own next try: the gate finds its author deleted and asks the relay). */
const SEARCHED_SEND = (x: string) => `${x}.direction = 'out' AND ${x}.op IN ('post', 'comment') AND ${UNANSWERED(x)} AND ${x}.state <> 'waiting'`;
/** The record of a copy (record() below) takes the jobs table's write lock before it writes the item:
 *  the order the account deletion and v198 take them (jobs, then items), so none of them can wait on
 *  another in the other order (a deadlock). ROW EXCLUSIVE is the lock its later write to the jobs
 *  takes anyway, and it waits for v198's SHARE ROW EXCLUSIVE.
 *  @test-only exported so the test against an open v198 runs the same statement; record() is its reader */
export const RECORD_LOCK_SQL = `LOCK TABLE site.forum_mirror_jobs IN ROW EXCLUSIVE MODE`;
/** The lock the erase and the mirror's record-and-check share, per author (a transaction lock). */
export const AUTHOR_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('forum-mirror-author:' || $1, 0))`;
/** A send to Discord the site has no copy recorded for, though it may have landed (SEARCHED_SEND: its
 *  answer was lost, its tries ran out, or it was stopped after an attempt): at the erase each one is
 *  queued too, and the relay is asked what it has for it. Whatever state the site's row is in, the
 *  relay's answer may come from its search by what was sent (it keeps a LOST send for the key when its
 *  own Discord call timed out, also while the site's call to it timed out and the site wrote
 *  "unreachable"), and a fit may be someone else's: every found answer is twin-checked (outDelete). */
const eraseUnsure = (whose: string) => `INSERT INTO site.forum_mirror_jobs (direction, op, source_key, payload)
  SELECT 'out', 'delete', 'erase-unsure:' || j.source_key,
         jsonb_build_object('erase', true, 'unsureKey', j.source_key, 'redacts', j.payload->>'eventId', 'root', j.payload->>'root',
           -- What the twin check needs, kept on the erase itself (the send's own row may be pruned):
           -- its kind, its author (not under 'author': the deletion blanks jobs found by that key),
           -- and its life: from its first job to its end (the relay's one kept attempt is in it).
           'op', j.op, 'twinAuthor', j.payload->>'author', 'firstAt', j.created_at, 'sentAt', COALESCE(j.done_at, j.created_at))
    FROM site.forum_mirror_jobs j
   WHERE ${SEARCHED_SEND("j")} AND ${whose}
  ON CONFLICT (direction, source_key) DO NOTHING`;
export const ERASE_UNSURE_SQL = eraseUnsure("j.payload->>'author' = $1");
/** The one-time catch-up (task 113a round 2): an account deleted before failed and stopped sends were
 *  searched (only lost ones were) left those sends with no search, to be pruned. The mirror's first
 *  pass in each process queues it for every such send. Idempotent, and has nothing to do once done:
 *  each search's key is unique (a repeat adds nothing), every deletion since queues its own in its
 *  own transaction (and a send ending after it, ended()), and a send whose search finished is pruned
 *  in the same statement as, or before, that search — so no send of a deleted author is ever without
 *  one after the first run. On an install with nothing to do it inserts nothing (one read of the
 *  partial index v198 builds for UNANSWERED). */
const ERASE_UNSURE_EARLIER_SQL = eraseUnsure(`NOT EXISTS (SELECT 1 FROM site.forum_mirror_jobs e WHERE e.direction = 'out' AND e.source_key = 'erase-unsure:' || j.source_key)
     AND EXISTS (SELECT 1 FROM site.users a WHERE a.matrix_id = j.payload->>'author' AND a.deleted_at IS NOT NULL)`);
/** couldHaveLanded(o): the site cannot PROVE this out-send did not land on Discord — the ONE
 *  rule for "a possible twin" (the review of 2316e833). A copy can exist without a record only if
 *  a send call may have reached Discord; every terminal state, as finish() and the gate write it:
 *
 *  | state                                 | written when                                              | could have landed? |
 *  |---------------------------------------|-----------------------------------------------------------|--------------------|
 *  | waiting                               | not yet tried, held, or retrying after an earlier attempt  | YES                |
 *  | unsure                                | the relay's answer to the send was lost                    | YES                |
 *  | failed                                | retries ran out (no answer, a 5xx, a thrown error) — never  | YES                |
 *  |                                       | a refusal (a refusal ends as `refused` at once)            |                    |
 *  | filtered · banned · limited · skipped | the gate stopped it — on a retry, after an earlier attempt  | YES                |
 *  | done, copy NOT recorded               | an answer without a recorded copy                          | YES                |
 *  | done, copy recorded                   | the copy is in forum_mirror_items (W1 catches a fit of it)  | no                 |
 *  | refused                               | Discord (or the relay before any call) refused: the relay   | no                 |
 *  |                                       | keeps a create's FIRST answer per key, so an earlier attempt|                    |
 *  |                                       | that landed would have answered ok, never refused           |                    |
 *
 *  No state lumps a refusal with an uncertain outcome, so no new distinction needs recording. */
const COULD_HAVE_LANDED = (o: string) => `NOT (${o}.state = 'refused'
      OR (${o}.state = 'done' AND EXISTS (SELECT 1 FROM site.forum_mirror_items i WHERE i.matrix_event_id = ${o}.payload->>'eventId')))`;
/** Another author's send that could have made the copy found for this one — matched against the
 *  ERASE's own facts ($1 op, $2 the send's key, $3 its author, $4 its post, $5 and $6 the first and
 *  last moment of its life, $7 the margin), never the send's row (which may be gone): of the same
 *  kind, to the same post (comments) or forum (posts), couldHaveLanded, and alive (read → finished,
 *  or still open) at some point within LOST_TWIN_S of this one's life (the relay's kept attempt can
 *  be any of its tries). No locks: a send that could have landed in this (past)
 *  window already has its row, and that row reaches "done" only after its item is recorded — so
 *  this check, run BEFORE the recorded-copy check (W1), sees it either as a possible twin or as a
 *  recorded copy (which W1 then catches). */
/** THE twin match, as SQL over job row `o`, against a lost send's facts — ONE definition, used by
 *  the twin check (the erase's own facts) and by the prune (each surviving lost row's facts, so a
 *  possible twin is never pruned while the lost send it could be a twin of survives). */
const TWIN_OF = (o: string, f: { op: string; key: string; author: string; root: string; from: string; to: string; secs: string }) => `${o}.direction = 'out' AND ${o}.op = ${f.op} AND ${o}.source_key <> ${f.key}
     AND COALESCE(${o}.payload->>'author', '') <> ${f.author}
     AND (${f.op} = 'post' OR ${o}.payload->>'root' = ${f.root})
     AND ${COULD_HAVE_LANDED(o)}
     AND ${o}.created_at <= GREATEST(${f.from}, ${f.to}) + make_interval(secs => ${f.secs})
     AND COALESCE(${o}.done_at, 'infinity'::timestamptz) >= LEAST(${f.from}, ${f.to}) - make_interval(secs => ${f.secs})`;
/** A send the deletion would look for (`x`, SEARCHED_SEND) the prune must keep, because an erase may
 *  still need it — and the privacy policy's check counts it meanwhile (task 113a: a failed send pruned
 *  after 30 days read as nothing on Discord once copying was switched off): its own erase is waiting,
 *  or none was ever queued and its author still has an account (deleting one queues the erase in the
 *  same transaction; a finished erase ages out by itself). The prune keeps these, and every possible
 *  twin of a LOST one (TWIN_OF: only a search by what was sent can find another person's copy). */
const SEARCH_KEPT = (x: string) => `(${SEARCHED_SEND(x)} AND (
       EXISTS (SELECT 1 FROM site.forum_mirror_jobs e WHERE e.direction = 'out' AND e.source_key = 'erase-unsure:' || ${x}.source_key AND e.state = 'waiting')
    OR (NOT EXISTS (SELECT 1 FROM site.forum_mirror_jobs e WHERE e.direction = 'out' AND e.source_key = 'erase-unsure:' || ${x}.source_key)
        AND EXISTS (SELECT 1 FROM site.users a WHERE a.matrix_id = ${x}.payload->>'author' AND a.deleted_at IS NULL))))`;
const LOST_TWIN_SQL = `SELECT 1 FROM site.forum_mirror_jobs o
   WHERE ${TWIN_OF("o", { op: "$1::text", key: "$2::text", author: "$3::text", root: "$4::text", from: "$5::timestamptz", to: "$6::timestamptz", secs: "$7" })}
   LIMIT 1`;
/** A send the deletion may still look for on Discord, whose possible twins the prune must keep: one
 *  it will search (SEARCH_KEPT), or one still out (its own next try asks the relay: the gate's
 *  deleted-author branch). */
const TWIN_GUARDED = (u: string) => `(${SEARCH_KEPT(u)} OR (${u}.direction = 'out' AND ${u}.op IN ('post', 'comment') AND ${u}.state = 'waiting'))`;
/** How near two sends' lives (first job to end) must come for one to have made the other's copy,
 *  from the relay's own bounds (install/ooye/forum.js): it hands a send to Discord at most
 *  siteWaitMs (60 s) after the site asked; its call's deadline is 15 s REST plus four 8 MB files at
 *  256 KiB/s (143 s), twice at most with a 5 s slow-down between (291 s); its search fits a message
 *  from 30 s before the call to 2 × that deadline + 30 s (316 s) after it. So a fit can be up to
 *  376 s past the end of this send's life (and 30 s before its start), and another send's copy can
 *  land up to about 351 s past the end of its own: 600 s on either side holds both, with about 219 s for the two
 *  machines' clocks. install/forum-twin-window.test.mjs computes this from the relay's own values and
 *  fails when it leaves less than 120 s. */
const LOST_TWIN_S = 600;
/** The relay's wait LOST_TWIN_S is derived from: a relay stating none, or a longer one, is never
 *  believed about a copy it found (an older relay could hand a send to Discord far later). */
const RELAY_SITE_WAIT_MS = 60_000;
/** Does this relay keep the bound the twin window counts on (it states its wait for the site, no
 *  longer than RELAY_SITE_WAIT_MS)? The ONE rule: the deletion's check (twinOrRecorded) and the
 *  admin card's "Bridge update needed" (mirrorAdmin.ts) read it. */
export function relayKeepsItsWait(limits: RelayLimits | null | undefined): boolean {
  const wait = limits?.siteWaitMs;
  return typeof wait === "number" && wait <= RELAY_SITE_WAIT_MS;
}
/** Every site column that can hold a file's address and is checked before the mirror deletes one
 *  (fact 3 of the delete rule: purgeMedia below; fact 2 is the bridge's, install/ooye/forum.js mediaDelete): a file used in any of them is never deleted. The
 *  completeness test (mirror.db.test.ts) fails on a new such column until it is placed.
 *  @test-only exported so the completeness test holds the list to the schema; REFERENCED_SQL is its reader */
export const MEDIA_REFERENCE_COLUMNS = ["badges.image_url", "community_rooms.avatar_mxc", "community_spaces.avatar_mxc", "community_spaces.banner_mxc",
  "rss_items.image_url", "user_emotes.emotes", "users.avatar_url", "users.banner_mxc"] as const;
const REFERENCED_SQL = `SELECT ${MEDIA_REFERENCE_COLUMNS.map((c) => {
  const [t, col] = c.split(".");
  return `EXISTS (SELECT 1 FROM site.${t} WHERE position($1 in ${col}::text) > 0)`;
}).join("\n  OR ")} AS used`;
export const ERASE_ITEMS_SQL = `UPDATE site.forum_mirror_items SET content = NULL WHERE origin = 'site' AND content->>'author' = $1`;
/** Their reactions the mirror carried to Discord (task 78): a removal of each is queued (the bot's
 *  reaction goes when no other site reactor of that emoji is left); accountDeletion.ts then takes
 *  their id off the rows. */
export const ERASE_REACTIONS_SQL = `INSERT INTO site.forum_mirror_jobs (direction, op, source_key, payload)
  SELECT 'out', 'unreact', 'erase:' || r.site_event_id, jsonb_build_object('redacts', r.site_event_id, 'erase', true)
    FROM site.forum_mirror_reactions r
   WHERE r.direction = 'out' AND r.removed_at IS NULL AND r.sender_matrix_id = $1
  ON CONFLICT (direction, source_key) DO NOTHING`;
/** Their jobs lose their words but are NOT deleted: one may be a send that reached Discord before a
 *  restart; its next try finds the author deleted, asks the relay what it sent, and removes it. */
export const ERASE_JOBS_SQL = `UPDATE site.forum_mirror_jobs
    SET payload = (SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(payload) AS e(k, v)
                    WHERE k IN ('eventId', 'redacts', 'target', 'root', 'sender', 'author', 'emojiKey'))
  WHERE direction = 'out' AND payload->>'author' = $1`;
const ITEM_COLS = "id, kind, origin, post_id, matrix_event_id, discord_thread_id, discord_message_id, discord_webhook_id, content, removed_at";

/** A reaction's emoji as one key: a Unicode emoji itself; `n:<name>` a site emote, or a site tap on
 *  a Discord emoji's pile (the Discord server's emoji of that name stands for it, as the bridge
 *  does); `c:<id>:<name>` a Discord custom emoji. → null: nothing the other side can show. */
function outEmojiKey(key: string, content: Record<string, unknown>): string | null {
  if (isUnicodeEmoji(key)) return key;
  // The site's composer: an emote keys on ":name:"; a tap on a Discord emoji's pile keys on its mxc
  // and repeats ":name:" in com.beeper.reaction.shortcode (useRoomActions.ts).
  const code = key.startsWith("mxc://") ? content["com.beeper.reaction.shortcode"] ?? content.shortcode : key;
  const name = typeof code === "string" ? /^:([A-Za-z0-9_]{1,32}):$/.exec(code)?.[1] : undefined;
  return name ? `n:${name.toLowerCase()}` : null;
}
const inEmojiKey = (e: ReactionEmoji) => ("unicode" in e ? e.unicode : `c:${e.id}:${e.name}`);
const emojiForRelay = (k: string): ReactionEmoji | { name: string } => {
  if (k.startsWith("n:")) return { name: k.slice(2) };
  const c = /^c:(\d{17,20}):([A-Za-z0-9_]{1,32})$/.exec(k);
  return c ? { id: c[1]!, name: c[2]!, animated: false } : { unicode: k };
};
const emojiWords = (k: string) => (k.startsWith("n:") ? `:${k.slice(2)}:` : k.startsWith("c:") ? `:${k.split(":")[2] ?? ""}:` : k);

const snowTime = (id: string) => Number((BigInt(id) >> BigInt(22)) + BigInt(1420070400000));

export function createForumMirror(d: MirrorDeps) {
  const now = d.now ?? Date.now;
  const log = d.log ?? console;
  const q = d.query;
  const iso = (ms: number) => new Date(ms).toISOString();
  let running: Promise<unknown> | null = null;
  /** The one-time catch-up of searches for accounts deleted before this release (ERASE_UNSURE_EARLIER_SQL) ran in this process. */
  let caughtUp = false;
  /** What the relay says it carries (task 78), read each pass: none until it says so (an older relay,
   *  or one that did not answer), and then the site sends today's shapes only. */
  // `known`: this pass read the relay's status. Unknown (the read failed) is NOT "an older relay":
  // a send that depends on what the relay carries waits for the next pass (S2).
  let relay: { known: boolean; features: Set<RelayFeature>; limits: RelayLimits | null } = { known: false, features: new Set(), limits: null };
  const can = (f: RelayFeature) => relay.features.has(f);
  const UNKNOWN: Result = { state: "retry" };

  async function config(): Promise<Cfg> {
    const r = (await q(CONFIG_SQL)).rows[0];
    if (!r) return { enabled: false, guildId: null, channelId: null, roomRowId: null, tagMap: [], outCursor: null, inCursor: 0, pairedAt: null, roomId: null, usable: false, why: "not set up", paused: false, carryFiles: false, bytesHour: 0, bytesAuthorHour: 0 };
    const roomProblem = r.room_row_id == null ? "No forum is picked." : pairable(r);
    const cfg: Cfg = {
      enabled: r.enabled === true, guildId: (r.discord_guild_id as string) ?? null, channelId: (r.discord_channel_id as string) ?? null,
      roomRowId: (r.room_row_id as number) ?? null, tagMap: cleanTagMap(r.tag_map), outCursor: (r.out_cursor as string) ?? null,
      inCursor: Number(r.in_cursor ?? 0), pairedAt: r.paired_at ? new Date(r.paired_at as string).getTime() : null,
      roomId: (r.matrix_room_id as string) ?? null, usable: false, why: null, paused: r.paused_at != null,
      carryFiles: r.carry_discord_files !== false, bytesHour: Number(r.discord_bytes_hour ?? 0), bytesAuthorHour: Number(r.discord_bytes_author_hour ?? 0),
    };
    cfg.why = !cfg.channelId || !cfg.guildId ? "No Discord forum is picked." : roomProblem;
    cfg.usable = cfg.enabled && !cfg.why && cfg.pairedAt !== null;
    return cfg;
  }

  /** The newest media-janitor cap hit the site has seen (0: none yet). */
  let janitorCapSeen = 0;
  /** The relay holds what the site says, every pass while on: a restarted or reset relay is set again. */
  async function syncRelay(cfg: Cfg): Promise<void> {
    relay = { known: false, features: new Set(), limits: null };
    const st = await d.transport.status();
    if (!st) return;
    relay = { known: true, features: new Set(st.features ?? []), limits: st.limits ?? null };
    // The media janitor's cap was hit since the site last saw it: the operator is told (once per hit;
    // a removal that skipped the relay is otherwise seen by nobody but the janitor's own log).
    const hit = st.janitor?.capHitAt ?? null;
    if (hit !== null && hit > janitorCapSeen) {
      if (janitorCapSeen > 0 || now() - hit < 3_600_000) {
        d.notify?.("forum.media-cap", "Forum mirror: the media janitor's cap was hit",
          `More than ${st.janitor?.cap ?? "its cap of"} removals of copied files were asked within an hour; the rest wait. Admin Panel > Community > Discord, Forum.`);
      }
      janitorCapSeen = hit;
    }
    const want: RelayConfig = { channelId: cfg.channelId, guildId: cfg.guildId, roomId: cfg.roomId, hubId: await d.hubRoomId(), on: true };
    const have = st.config;
    const same = !!have && have.on && have.channelId === want.channelId && have.roomId === want.roomId && have.guildId === want.guildId && have.hubId === want.hubId;
    if (!same) await d.transport.configure(want);
  }

  async function addJob(direction: "out" | "in", op: string, key: string, payload: Record<string, unknown>) {
    try {
      await q(`INSERT INTO site.forum_mirror_jobs (direction, op, source_key, payload, next_at, created_at) VALUES ($1, $2, $3, $4::jsonb, $5::timestamptz, $5::timestamptz)
               ON CONFLICT (direction, source_key) DO NOTHING`, [direction, op, key.slice(0, 300), JSON.stringify(payload), iso(now())]);
    } catch (e) {
      // A job the database refuses for GOOD (its check: a kind this schema does not know — a new
      // site before its migration) is skipped, so the rest of the read goes on; any other error
      // stops the pass (the cursor stays, the next pass reads it again).
      if ((e as { code?: unknown }).code !== "23514") throw e;
      log.warn(`[forum-mirror] the database refused a ${direction} ${op} job for good (is the migration applied?): skipped`);
      return;
    }
    // Only the newest words matter: a newer edit of the same item by the same person replaces an
    // older one still waiting (so a hold never stacks up edits, and one account cannot fill the
    // queue by editing). Someone else's "edit" never replaces the author's.
    const field = direction === "out" && op === "edit" ? "target" : direction === "in" && op === "edit" ? "messageId" : direction === "in" && op === "retitle" ? "threadId" : null;
    if (field) {
      const by = direction === "out" ? String(payload.sender ?? "") : "";
      const gone = (await q(`UPDATE site.forum_mirror_jobs o SET state = 'skipped', reason = $5, done_at = $6::timestamptz
          WHERE o.direction = $1 AND o.op = $2 AND o.state = 'waiting' AND o.payload->>'${field}' = $3 AND COALESCE(o.payload->>'sender', '') = $4
            AND o.id < (SELECT n.id FROM site.forum_mirror_jobs n WHERE n.direction = $1 AND n.source_key = $7)
          RETURNING o.id`, [direction, op, String(payload[field] ?? ""), by, REASONS.superseded, iso(now()), key.slice(0, 300)])).rows;
      for (const r of gone) await strip(r.id as number);
    }
  }

  /** The site's side: what was posted, commented, edited or removed in the forum room since the last read. */
  async function readSite(cfg: Cfg) {
    if (!cfg.roomId) return;
    if (cfg.outCursor === null) {
      const head = await d.room.head(cfg.roomId);
      if (head) await q(`UPDATE site.forum_mirror SET out_cursor = $1 WHERE id = 1 AND out_cursor IS NULL AND paired_at = $2::timestamptz`, [head, iso(cfg.pairedAt!)]);
      return;
    }
    let from = cfg.outCursor;
    for (let page = 0; page < 3; page++) {
      const got = await d.room.since(cfg.roomId, from);
      if (!got) return;
      for (const ev of got.events) await siteEvent(cfg, ev);
      const moved = await q(`UPDATE site.forum_mirror SET out_cursor = $1 WHERE id = 1 AND out_cursor = $2`, [got.next, from]);
      if (!moved.rowCount || !got.events.length || got.next === from) return;
      from = got.next;
    }
  }

  async function siteEvent(cfg: Cfg, ev: RoomEvent) {
    if (!ev?.event_id || typeof ev.sender !== "string") return;
    // The bridge's accounts are Discord's side: what they wrote here is the mirror's own (or the bridge's).
    if (d.isGhost(ev.sender)) return;
    const author = ev.sender;
    if (ev.type === "m.room.redaction") {
      const redacts = (typeof ev.content?.redacts === "string" ? ev.content.redacts : ev.redacts) ?? null;
      // A reaction's removal (task 78) is its own kind of job, on the reactions' budget.
      const reaction = redacts ? (await q(`SELECT 1 FROM site.forum_mirror_jobs WHERE direction = 'out' AND op = 'react' AND payload->>'eventId' = $1
          UNION ALL SELECT 1 FROM site.forum_mirror_reactions WHERE direction = 'out' AND site_event_id = $1 LIMIT 1`, [redacts])).rows.length > 0 : false;
      if (redacts) await addJob("out", reaction ? "unreact" : "delete", `del:${ev.event_id}`, { eventId: ev.event_id, redacts, sender: author, author });
      return;
    }
    if (ev.type === "m.reaction") {
      const r = (ev.content ?? {})["m.relates_to"] as { rel_type?: string; event_id?: string; key?: string } | undefined;
      if (r?.rel_type === "m.annotation" && typeof r.event_id === "string" && typeof r.key === "string" && r.key.length <= 300) {
        const k = outEmojiKey(r.key, ev.content ?? {});
        await addJob("out", "react", `react:${ev.event_id}`, { eventId: ev.event_id, target: r.event_id, emojiKey: k, sender: author, author });
      }
      return;
    }
    if (ev.type !== "m.room.message") return;
    const c = ev.content ?? {};
    const rel = c["m.relates_to"] as { rel_type?: string; event_id?: string } | undefined;
    if (rel?.rel_type === "m.replace" && typeof rel.event_id === "string") {
      const fresh = c["m.new_content"];
      if (fresh && typeof fresh === "object") await addJob("out", "edit", `edit:${ev.event_id}`, { eventId: ev.event_id, target: rel.event_id, content: fresh, sender: author, author });
      return;
    }
    if (rel?.rel_type === "m.thread" && typeof rel.event_id === "string") {
      await addJob("out", "comment", `msg:${ev.event_id}`, { eventId: ev.event_id, root: rel.event_id, content: c, sender: author, author });
      return;
    }
    if (rel?.rel_type) return;
    await addJob("out", "post", `msg:${ev.event_id}`, { eventId: ev.event_id, content: c, sender: author, author });
  }

  /** Discord's side: what the relay saw in the forum since the last read. */
  async function readDiscord(cfg: Cfg) {
    let after = cfg.inCursor;
    for (let page = 0; page < 3; page++) {
      const got = await d.transport.events(after);
      if (!got) return;
      if (got.head < after) {
        // The relay starts its numbers again (its state was lost): read from its start.
        await q(`UPDATE site.forum_mirror SET in_cursor = 0 WHERE id = 1 AND in_cursor = $1`, [after]);
        log.warn("[forum-mirror] the bridge's relay started its event numbers again; reading from its start");
        return;
      }
      if (got.gap) log.warn("[forum-mirror] some Discord events were dropped by the relay before the site read them");
      // Events the door could not read are skipped, never a wall: the cursor moves past them (B2).
      if ((got.skipped ?? 0) > 0) log.warn(`[forum-mirror] skipped ${got.skipped} Discord event(s) the site could not read`);
      let last = Number.isInteger(got.last) && got.last! > after ? got.last! : after;
      for (const e of got.events) {
        if (!Number.isInteger(e.seq) || e.seq <= after) continue;
        await discordEvent(cfg, e);
        last = Math.max(last, e.seq);
      }
      if (last === after) return;
      const moved = await q(`UPDATE site.forum_mirror SET in_cursor = $1 WHERE id = 1 AND in_cursor = $2`, [last, after]);
      if (!moved.rowCount) return;
      after = last;
    }
  }

  async function discordEvent(cfg: Cfg, e: RelayEvent) {
    const sn = /^\d{17,20}$/;
    if (!sn.test(e.threadId ?? "")) return;
    if (cfg.pairedAt !== null && e.kind === "post" && snowTime(e.threadId) < cfg.pairedAt - 60_000) return;
    switch (e.kind) {
      case "post": return addJob("in", "post", `post:${e.threadId}`, { ...e, author: e.author, authorId: e.author?.id });
      case "comment": return sn.test(e.messageId) ? addJob("in", "comment", `msg:${e.messageId}`, { ...e, authorId: e.author?.id }) : undefined;
      case "edit": return sn.test(e.messageId) ? addJob("in", "edit", `edit:${e.messageId}:${e.seq}`, { ...e }) : undefined;
      case "delete": return sn.test(e.messageId) ? addJob("in", "delete", `del:${e.messageId}:${e.seq}`, { ...e }) : undefined;
      case "thread-delete": return addJob("in", "delete", `del:${e.threadId}:${e.seq}`, { kind: "delete", threadId: e.threadId, messageId: e.threadId, whole: true });
      case "retitle": return addJob("in", "retitle", `title:${e.threadId}:${e.seq}`, { ...e });
      case "react": case "unreact": case "unreact-all": {
        if (!sn.test(e.messageId)) return undefined;
        const emojiKey = e.emoji ? inEmojiKey(e.emoji) : null;
        const rk = `${e.messageId}:${e.kind === "unreact-all" ? "*" : e.userId}:${emojiKey ?? "*"}`;
        if (e.kind === "react") return addJob("in", "react", `react:${e.messageId}:${e.seq}`, { ...e, emojiKey, rk, authorId: e.userId });
        // A reaction taken back before the site wrote it (never tried): neither is sent.
        if (e.kind === "unreact") {
          const never = (await q(`UPDATE site.forum_mirror_jobs SET state = 'skipped', done_at = $2::timestamptz
              WHERE direction = 'in' AND op = 'react' AND state = 'waiting' AND tries = 0 AND payload->>'rk' = $1 RETURNING id`, [rk, iso(now())])).rows;
          for (const r of never) await strip(r.id as number);
          if (never.length) return undefined;
        }
        return addJob("in", "unreact", `unreact:${e.messageId}:${e.seq}`, { kind: e.kind, threadId: e.threadId, messageId: e.messageId, userId: e.kind === "unreact" ? e.userId : null, emojiKey, rk });
      }
      default: return undefined;
    }
  }

  // ── Delivery ─────────────────────────────────────────────────────────────────────────────────
  const item = async (where: string, v: unknown): Promise<Item | null> =>
    ((await q(`SELECT ${ITEM_COLS} FROM site.forum_mirror_items WHERE ${where} LIMIT 1`, [v])).rows[0] as Item | undefined) ?? null;
  const siteBanned = async (m: string) => (await q(SITE_BANNED_SQL, [m])).rows[0]?.banned === true;
  /** Any lookup that fails throws (the job is tried again): an outage never reads as "not banned". */
  async function discordBanned(a: DiscordAuthor): Promise<boolean> {
    const canonicals = (await q(DISCORD_CANONICALS_SQL, [a.id])).rows.map((r) => r.canonical as string);
    if (canonicals.length && (await q(STANDING_BANNED_SQL, [canonicals])).rows[0]?.banned === true) return true;
    const linked = (await Promise.all(canonicals.map((c) => linkedMatrixIds(c, q as unknown as LinkQuery)))).flat();
    const wroteAs = (await q(WROTE_AS_SQL, [a.id])).rows.map((r) => r.mxid as string);
    const person = (await q(DISCORD_PERSON_SQL, [a.id])).rows.map((r) => r.matrix_id as string);
    const accounts = [...new Set([...linked, ...wroteAs, ...person, ...(a.ghost ? [a.ghost] : [])])];
    return accounts.length > 0 && (await q(ACCOUNTS_BANNED_SQL, [accounts])).rows[0]?.banned === true;
  }
  /** This person wrote more than their limit within ten minutes of this one (counted by when each
   *  was written, among those not stopped for another reason): a real flood, final for this one. */
  async function floodedWhenWritten(direction: "out" | "in", op: Limited, author: string, j: Job): Promise<boolean> {
    const [, each] = LIMITS[direction][op];
    const by = direction === "in" ? "authorId" : "author";
    const r = (await q(`SELECT count(*)::int AS n FROM site.forum_mirror_jobs
      WHERE direction = $1 AND op = $2 AND payload->>'${by}' = $3 AND id < $4
        AND created_at > $5::timestamptz - interval '10 minutes' AND created_at <= $5::timestamptz
        AND state IN ('waiting', 'done')`, [direction, op, author, j.id, new Date(j.created_at).toISOString()])).rows[0];
    return Number(r?.n ?? 0) >= each;
  }
  /** Sent in the last hour, for everyone. */
  async function overHourly(direction: "out" | "in", op: Limited): Promise<boolean> {
    const [hour] = LIMITS[direction][op];
    const r = (await q(`SELECT count(*)::int AS n FROM site.forum_mirror_jobs WHERE direction = $1 AND op = $2 AND state = 'done' AND done_at > $3::timestamptz`,
      [direction, op, iso(now() - 3_600_000)])).rows[0];
    return Number(r?.n ?? 0) >= hour;
  }
  /** The word filter on the text as the person wrote it AND as the other side will show it: invisible
   *  characters out and look-alike letters folded first (blacklist.ts filterForm, what the filter reads), then Discord's escapes and link marks
   *  joined up (`bad\word`, `b[a](…)dword` read as one word there). */
  /** → false (it may go) · "words" (the filter stopped a word) · "long" (more than the filter
   *  reads: stopped, never read in part) · "deep" (brackets nested deeper than 16: fail closed).
   *  A courtesy filter, no weaker than chat — not a security boundary (mirrorText.ts header). */
  const filtered = (text: string): false | "words" | "long" | "deep" => {
    // Longer than either side lets a post be (a title and 4,000 characters).
    if (text.length > FILTER_MAX) return "long";
    const clean = filterForm(text);
    // Every plausible reading of the markdown (mirrorText.ts filterReadings): one that trips the
    // filter stops the post — the filter does not try to be Discord's parser.
    const readings = filterReadings(clean);
    if ("stop" in readings) return readings.stop;
    return readings.some((t) => d.verdict(t) !== "allow") ? "words" : false;
  };
  /** The item, and (task 78) the later events of its message — in ONE statement, so a stop between
   *  them can never leave an item without its parts (a retry finds the item and is done). */
  async function addItem(i: Omit<Item, "id" | "removed_at">, roomId: string, via: Query = q, parts: string[] = []) {
    // (An item already recorded — a message written half way, S3 — takes the parts written since.)
    await via(`WITH ins AS (INSERT INTO site.forum_mirror_items (kind, origin, post_id, matrix_room_id, matrix_event_id, discord_thread_id, discord_message_id, discord_webhook_id, content)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) ON CONFLICT DO NOTHING RETURNING id),
           i AS (SELECT id FROM ins UNION ALL SELECT id FROM site.forum_mirror_items WHERE matrix_event_id = $5 LIMIT 1)
           INSERT INTO site.forum_mirror_parts (item_id, ordinal, matrix_event_id)
             SELECT i.id, x.n, x.ev FROM i, unnest($10::text[]) WITH ORDINALITY AS x(ev, n) ON CONFLICT DO NOTHING`,
      [i.kind, i.origin, i.post_id, roomId, i.matrix_event_id, i.discord_thread_id, i.discord_message_id, i.discord_webhook_id ?? null, i.content === null ? null : JSON.stringify(i.content), parts]);
  }
  /** Is a create for this id still waiting (held, or being retried)? Its edit, comment or removal waits for it. */
  const createWaiting = async (direction: "out" | "in", id: string) =>
    (await q(`SELECT 1 FROM site.forum_mirror_jobs WHERE direction = $1 AND op IN ('post', 'comment') AND state = 'waiting'
               AND (payload->>'eventId' = $2 OR (op = 'post' AND payload->>'threadId' = $2) OR (op = 'comment' AND payload->>'messageId' = $2)) LIMIT 1`, [direction, id])).rows.length > 0;
  const HOLD_DEP = { state: "hold", reason: REASONS.noPost } as const;
  /** A removed item keeps its ids and when it went, never its words. */
  /** Recorded as removed, its words dropped. `left`: a post's copy Discord kept part of (its title and
   *  others' replies: the bridge removed only its first message), kept as a mark with no words
   *  (nothing reads the mark since the privacy policy's sentence became fixed text, 2026-11-29). */
  const removeItem = (id: number, left = false) => q(`UPDATE site.forum_mirror_items SET removed_at = COALESCE(removed_at, $2::timestamptz), content = $3::jsonb WHERE id = $1`, [id, iso(now()), left ? JSON.stringify({ left: true }) : null]);
  const fromAnswer = (a: RelayAnswer, side: "discord" | "site"): Result => {
    if (a.ok) return { state: "done" };
    if (a.outcome === "unreachable" || a.outcome === "limited") return { state: "retry" };
    if (a.outcome === "unsure") return { state: "unsure", reason: REASONS.unsure };
    return { state: "refused", reason: side === "discord" ? REASONS.refusedDiscord : REASONS.refusedSite };
  };
  /** An account deletion's removal: a refusal says its true cause (the copy cannot be proven the
   *  mirror's any more, or Discord refused the bot). */
  const eraseAnswer = (a: RelayAnswer): Result =>
    !a.ok && a.outcome === "refused" ? { state: "refused", reason: a.why === "notOurs" ? REASONS.unprovable : REASONS.refusedRemoval } : fromAnswer(a, "discord");
  /** A removal counts only when the homeserver applied it (it does for the author, or for someone
   *  with the room's power to remove); a redaction event alone is no one's word. null: ask again. */
  async function removedOnSite(cfg: Cfg, eventId: string): Promise<boolean | null> {
    const asked = (await q(`SELECT 1 FROM site.forum_mirror_jobs WHERE direction = 'out' AND op IN ('delete', 'unreact') AND payload->>'redacts' = $1 LIMIT 1`, [eventId])).rows.length > 0;
    if (!asked) return false;
    return d.room.redacted(cfg.roomId!, eventId).catch(() => null);
  }
  /** A Discord removal counts only when Discord itself says the message is gone. null: ask again. */
  async function goneOnDiscord(key: string, threadId: string, messageId: string): Promise<boolean | null> {
    const a = await d.transport.discord({ key, op: "gone", threadId, messageId });
    return a.ok && typeof a.gone === "boolean" ? a.gone : null;
  }

  type Who = { side: "site"; author: string } | { side: "discord"; author: DiscordAuthor | null | undefined };
  /**
   * THE gate every mirrored post, comment and edit passes, either way, right before the relay is asked:
   * the target side's own rules for that author NOW — not banned on the site (an author the bridge
   * cannot place fails closed), the word filter, and for a new post or comment the limits. A
   * source-scan test (mirrorGate.test.ts) fails if a send is reachable without it.
   */
  async function gate(who: Who, text: string, limit: { direction: "out" | "in"; op: Limited; job: Job } | null, paused: boolean, pictures = 0): Promise<Result | null> {
    if (who.side === "discord") {
      const a = who.author;
      if (!a || a.bot) return { state: "skipped", reason: null };
      if (a.ghost === undefined) return { state: "retry", reason: REASONS.unknownAuthor };
      if (await discordBanned(a)) return { state: "banned", reason: REASONS.banned };
    } else {
      // A deleted account (the tombstone's deleted_at, read fresh; a failed read throws, so the job is tried again).
      if (await accountDeletedForSignIn(who.author, q as never)) return { state: "skipped", reason: REASONS.deleted };
      if (await siteBanned(who.author)) return { state: "banned", reason: REASONS.banned };
    }
    // Nothing that shows (only characters the eye cannot see) and no picture: an empty post, comment
    // or edit is not mirrored (an edit's other side keeps the earlier words).
    if (!showsSomething(text) && !(pictures > 0)) return { state: "skipped", reason: REASONS.nothingToShow };
    const stopped = filtered(text);
    if (stopped) return { state: "filtered", reason: stopped === "deep" ? REASONS.tooDeep : stopped === "long" ? REASONS.tooLong : limit ? REASONS.filtered : REASONS.filteredEdit };
    const id = who.side === "discord" ? who.author!.id : who.author;
    // A person's own flood: judged by when the posts were WRITTEN (a backlog released after a hold
    // is not a flood), and before any hold, so one account cannot fill the queue while it is held.
    if (limit && (await floodedWhenWritten(limit.direction, limit.op, id, limit.job))) return { state: "limited", reason: REASONS.limited };
    // A raid's lockdown of cross-posting, or a moderator's pause: held (both ways), sent when it lifts
    // — and this whole gate runs again then (a ban, the filter, a deletion in the meantime all count).
    if (paused || (await d.locked())) return { state: "hold" };
    // The hourly limit for everyone: it waits (released gradually), never dropped.
    if (limit && (await overHourly(limit.direction, limit.op))) return { state: "hold" };
    return null;
  }

  /** A site author's name on Discord: their site display name only, by the site's name rules, and
   *  never one the word filter stops (then the neutral name; the post still goes). */
  async function outName(matrixId: string): Promise<string> {
    const raw = (await q(`SELECT display_name FROM site.users WHERE matrix_id = $1 AND deleted_at IS NULL`, [matrixId])).rows[0]?.display_name;
    const name = typeof raw === "string" ? webhookName(sanitizeDisplayName(raw), SITE_FALLBACK) : SITE_FALLBACK;
    return filtered(name) ? SITE_FALLBACK : name;
  }
  /** May the relay show this Discord person under their Discord name (the one the bridge uses)? */
  // A name that shows nothing is no name (the relay then shows "Discord member").
  const inNameOk = (a: DiscordAuthor) => { const n = sanitizeDisplayName(a.nick || a.globalName || a.username || ""); return !!n && !filtered(n); };

  async function face(sender: string) {
    return { username: await outName(sender), avatarUrl: await d.face(sender).catch(() => null) };
  }

  /** A copy that landed on Discord after its author's account was deleted (the erase found no row
   *  for it yet): its removal is queued at once, and its words leave the record. */
  /** The relay's answer to a send it may already have made for this key (a read: it never sends).
   *  For a job the gate now stops because its author was deleted, after a restart between the
   *  send and the record: a copy that did land is recorded, and then removed like the rest. */
  async function sentBefore(key: string): Promise<{ found: Extract<RelayAnswer, { ok: true }> } | "none" | "unknown" | "lost" | "tooMany" | "ambiguous"> {
    const a = await d.transport.discord({ key, op: "answered" });
    // It cannot be checked: the relay's record is lost, or the search cannot reach back to the send.
    if (!a.ok && a.outcome === "unsure") return a.why === "tooMany" ? "tooMany" : a.why === "ambiguous" ? "ambiguous" : "lost";
    // The relay's search did not finish: never read as "nothing landed" (the erase rule).
    if (!a.ok) return "unknown";
    return a.threadId || a.messageId ? { found: a } : "none";
  }

  /** An account deletion: the relay drops what it keeps for that person's lost send (a hash). */
  async function forgetLost(key: string): Promise<void> {
    await d.transport.discord({ key, op: "forget" }).catch(() => null);
  }

  /** May the one message the relay found for a deleted author's send be ANOTHER person's? Asked of
   *  EVERY found answer, whatever state the site's row is in: the relay answers from its search by
   *  what was sent (name and words, which are not unique) whenever its record for the key is a lost
   *  send — also when the site's own call timed out first and its row says "unreachable" (the
   *  re-review of a8c76b3f). "twin": another author's send to the same place (the forum for a post,
   *  the post for a comment) that could have landed within this send's life (TWIN_OF), or facts
   *  missing to check (an erase queued by an older version: fails closed, the reviews of 18c76a1d and
   *  fc5f5495). "recorded": the mirror already records that message as a copy (W1). null: no other
   *  person's send could have made it — the deleted person's own copy. */
  async function twinOrRecorded(f: { op?: string; key: string; author?: string; root?: string; from?: string; to?: string }, mid: string): Promise<"twin" | "recorded" | "unbounded" | null> {
    if (!f.op || typeof f.author !== "string" || !f.from || !f.to) return "twin";
    if ((await q(LOST_TWIN_SQL, [f.op, f.key, f.author, f.root ?? "", f.from, f.to, LOST_TWIN_S])).rows.length) return "twin";
    if ((await q(`SELECT 1 FROM site.forum_mirror_items WHERE discord_message_id = $1 LIMIT 1`, [mid])).rows.length) return "recorded";
    // Only where the answer would be a removal: the window above counts on the relay's own bound (it
    // states it in its status); without it nothing it found is removed — the deletion waits for a
    // relay that keeps it. (A twin, or missing facts, goes to the admin whatever the window.)
    if (!relay.known || !relayKeepsItsWait(relay.limits)) return "unbounded";
    return null;
  }

  /** A send's try, counted BEFORE its call to the relay (the call may reach Discord and the process
   *  stop before its end is written: a restart, which every deploy is): a send that may have landed
   *  always has a try counted, so UNANSWERED holds for it whatever stops it next — the policy counts
   *  it and the deletion searches it (task 113a round 3). finish() writes the same count after. */
  const tried = (j: Job) => q(`UPDATE site.forum_mirror_jobs SET tries = GREATEST(tries, $2) WHERE id = $1`, [j.id, j.tries + 1]);

  /** The gate's deleted-author branch (a send still out whose author was deleted): what the relay has
   *  for it. A copy is recorded as theirs (and then removed like the rest) only when no one else's
   *  could be it; otherwise nothing is recorded and the send ends as one the deletion searches
   *  (`sent`: the relay was asked and holds a record, so it is searched even with no try counted),
   *  whose own twin check puts it on the admin's by-hand list. */
  async function deletedAuthorsSend(j: Job, stop: Result, f: { op: "post" | "comment"; author: string; root?: string }, rec: (found: Extract<RelayAnswer, { ok: true }>) => Promise<void>): Promise<Result> {
    const was = await sentBefore(`out:${j.source_key}`);
    if (was === "unknown") return { state: "retry" };
    if (was === "none" || was === "lost") return stop;
    if (typeof was === "object") {
      const mid = f.op === "post" ? was.found.threadId : was.found.messageId;
      if (!mid) return stop;
      const other = await twinOrRecorded({ op: f.op, key: j.source_key, author: f.author, root: f.root, from: iso(new Date(j.created_at).getTime()), to: iso(now()) }, mid);
      if (!other) { await rec(was.found); return stop; }
    }
    return { ...stop, sent: true } as Result;
  }

  /** An item by one of its Matrix events: its own, or a later file's (a part, task 78). */
  const itemOfEvent = async (eventId: string): Promise<Item | null> =>
    (await item("matrix_event_id = $1", eventId)) ?? (await item("id = (SELECT item_id FROM site.forum_mirror_parts WHERE matrix_event_id = $1)", eventId));

  /** A site message's file as the relay carries it (task 78): only when the relay carries files and
   *  the file fits what it says it takes; else today's "(a picture: see it on the site)". */
  function outFiles(c: Record<string, unknown>): { files?: { mxc: string; name: string }[]; name: string } {
    const m = mediaOf(c), lim = relay.limits;
    const fits = !!m && can("files") && !!lim && lim.filesMax >= 1 && (m.size === null || (m.size > 0 && m.size <= lim.fileMax)) && (m.mimetype === null || lim.types.includes(m.mimetype));
    return fits ? { files: [{ mxc: m!.mxc, name: m!.name }], name: `\n${m!.name}` } : { name: "" };
  }
  /** The words with the site's emotes marked for the relay (only when it carries emoji). */
  const outEmotes = (c: Record<string, unknown>, text: string) => {
    if (!can("emoji")) return { content: text };
    const e = emotesOf(c, text);
    return { content: e.text, ...(e.emotes.length ? { emotes: e.emotes } : {}) };
  };
  /** A site comment that replies to another mirrored comment of the same post: the bridge's quote
   *  line, linking the Discord message it replies to (a webhook cannot make a real Discord reply). */
  async function outReplyLine(cfg: Cfg, c: Record<string, unknown>, post: Item): Promise<string> {
    const rel = c["m.relates_to"] as { is_falling_back?: unknown; "m.in_reply_to"?: { event_id?: unknown } } | undefined;
    const to = rel && rel.is_falling_back !== true ? rel["m.in_reply_to"]?.event_id : undefined;
    if (!can("replies") || !cfg.guildId || typeof to !== "string") return "";
    const it = await itemOfEvent(to);
    return it && it.kind === "comment" && !it.removed_at && it.discord_thread_id === post.discord_thread_id ? replyLine(cfg.guildId, it.discord_thread_id, it.discord_message_id) : "";
  }
  const withLine = (line: string, text: string) => (line ? `${line}${cutTo(text, 2000 - line.length)}` : text);
  /** A Discord message's files the site takes (task 78): of a type and size the relay says it
   *  carries, at most its count, while files from Discord are on and within the hour's bytes — in
   *  total and for this author (M2); the rest are named by today's "(n attachments on Discord)". */
  async function inFiles(cfg: Cfg, p: { files?: DiscordFile[]; attachments: number; author: DiscordAuthor }): Promise<{ ids?: string[]; rest: number; words: string; left: number }> {
    const lim = relay.limits;
    if (!can("files") || !lim || !p.files?.length || !cfg.carryFiles) return { rest: p.attachments ?? 0, words: "", left: p.files?.length ?? 0 };
    const used = (await q(`SELECT COALESCE(sum(bytes), 0)::bigint AS total, COALESCE(sum(bytes) FILTER (WHERE discord_user_id = $2), 0)::bigint AS mine
        FROM site.forum_mirror_media WHERE created_at > $1::timestamptz`, [iso(now() - 3_600_000), p.author?.id ?? ""])).rows[0];
    let total = Number(used?.total ?? 0), mine = Number(used?.mine ?? 0);
    const take: DiscordFile[] = [];
    for (const f of p.files) {
      if (take.length >= lim.filesMax) break;
      if (!(f.size > 0 && f.size <= lim.fileMax && !!f.contentType && lim.types.includes(f.contentType.split(";")[0]!.trim().toLowerCase()))) continue;
      if (total + f.size > cfg.bytesHour || mine + f.size > cfg.bytesAuthorHour) continue;
      take.push(f);
      total += f.size;
      mine += f.size;
    }
    return { ...(take.length ? { ids: take.map((f) => f.id) } : {}), rest: Math.max(0, (p.attachments ?? 0) - take.length), words: take.map((f) => `\n${f.filename}\n${f.description ?? ""}`).join(""), left: p.files.length - take.length };
  }
  const inEmoji = (p: { emoji?: DiscordEmoji[] }) => (can("emoji") && p.emoji?.length ? { emoji: p.emoji.map((e) => e.id) } : {});
  const carriedNote = (a: RelayAnswer, left = 0): Result => ({ state: "done", ...(a.ok && ((a.skipped ?? 0) > 0 || left > 0) ? { reason: REASONS.fileSkipped } : {}) });
  const MXC = /^mxc:\/\/[^/\s]+\/[A-Za-z0-9_-]+$/;
  /** The files a Matrix write carried (M1), each with the event that shows it (the first event, then
   *  its parts, in order) and the item holding it; the rest of what was uploaded is held by the job
   *  alone, and removed by the sweep if no message comes to hold it. */
  async function keepMedia(j: Job, authorId: string | null, list: CarriedFile[] | undefined, events: string[], declared: DiscordFile[] = []) {
    // The bytes counted toward the hour's budget: the larger of what Discord declared and what the
    // relay read, so a small claim cannot outrun the budget.
    const said = new Map(declared.map((f) => [f.id, f.size]));
    for (const [i, m] of (list ?? []).entries()) {
      // Only a file with the event that shows it: the site never records an address on its own.
      const ev = events[i];
      if (!m || !MXC.test(m.mxc ?? "") || typeof ev !== "string") continue;
      await q(`INSERT INTO site.forum_mirror_media (mxc, item_id, matrix_event_id, source_key, discord_user_id, bytes, created_at, next_at)
          VALUES ($1, (SELECT x.id FROM site.forum_mirror_items x WHERE x.matrix_event_id = $2
                       OR x.id = (SELECT pt.item_id FROM site.forum_mirror_parts pt WHERE pt.matrix_event_id = $2) LIMIT 1),
                  $2, $3, $4, $5, $6::timestamptz, $6::timestamptz)
          ON CONFLICT (mxc) DO UPDATE SET item_id = COALESCE(site.forum_mirror_media.item_id, EXCLUDED.item_id),
                                          matrix_event_id = COALESCE(site.forum_mirror_media.matrix_event_id, EXCLUDED.matrix_event_id)`,
        [m.mxc, ev, j.source_key.slice(0, 300), /^\d{17,20}$/.test(authorId ?? "") ? authorId : null, Math.max(0, Number(m.size) || 0, said.get(m.id) ?? 0), iso(now())]);
    }
  }
  /** A removed message's files leave the homeserver (M1): queued, done only once it confirms. */
  const purgeMediaOf = (where: "item_id" | "matrix_event_id", v: unknown) =>
    q(`UPDATE site.forum_mirror_media SET state = 'purge', next_at = $2::timestamptz WHERE ${where} = $1 AND state = 'kept'`, [v, iso(now())]);

  /** The copy's record, written and checked against the author's deletion under the author's lock
   *  (the erase takes the same lock first): an erase either sees this record, or this check sees it. */
  async function record(i: Omit<Item, "id" | "removed_at">, roomId: string, sender: string) {
    await d.tx(async (t) => {
      await t(AUTHOR_LOCK_SQL, [sender]);
      await t(RECORD_LOCK_SQL);
      await addItem(i, roomId, t);
      if (!(await accountDeletedForSignIn(sender, t as never))) return;
      await t(ERASE_REMOVALS_SQL, [sender]);
      await t(ERASE_ITEMS_SQL, [sender]);
    });
  }

  /** A send whose answer was lost ("unsure"): marked so under the author's lock and checked against
   *  the deletion, as record() does — an erase that ran while the send was out saw a waiting job,
   *  not an unsure one, and queued nothing; this check sees that erase and queues the removal. */
  async function lostSend(j: Job, sender: string) {
    await d.tx(async (t) => {
      await t(AUTHOR_LOCK_SQL, [sender]);
      await t(`UPDATE site.forum_mirror_jobs SET state = 'unsure', done_at = $2::timestamptz WHERE id = $1`, [j.id, iso(now())]);
      if (!(await accountDeletedForSignIn(sender, t as never))) return;
      await t(ERASE_UNSURE_SQL, [sender]);
    });
  }

  async function outPost(cfg: Cfg, j: Job): Promise<Result> {
    const p = j.payload as { eventId: string; content: Record<string, unknown>; sender: string };
    if (await item("matrix_event_id = $1", p.eventId)) return { state: "done" };
    if (!relay.known) return UNKNOWN;
    const gone = await removedOnSite(cfg, p.eventId);
    if (gone === null) return { state: "retry" };
    if (gone) return { state: "skipped", reason: REASONS.removedFirst };
    const f = outFiles(p.content ?? {});
    const post = discordPost(p.content ?? {}, cfg.tagMap, { files: !!f.files });
    const stop = await gate({ side: "site", author: p.sender }, filterText(post.title, post.content) + f.name, { direction: "out", op: "post", job: j }, cfg.paused, f.files?.length ?? 0);
    if (stop?.state === "skipped" && stop.reason === REASONS.deleted) {
      return deletedAuthorsSend(j, stop, { op: "post", author: p.sender }, (found) =>
        record({ kind: "post", origin: "site", post_id: null, matrix_event_id: p.eventId, discord_thread_id: found.threadId!, discord_message_id: found.threadId!, discord_webhook_id: found.webhookId ?? null, content: { author: p.sender } }, cfg.roomId!, p.sender));
    }
    if (stop) return stop;
    const who = await face(p.sender);
    await tried(j);
    const a = await d.transport.discord({ key: `out:${j.source_key}`, op: "post", title: post.title, ...outEmotes(p.content ?? {}, post.content), tags: post.tags, ...(f.files ? { files: f.files } : {}), ...who });
    if (a.ok && a.threadId) await record({ kind: "post", origin: "site", post_id: null, matrix_event_id: p.eventId, discord_thread_id: a.threadId, discord_message_id: a.threadId, discord_webhook_id: a.webhookId ?? null, content: { matrix: p.content, author: p.sender, files: f.files?.length ?? 0 } }, cfg.roomId!, p.sender);
    if (!a.ok && a.outcome === "unsure") await lostSend(j, p.sender);
    return a.ok ? carriedNote(a) : fromAnswer(a, "discord");
  }

  async function outComment(cfg: Cfg, j: Job): Promise<Result> {
    const p = j.payload as { eventId: string; root: string; content: Record<string, unknown>; sender: string };
    if (await item("matrix_event_id = $1", p.eventId)) return { state: "done" };
    if (!relay.known) return UNKNOWN;
    const post = await item("matrix_event_id = $1 AND kind = 'post'", p.root);
    if (!post) return (await createWaiting("out", p.root)) ? HOLD_DEP : { state: "skipped", reason: null };
    if (post.removed_at) return { state: "skipped", reason: null };
    const gone = await removedOnSite(cfg, p.eventId);
    if (gone === null) return { state: "retry" };
    if (gone) return { state: "skipped", reason: REASONS.removedFirst };
    const f = outFiles(p.content ?? {});
    const text = discordComment(p.content ?? {}, { files: !!f.files });
    const stop = await gate({ side: "site", author: p.sender }, text + f.name, { direction: "out", op: "comment", job: j }, cfg.paused, f.files?.length ?? 0);
    if (stop?.state === "skipped" && stop.reason === REASONS.deleted) {
      return deletedAuthorsSend(j, stop, { op: "comment", author: p.sender, root: p.root }, (found) =>
        record({ kind: "comment", origin: "site", post_id: post.id, matrix_event_id: p.eventId, discord_thread_id: post.discord_thread_id, discord_message_id: found.messageId!, discord_webhook_id: found.webhookId ?? null, content: { author: p.sender } }, cfg.roomId!, p.sender));
    }
    if (stop) return stop;
    const who = await face(p.sender);
    const line = await outReplyLine(cfg, p.content ?? {}, post);
    await tried(j);
    const a = await d.transport.discord({ key: `out:${j.source_key}`, op: "comment", threadId: post.discord_thread_id, ...outEmotes(p.content ?? {}, withLine(line, text)), ...(f.files ? { files: f.files } : {}), ...who });
    if (a.ok && a.messageId) await record({ kind: "comment", origin: "site", post_id: post.id, matrix_event_id: p.eventId, discord_thread_id: post.discord_thread_id, discord_message_id: a.messageId, discord_webhook_id: a.webhookId ?? null, content: { author: p.sender, files: f.files?.length ?? 0, ...(line ? { reply: line } : {}) } }, cfg.roomId!, p.sender);
    if (!a.ok && a.outcome === "unsure") await lostSend(j, p.sender);
    return a.ok ? carriedNote(a) : fromAnswer(a, "discord");
  }

  async function outEdit(cfg: Cfg, j: Job): Promise<Result> {
    const p = j.payload as { target: string; content: Record<string, unknown>; sender: string };
    if (!relay.known) return UNKNOWN;
    const it = await item("matrix_event_id = $1", p.target);
    if (!it) return (await createWaiting("out", p.target)) ? HOLD_DEP : { state: "skipped", reason: null };
    if (it.origin !== "site" || it.removed_at) return { state: "skipped", reason: null };
    // Only the author's own edit is an edit (Matrix clients ignore anyone else's).
    const by = (it.content?.author as string | undefined) ?? (await q(`SELECT payload->>'sender' AS s FROM site.forum_mirror_jobs WHERE direction = 'out' AND source_key = $1`, [`msg:${p.target}`])).rows[0]?.s;
    if (by !== p.sender) return { state: "skipped", reason: null };
    // A copy sent with its file: the words are its caption, and a picture is never edited (task 78).
    const how = { files: Number(it.content?.files ?? 0) > 0 };
    const was = discordPost(((it.content?.matrix as Record<string, unknown>) ?? {}), cfg.tagMap, how);
    const now_ = discordPost(p.content ?? {}, cfg.tagMap, how);
    const text = it.kind === "post" ? now_.content : discordComment(p.content ?? {}, how);
    const line = typeof it.content?.reply === "string" ? it.content.reply : "";
    const stop = await gate({ side: "site", author: p.sender }, it.kind === "post" ? filterText(now_.title, now_.content) : text, null, cfg.paused);
    if (stop) return stop;
    if (it.kind === "post") {
      const a = await d.transport.discord({ key: `out:${j.source_key}`, op: "edit", threadId: it.discord_thread_id, messageId: it.discord_message_id, webhookId: it.discord_webhook_id ?? null, ...outEmotes(p.content ?? {}, now_.content) });
      if (!a.ok) return fromAnswer(a, "discord");
      let note: string | undefined;
      if (was.title !== now_.title || was.tags.join() !== now_.tags.join()) {
        const t = await d.transport.discord({ key: `out:title:${j.source_key}`, op: "retitle", threadId: it.discord_thread_id, webhookId: it.discord_webhook_id ?? null, title: now_.title, tags: now_.tags });
        if (!t.ok) note = REASONS.retitle;
      }
      await q(`UPDATE site.forum_mirror_items SET content = $2::jsonb WHERE id = $1`, [it.id, JSON.stringify({ matrix: p.content, author: p.sender, files: Number(it.content?.files ?? 0) })]);
      return { state: "done", reason: note };
    }
    return fromAnswer(await d.transport.discord({ key: `out:${j.source_key}`, op: "edit", threadId: it.discord_thread_id, messageId: it.discord_message_id, webhookId: it.discord_webhook_id ?? null, ...outEmotes(p.content ?? {}, withLine(line, text)) }), "discord");
  }

  async function outDelete(cfg: Cfg, j: Job): Promise<Result> {
    const p = j.payload as { redacts: string; erase?: boolean; unsureKey?: string; op?: string; twinAuthor?: string; root?: string; firstAt?: string; sentAt?: string };
    // An erased author's send that may have landed without a record (ERASE_UNSURE_SQL): the relay is
    // asked what it has for it — for one it kept as lost, it looks on Discord for what landed.
    if (p.erase === true && p.unsureKey) {
      const was = await sentBefore(`out:${p.unsureKey}`);
      // Not known yet (the search did not finish): tried again — an erase never falsely completes.
      if (was === "unknown") return { state: "retry" };
      if (was === "none") { await forgetLost(`out:${p.unsureKey}`); return { state: "done" }; }
      // Not a success: said plainly to admins (the card's "not mirrored" list) — it may be on Discord.
      // "No record" is never "nothing there", whatever the site's row says: the relay says it both
      // when it was never asked and when it can no longer tell (its list past 20,000, a lost state
      // file: install/ooye/forum.js "answered").
      if (was === "lost") return { state: "unsure", reason: REASONS.lostRecord };
      if (was === "tooMany") return { state: "unsure", reason: REASONS.searchTooLong };
      if (was === "ambiguous") return { state: "unsure", reason: REASONS.ambiguousCopy };
      const tid = was.found.threadId!, mid = was.found.messageId ?? was.found.threadId!;
      // The one fit could be ANOTHER person's (twinOrRecorded): a possible twin goes to the by-hand
      // list, never a delete; a message the mirror already records is someone else's copy — for this
      // author nothing landed, and it is never removed (W1).
      const other = await twinOrRecorded({ op: p.op, key: p.unsureKey, author: p.twinAuthor, root: p.root, from: p.firstAt ?? p.sentAt, to: p.sentAt }, mid);
      if (other === "twin") return { state: "unsure", reason: REASONS.ambiguousCopy };
      // A relay that does not state the bound the twin check counts on (an older bridge): tried again
      // (an erase waits, never ends) until it does.
      if (other === "unbounded") return { state: "retry" };
      if (other === "recorded") {
        await forgetLost(`out:${p.unsureKey}`);
        return { state: "done" };
      }
      const a = await d.transport.discord({ key: `out:${j.source_key}`, op: "delete", threadId: tid, messageId: mid, webhookId: was.found.webhookId ?? null });
      // A post removed without its thread leaves its title and others' replies on Discord, as in
      // the recorded case below: kept as a removed row with the mark and no words (it has no row of
      // its own), so the privacy policy still counts it, past any prune (task 113a).
      if (a.ok && p.op === "post" && a.whole !== true) {
        await q(`INSERT INTO site.forum_mirror_items (kind, origin, matrix_room_id, matrix_event_id, discord_thread_id, discord_message_id, discord_webhook_id, content, removed_at)
                 VALUES ('post', 'site', $1, $2, $3, $3, $4, '{"left": true}'::jsonb, $5::timestamptz) ON CONFLICT DO NOTHING`,
          [cfg.roomId ?? "", p.redacts || `lost:${p.unsureKey}`, tid, was.found.webhookId ?? null, iso(now())]);
      }
      // Forgotten only once the removal is confirmed (a 2xx or Discord's not-found).
      if (a.ok) await forgetLost(`out:${p.unsureKey}`);
      return eraseAnswer(a);
    }
    const it = await item("matrix_event_id = $1", p.redacts);
    if (!it) {
      // One of a Discord message's later files, removed here (M1): that file leaves the homeserver.
      const pt = (await q(`SELECT item_id FROM site.forum_mirror_parts WHERE matrix_event_id = $1 AND removed_at IS NULL`, [p.redacts])).rows[0];
      if (!pt) return { state: "skipped", reason: null };
      const goneHere = await removedOnSite(cfg, p.redacts);
      if (goneHere === null) return { state: "retry" };
      if (!goneHere) return { state: "skipped", reason: null };
      await q(`UPDATE site.forum_mirror_parts SET removed_at = $2::timestamptz WHERE matrix_event_id = $1`, [p.redacts, iso(now())]);
      await purgeMediaOf("matrix_event_id", p.redacts);
      return { state: "skipped", reason: REASONS.stays.discord };
    }
    if (it.removed_at) return { state: "done" };
    // Only a removal the homeserver applied (a redaction by someone without the power changes
    // nothing there), or the author's own account deletion (accountDeletion.ts queues it).
    const gone = p.erase === true && it.origin === "site" ? true : await removedOnSite(cfg, p.redacts);
    if (gone === null) return { state: "retry" };
    if (!gone) return { state: "skipped", reason: null };
    // A Discord message's copy removed here: its files leave the homeserver too (M1).
    if (it.origin === "discord") { await removeItem(it.id); await purgeMediaOf("item_id", it.id); return { state: "skipped", reason: REASONS.stays.discord }; }
    const a = await d.transport.discord({ key: `out:${j.source_key}`, op: "delete", threadId: it.discord_thread_id, messageId: it.discord_message_id, webhookId: it.discord_webhook_id ?? null });
    // A post removed without its thread (the bot may not remove the whole post) leaves its title and
    // others' replies on Discord (install/ooye/forum.js: `whole` only when the thread went).
    if (a.ok) await removeItem(it.id, it.kind === "post" && a.whole !== true);
    return p.erase === true ? eraseAnswer(a) : fromAnswer(a, "discord");
  }

  async function inPost(cfg: Cfg, j: Job): Promise<Result> {
    const p = j.payload as Extract<RelayEvent, { kind: "post" }>;
    // Recorded, and whole (a message written half way is recorded at once and finished by the retry).
    const had = await item("discord_message_id = $1", p.threadId);
    if (had && had.content?.partial !== true) return { state: "done" };
    if (!relay.known) return UNKNOWN;
    if ((await q(`SELECT 1 FROM site.forum_mirror_jobs WHERE direction = 'in' AND op = 'delete' AND payload->>'messageId' = $1 LIMIT 1`, [p.threadId])).rows.length) {
      const gone = await goneOnDiscord(`in:gone:${j.source_key}`, p.threadId, p.threadId);
      if (gone === null) return { state: "retry" };
      if (gone) return { state: "skipped", reason: REASONS.removedFirst };
    }
    const f = await inFiles(cfg, p);
    const stop = await gate({ side: "discord", author: p.author }, filterText(p.title, p.content) + f.words, { direction: "in", op: "post", job: j }, cfg.paused, p.attachments ?? 0);
    if (stop) return stop;
    const content = sitePost({ ...p, attachments: f.rest }, cfg.tagMap);
    const a = await d.transport.matrix({ key: `in:${j.source_key}`, op: "post", discordMessageId: p.threadId, content, ...(f.ids ? { files: f.ids } : {}), ...inEmoji(p), safeName: inNameOk(p.author) });
    const kept = (eventId: string, as: string | null | undefined, partial: boolean) => ({ kind: "post" as const, origin: "discord" as const, post_id: null, matrix_event_id: eventId, discord_thread_id: p.threadId, discord_message_id: p.threadId,
      content: { matrix: content, discord: { title: p.title, tags: p.tags, content: p.content, attachments: p.attachments }, carried: f.ids?.length ?? 0, author: { ...p.author, ghost: as ?? p.author.ghost ?? null }, ...(partial ? { partial: true } : {}) } });
    await inRecord(cfg, j, p.author?.id ?? null, a, kept, had, p.files ?? []);
    return a.ok ? carriedNote(a, f.left) : a.why === "expired" ? { state: "refused", reason: REASONS.expired } : fromAnswer(a, "site");
  }

  /** What a Matrix write left, recorded: a whole message (its item, its parts, its files), or a
   *  message written half way (S3: recorded at once, marked partial, so a Discord delete removes
   *  what exists; the retry finishes it), and every upload it made (M1). */
  async function inRecord(cfg: Cfg, j: Job, authorId: string | null, a: RelayAnswer, kept: (eventId: string, as: string | null | undefined, partial: boolean) => Omit<Item, "id" | "removed_at">, had: Item | null, declared: DiscordFile[] = []) {
    if (a.ok && a.eventId) {
      const whole = kept(a.eventId, a.as, false);
      await addItem(whole, cfg.roomId!, q, a.parts ?? []);
      if (had) await q(`UPDATE site.forum_mirror_items SET content = $2::jsonb WHERE id = $1`, [had.id, JSON.stringify(whole.content)]);
      await keepMedia(j, authorId, a.media, [a.eventId, ...(a.parts ?? [])], declared);
      await q(`UPDATE site.forum_mirror_jobs SET payload = payload || jsonb_build_object('eventId', $2::text, 'as', $3::text) WHERE id = $1`, [j.id, a.eventId, a.as ?? null]);
      return;
    }
    if (a.ok) return;
    if (a.partial?.eventId) {
      await addItem(kept(a.partial.eventId, a.partial.as, true), cfg.roomId!, q, a.partial.parts);
      await keepMedia(j, authorId, a.partial.media, [a.partial.eventId, ...a.partial.parts], declared);
    }
  }

  async function inComment(cfg: Cfg, j: Job): Promise<Result> {
    const p = j.payload as Extract<RelayEvent, { kind: "comment" }>;
    const had = await item("discord_message_id = $1", p.messageId);
    if (had && had.content?.partial !== true) return { state: "done" };
    const post = await item("discord_thread_id = $1 AND kind = 'post'", p.threadId);
    if (!post) return (await createWaiting("in", p.threadId)) ? HOLD_DEP : { state: "skipped", reason: null };
    if (post.removed_at) return { state: "skipped", reason: null };
    if (!relay.known) return UNKNOWN;
    if ((await q(`SELECT 1 FROM site.forum_mirror_jobs WHERE direction = 'in' AND op = 'delete' AND payload->>'messageId' = $1 LIMIT 1`, [p.messageId])).rows.length) {
      const gone = await goneOnDiscord(`in:gone:${j.source_key}`, p.threadId, p.messageId);
      if (gone === null) return { state: "retry" };
      if (gone) return { state: "skipped", reason: REASONS.removedFirst };
    }
    const f = await inFiles(cfg, p);
    const stop = await gate({ side: "discord", author: p.author }, p.content + f.words, { direction: "in", op: "comment", job: j }, cfg.paused, p.attachments ?? 0);
    if (stop) return stop;
    // A Discord reply to another comment of this post: a real reply to that comment here (task 78).
    const to = can("replies") && p.replyTo ? await item("discord_message_id = $1", p.replyTo) : null;
    const replyTo = to && to.kind === "comment" && !to.removed_at && to.discord_thread_id === p.threadId ? to.matrix_event_id : undefined;
    const content = siteComment({ content: p.content, attachments: f.rest }, post.matrix_event_id, { ...(replyTo ? { replyTo } : {}), carried: f.ids?.length ?? 0 });
    const a = await d.transport.matrix({ key: `in:${j.source_key}`, op: "comment", discordMessageId: p.messageId, content, ...(f.ids ? { files: f.ids } : {}), ...inEmoji(p), safeName: inNameOk(p.author) });
    const kept = (eventId: string, as: string | null | undefined, partial: boolean) => ({ kind: "comment" as const, origin: "discord" as const, post_id: post.id, matrix_event_id: eventId, discord_thread_id: p.threadId, discord_message_id: p.messageId,
      content: { carried: f.ids?.length ?? 0, author: { ...p.author, ghost: as ?? p.author.ghost ?? null }, ...(partial ? { partial: true } : {}) } });
    await inRecord(cfg, j, p.author?.id ?? null, a, kept, had, p.files ?? []);
    return a.ok ? carriedNote(a, f.left) : a.why === "expired" ? { state: "refused", reason: REASONS.expired } : fromAnswer(a, "site");
  }

  async function inEdit(cfg: Cfg, j: Job): Promise<Result> {
    const p = j.payload as { kind: "edit" | "retitle"; threadId: string; messageId?: string; content?: string; title?: string; tags?: string[]; attachments?: number };
    const target = p.kind === "retitle" ? p.threadId : p.messageId!;
    const it = await item("discord_message_id = $1", target);
    if (!it) return (await createWaiting("in", target)) ? HOLD_DEP : { state: "skipped", reason: null };
    if (it.origin !== "discord" || it.removed_at) return { state: "skipped", reason: null };
    const author = it.content?.author as DiscordAuthor | undefined;
    const was = (it.content?.discord ?? {}) as { title?: string; tags?: string[]; content?: string; attachments?: number };
    const next = { title: p.title ?? was.title ?? "", tags: p.tags ?? was.tags ?? [], content: p.content ?? was.content ?? "", attachments: p.attachments ?? was.attachments ?? 0 };
    const stop = await gate({ side: "discord", author }, it.kind === "post" ? filterText(next.title, next.content) : p.content ?? "", null, cfg.paused, p.attachments ?? 0);
    if (stop) return stop;
    let fresh: Record<string, unknown>;
    let kept: Record<string, unknown> | null = null;
    // The files carried with the message are on the site already: only the rest are named (task 78).
    const carried = Number(it.content?.carried ?? 0);
    if (it.kind === "post") {
      fresh = sitePost({ ...next, attachments: Math.max(0, next.attachments - carried) }, cfg.tagMap);
      kept = { matrix: fresh, discord: next, author };
    } else {
      const root = (await q(`SELECT matrix_event_id FROM site.forum_mirror_items WHERE id = $1`, [it.post_id])).rows[0]?.matrix_event_id as string;
      fresh = siteComment({ content: p.content ?? "", attachments: Math.max(0, (p.attachments ?? 0) - carried) }, root, { carried });
    }
    // The site's own record names the event and the account it was written as: the relay need not remember.
    const a = await d.transport.matrix({ key: `in:${j.source_key}`, op: "edit", discordMessageId: it.discord_message_id, eventId: it.matrix_event_id, as: author?.ghost ?? null, content: siteEdit(it.matrix_event_id, fresh) });
    if (a.ok && kept) await q(`UPDATE site.forum_mirror_items SET content = $2::jsonb WHERE id = $1`, [it.id, JSON.stringify(kept)]);
    return fromAnswer(a, "site");
  }

  async function inDelete(_cfg: Cfg, j: Job): Promise<Result> {
    const p = j.payload as { messageId: string; whole?: boolean };
    const it = await item("discord_message_id = $1", p.messageId);
    // Its create is still waiting (held, retried): this removal waits for it, so that the create
    // (which also asks Discord first) never publishes a message removed meanwhile.
    if (!it) return (await createWaiting("in", p.messageId)) ? HOLD_DEP : { state: "skipped", reason: null };
    if (it.removed_at) return { state: "done" };
    // Only when Discord itself says the message is gone: the relay's event alone is not enough.
    const gone = await goneOnDiscord(`in:gone:${j.source_key}`, it.discord_thread_id, it.discord_message_id);
    if (gone === null) return { state: "retry" };
    if (!gone) return { state: "skipped", reason: null };
    if (p.whole === true && it.kind === "post") await wholeThreadGone(j, it);
    // A site post's copy whose first message was removed on Discord, its thread kept: its title and
    // others' replies stay there, so it keeps the mark (task 113a).
    if (it.origin === "site") { await removeItem(it.id, it.kind === "post" && p.whole !== true); return { state: "skipped", reason: REASONS.stays.site }; }
    const as = (it.content?.author as DiscordAuthor | undefined)?.ghost ?? null;
    // Every event of the message goes (task 78): its later files first, so that a retry after a
    // partial removal still finds the item and finishes.
    const parts = (await q(`SELECT ordinal, matrix_event_id FROM site.forum_mirror_parts WHERE item_id = $1 AND removed_at IS NULL ORDER BY ordinal`, [it.id])).rows;
    for (const pt of parts) {
      const r = await d.transport.matrix({ key: `in:${j.source_key}:p${pt.ordinal}`, op: "redact", discordMessageId: it.discord_message_id, eventId: pt.matrix_event_id, as });
      if (!r.ok) return fromAnswer(r, "site");
      await q(`UPDATE site.forum_mirror_parts SET removed_at = $2::timestamptz WHERE item_id = $1 AND ordinal = $3`, [it.id, iso(now()), pt.ordinal]);
    }
    const a = await d.transport.matrix({ key: `in:${j.source_key}`, op: "redact", discordMessageId: it.discord_message_id, eventId: it.matrix_event_id, as });
    // The events are gone; their files leave the homeserver (M1) — a promise of its own, done only
    // when the homeserver confirms (the card lists what waits).
    if (a.ok) { await removeItem(it.id); await purgeMediaOf("item_id", it.id); }
    return fromAnswer(a, "site");
  }

  // ── Reactions (task 78), the bridge's way ────────────────────────────────────────────────────
  // Out: the bot's own reaction on Discord stands for every site reactor of that emoji (as the
  // bridge does) — added with the first, removed with the last. In: an m.reaction by the Discord
  // reactor's bridge account. Neither is ever an echo (the bot's reactions are not read back; the
  // bridge's accounts are not the site's people). Every reaction passes the gate; every removal of
  // one is confirmed by the side it happened on first (removedOnSite / reactedOnDiscord).
  const activeOut = async (itemId: number, emojiKey: string, but: number | null = null) =>
    (await q(`SELECT 1 FROM site.forum_mirror_reactions WHERE item_id = $1 AND direction = 'out' AND emoji_key = $2 AND removed_at IS NULL AND id <> COALESCE($3::bigint, -1) LIMIT 1`, [itemId, emojiKey, but])).rows.length > 0;
  /** Does this Discord person still have this reaction (Discord's own word)? null: ask again. */
  async function reactedOnDiscord(key: string, it: Item, userId: string, emojiKey: string): Promise<boolean | null> {
    const a = await d.transport.discord({ key, op: "reacted", threadId: it.discord_thread_id, messageId: it.discord_message_id, userId, emoji: emojiForRelay(emojiKey) });
    return a.ok && typeof a.reacted === "boolean" ? a.reacted : null;
  }

  async function outReact(cfg: Cfg, j: Job): Promise<Result> {
    const p = j.payload as { eventId: string; target: string; emojiKey: string | null; sender: string };
    if (!relay.known) return UNKNOWN;
    if (!can("reactions")) return { state: "skipped", reason: null };
    if ((await q(`SELECT 1 FROM site.forum_mirror_reactions WHERE site_event_id = $1`, [p.eventId])).rows.length) return { state: "done" };
    const it = await itemOfEvent(p.target);
    if (!it) return (await createWaiting("out", p.target)) ? HOLD_DEP : { state: "skipped", reason: null };
    if (it.removed_at) return { state: "skipped", reason: null };
    if (!p.emojiKey) return { state: "skipped", reason: REASONS.noDiscordEmoji };
    const gone = await removedOnSite(cfg, p.eventId);
    if (gone === null) return { state: "retry" };
    const stop = await gate({ side: "site", author: p.sender }, emojiWords(p.emojiKey), { direction: "out", op: "react", job: j }, cfg.paused);
    // Removed on the site first, or stopped now (a ban, the filter, a deletion): an earlier try may
    // still have reached Discord, so the bot's reaction is taken back — unless another site reactor
    // of that emoji stands on it. (Taking back the bot's own reaction is the safe direction.)
    if ((gone || (stop && stop.state !== "hold")) && j.tries > 0 && !(await activeOut(it.id, p.emojiKey))) {
      const back = await d.transport.discord({ key: `out:back:${j.source_key}`, op: "unreact", threadId: it.discord_thread_id, messageId: it.discord_message_id, emoji: emojiForRelay(p.emojiKey) });
      if (!back.ok) return fromAnswer(back, "discord");
    }
    if (gone) return { state: "skipped", reason: REASONS.removedFirst };
    if (stop) return stop;
    if (!(await activeOut(it.id, p.emojiKey))) {
      const a = await d.transport.discord({ key: `out:${j.source_key}`, op: "react", threadId: it.discord_thread_id, messageId: it.discord_message_id, emoji: emojiForRelay(p.emojiKey) });
      if (!a.ok) return a.why === "noEmoji" ? { state: "skipped", reason: REASONS.noDiscordEmoji } : fromAnswer(a, "discord");
    }
    // Recorded under the author's lock and checked against their deletion (as record() does): an
    // erase either sees this row, or this check sees the erase — and queues this row's removal and
    // takes the person's id off it.
    await d.tx(async (t) => {
      await t(AUTHOR_LOCK_SQL, [p.sender]);
      await t(`INSERT INTO site.forum_mirror_reactions (item_id, direction, emoji_key, site_event_id, sender_matrix_id) VALUES ($1, 'out', $2, $3, $4) ON CONFLICT DO NOTHING`, [it.id, p.emojiKey, p.eventId, p.sender]);
      if (!(await accountDeletedForSignIn(p.sender, t as never))) return;
      await t(ERASE_REACTIONS_SQL, [p.sender]);
      await t(`UPDATE site.forum_mirror_reactions SET sender_matrix_id = NULL WHERE site_event_id = $1`, [p.eventId]);
    });
    return { state: "done" };
  }

  /** A site reaction removed (its redaction the homeserver applied, or its author's deletion). */
  async function outUnreact(cfg: Cfg, j: Job): Promise<Result> {
    const p = j.payload as { redacts: string; erase?: boolean };
    const row = (await q(`SELECT id, item_id, emoji_key, removed_at FROM site.forum_mirror_reactions WHERE direction = 'out' AND site_event_id = $1`, [p.redacts])).rows[0];
    const waiting = (await q(`SELECT 1 FROM site.forum_mirror_jobs WHERE direction = 'out' AND op = 'react' AND state = 'waiting' AND payload->>'eventId' = $1`, [p.redacts])).rows.length > 0;
    if (row?.removed_at) return { state: "done" };
    const gone = p.erase === true ? true : await removedOnSite(cfg, p.redacts);
    if (gone === null) return { state: "retry" };
    if (!gone) return { state: "skipped", reason: null };
    // Not recorded yet: the reaction's own job sees this removal (removedOnSite) — never tried, it
    // sends nothing; tried before, it takes the bot's reaction back. This waits for it.
    if (!row) return waiting ? { state: "hold" } : { state: "skipped", reason: null };
    const it = (await item("id = $1", row.item_id))!;
    // The bot's reaction goes with the LAST site reactor of that emoji (a 404 is done).
    if (!(await activeOut(it.id, row.emoji_key as string, row.id as number))) {
      const a = await d.transport.discord({ key: `out:${j.source_key}`, op: "unreact", threadId: it.discord_thread_id, messageId: it.discord_message_id, emoji: emojiForRelay(row.emoji_key as string) });
      if (!a.ok) return p.erase === true ? eraseAnswer(a) : fromAnswer(a, "discord");
    }
    await q(`UPDATE site.forum_mirror_reactions SET removed_at = $2::timestamptz WHERE id = $1`, [row.id, iso(now())]);
    return { state: "done" };
  }

  async function inReact(cfg: Cfg, j: Job): Promise<Result> {
    const p = j.payload as Extract<RelayEvent, { kind: "react" }> & { emojiKey: string };
    if (!relay.known) return UNKNOWN;
    if (!can("reactions")) return { state: "skipped", reason: null };
    const it = await item("discord_message_id = $1", p.messageId);
    if (!it) return (await createWaiting("in", p.messageId)) ? HOLD_DEP : { state: "skipped", reason: null };
    if (it.removed_at) return { state: "skipped", reason: null };
    if ((await q(`SELECT 1 FROM site.forum_mirror_reactions WHERE item_id = $1 AND direction = 'in' AND discord_user_id = $2 AND emoji_key = $3 AND removed_at IS NULL`, [it.id, p.userId, p.emojiKey])).rows.length) return { state: "done" };
    const stop = await gate({ side: "discord", author: p.author }, emojiWords(p.emojiKey), { direction: "in", op: "react", job: j }, cfg.paused);
    if (stop) return stop;
    const a = await d.transport.matrix({ key: `in:${j.source_key}`, op: "react", discordMessageId: p.messageId, userId: p.userId, emoji: p.emoji, eventId: it.matrix_event_id, safeName: inNameOk(p.author) });
    if (!a.ok) return a.why === "noEmoji" ? { state: "skipped", reason: REASONS.noDiscordEmoji } : fromAnswer(a, "site");
    if (a.eventId) await q(`INSERT INTO site.forum_mirror_reactions (item_id, direction, emoji_key, site_event_id, written_as, discord_user_id) VALUES ($1, 'in', $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [it.id, p.emojiKey, a.eventId, a.as ?? null, p.userId]);
    return { state: "done" };
  }

  /** A Discord reaction taken back (one person's, all of one emoji, or all): each copy goes once
   *  Discord itself says that person no longer has it — the relay's event alone is not enough. */
  async function inUnreact(_cfg: Cfg, j: Job): Promise<Result> {
    const p = j.payload as { messageId: string; userId: string | null; emojiKey: string | null };
    const it = await item("discord_message_id = $1", p.messageId);
    if (!it) return (await createWaiting("in", p.messageId)) ? HOLD_DEP : { state: "skipped", reason: null };
    const rows = (await q(`SELECT id, site_event_id, written_as, discord_user_id, emoji_key FROM site.forum_mirror_reactions
        WHERE item_id = $1 AND direction = 'in' AND removed_at IS NULL AND ($2::text IS NULL OR discord_user_id = $2) AND ($3::text IS NULL OR emoji_key = $3) ORDER BY id`, [it.id, p.userId, p.emojiKey])).rows;
    if (!rows.length) {
      // Its reaction is still being written (tried before, so it may land): this waits for it.
      const pending = (await q(`SELECT 1 FROM site.forum_mirror_jobs WHERE direction = 'in' AND op = 'react' AND state = 'waiting' AND payload->>'messageId' = $1
          AND ($2::text IS NULL OR payload->>'userId' = $2) AND ($3::text IS NULL OR payload->>'emojiKey' = $3) LIMIT 1`, [p.messageId, p.userId, p.emojiKey])).rows.length > 0;
      return pending ? { state: "hold" } : { state: "done" };
    }
    for (const r of rows) {
      const still = await reactedOnDiscord(`in:reacted:${j.source_key}:${r.id}`, it, r.discord_user_id as string, r.emoji_key as string);
      if (still === null) return { state: "retry" };
      // Discord says they still have it (a remove and a re-add): this copy stays.
      if (still) continue;
      const a = await d.transport.matrix({ key: `in:${j.source_key}:${r.id}`, op: "redact", discordMessageId: p.messageId, eventId: r.site_event_id, as: r.written_as });
      if (!a.ok) return fromAnswer(a, "site");
      await q(`UPDATE site.forum_mirror_reactions SET removed_at = $2::timestamptz WHERE id = $1`, [r.id, iso(now())]);
    }
    return { state: "done" };
  }

  /** A whole post removed on Discord: its comments went with it there. The mirrored-in ones are
   *  removed here too (each on Discord's own word, as any removal); the copies of site comments are
   *  gone from Discord, so they are marked removed (the site's own comments stay on the site). */
  async function wholeThreadGone(j: Job, post: Item) {
    const comments = (await q(`SELECT ${ITEM_COLS} FROM site.forum_mirror_items WHERE post_id = $1 AND removed_at IS NULL`, [post.id])).rows as Item[];
    for (const c of comments) {
      if (c.origin === "site") await removeItem(c.id);
      else await addJob("in", "delete", `del:${c.discord_message_id}:with:${j.source_key}`, { kind: "delete", threadId: c.discord_thread_id, messageId: c.discord_message_id });
    }
  }

  const HANDLERS: Record<string, (cfg: Cfg, j: Job) => Promise<Result>> = {
    "out:post": outPost, "out:comment": outComment, "out:edit": outEdit, "out:delete": outDelete,
    "in:post": inPost, "in:comment": inComment, "in:edit": inEdit, "in:retitle": inEdit, "in:delete": inDelete,
    "out:react": outReact, "out:unreact": outUnreact, "in:react": inReact, "in:unreact": inUnreact,
  };

  async function finish(j: Job, r: Result) {
    const t = iso(now());
    if (r.state === "hold") {
      if (now() - new Date(j.created_at).getTime() > HOLD_MAX_MS) return finish(j, { state: "skipped", reason: r.reason ?? REASONS.held });
      return q(`UPDATE site.forum_mirror_jobs SET next_at = $2::timestamptz WHERE id = $1`, [j.id, iso(now() + HOLD_S * 1000)]);
    }
    // An account deletion's removal is a promise: it never ends as failed or refused; it waits
    // (a refusal an admin must fix is shown on the card) and is tried again.
    if (j.payload?.erase === true && (r.state === "retry" || r.state === "refused" || r.state === "unsure")) {
      const tries = j.tries + 1;
      // It stays waiting (never done, never pruned), with the reason an admin can act on — its true
      // cause; the card names the post and lets an admin tick it off once removed by hand.
      const adminReason = r.state === "refused" ? (r.reason === REASONS.unprovable ? REASONS.unprovable : REASONS.refusedRemoval)
        : (ADMIN_REMOVAL_REASONS as readonly string[]).includes(r.reason ?? "") ? r.reason! : null;
      const wait = adminReason ? 6 * 3600 : BACKOFF_S[Math.min(tries, BACKOFF_S.length) - 1]!;
      return q(`UPDATE site.forum_mirror_jobs SET tries = $2, next_at = $3::timestamptz, reason = $4 WHERE id = $1`,
        [j.id, tries, iso(now() + wait * 1000), adminReason]);
    }
    if (r.state === "retry" && j.tries + 1 < MAX_TRIES) {
      const tries = j.tries + 1;
      return q(`UPDATE site.forum_mirror_jobs SET tries = $2, next_at = $3::timestamptz WHERE id = $1`, [j.id, tries, iso(now() + BACKOFF_S[tries - 1]! * 1000)]);
    }
    const send = j.direction === "out" && (j.op === "post" || j.op === "comment");
    const end: [string, unknown[]] = r.state === "done"
      ? [`UPDATE site.forum_mirror_jobs SET state = 'done', reason = $2, done_at = $3::timestamptz WHERE id = $1`, [j.id, r.reason ?? null, t]]
      : r.state === "retry"
        ? [`UPDATE site.forum_mirror_jobs SET state = 'failed', tries = $2, reason = $3, done_at = $4::timestamptz WHERE id = $1`, [j.id, j.tries + 1, r.reason ?? REASONS.tries, t]]
        // A send the relay holds a record of (`sent`) has had a try, counted (from a web before
        // tried(), a cut-off first call had none): the deletion's search selects it (UNANSWERED).
        : [`UPDATE site.forum_mirror_jobs SET state = $2, reason = $3, done_at = $4::timestamptz${"sent" in r && r.sent ? ", tries = GREATEST(tries, 1)" : ""} WHERE id = $1`, [j.id, r.state, r.reason ?? null, t]];
    // A send that may have landed and ends without a record (SEARCHED_SEND): its tries ran out, or it
    // was stopped after an attempt, or the relay holds a record of it (`sent`). A lost answer has its
    // own check (lostSend); a refusal never landed.
    const searched = send && r.state !== "done" && r.state !== "unsure" && r.state !== "refused"
      && (r.state === "retry" || j.tries > 0 || ("sent" in r && r.sent === true));
    await ended(j, end, searched);
  }

  /** A job's end: its words stripped and its final state written — for a send the deletion may need
   *  to look for (`searched`), in ONE transaction under the author's lock with the check against the
   *  deletion and the search it queues, as lostSend does: an erase that ran while the send was still
   *  waiting queued no search for it (its next try may not reach the gate's own check: the relay
   *  unknown, or its record unreadable), and a stop between a committed state and the search would
   *  leave a deleted person's send unsearched, then pruned (a wrong "none" on the policy page). */
  async function ended(j: Job, end: [string, unknown[]], searched: boolean) {
    const sender = j.payload?.sender;
    if (!searched || typeof sender !== "string") {
      await strip(j.id);
      await q(end[0], end[1]);
      return;
    }
    await d.tx(async (t) => {
      await t(AUTHOR_LOCK_SQL, [sender]);
      await strip(j.id, t);
      await t(end[0], end[1]);
      if (!(await accountDeletedForSignIn(sender, t as never))) return;
      await t(ERASE_UNSURE_SQL, [sender]);
    });
  }

  async function deliver(cfg: Cfg) {
    // Removals (an erase's among them) FIRST, on their own budget: never stuck behind held posts or
    // held edits. Then edits in what is left of it (a waiting edit is at most one per item and
    // author: addJob replaces the older); then the creates, fair: each author's oldest first,
    // round-robin across authors.
    // Each claim picks its jobs ONCE (a MATERIALIZED pick, then the update): `WHERE id IN (SELECT …
    // LIMIT … FOR UPDATE SKIP LOCKED)` may be run by Postgres once per row of the table — quadratic,
    // and able to claim more than its limit (task 78: 3,000 waiting reactions, 3 s a claim, 25 for 20).
    const claimOthers = (ops: string, limit: number) => limit <= 0 ? Promise.resolve([] as Job[]) : q(`WITH picked AS MATERIALIZED (
          SELECT id FROM site.forum_mirror_jobs WHERE state = 'waiting' AND next_at <= $1::timestamptz AND ${ops}
           ORDER BY id LIMIT ${limit} FOR UPDATE SKIP LOCKED)
        UPDATE site.forum_mirror_jobs SET next_at = $2::timestamptz FROM picked WHERE site.forum_mirror_jobs.id = picked.id
        RETURNING site.forum_mirror_jobs.id, direction, op, source_key, payload, tries, created_at`, [iso(now()), iso(now() + LEASE_S * 1000)]).then((r) => r.rows as Job[]);
    const removals = await claimOthers(`op = 'delete'`, BATCH);
    const edits = await claimOthers(`op NOT IN ('post', 'comment', 'delete', 'react', 'unreact')`, BATCH - removals.length);
    const others = [...removals, ...edits];
    // The ranking first (only the waiting posts and comments), then the pick drives from it into the
    // table by id — never the whole table against the ranking.
    const creates = (await q(`WITH ranked AS MATERIALIZED (
          SELECT id, row_number() OVER (PARTITION BY direction, COALESCE(payload->>'authorId', payload->>'author', '') ORDER BY id) AS rn
            FROM site.forum_mirror_jobs WHERE state = 'waiting' AND next_at <= $1::timestamptz AND op IN ('post', 'comment')),
        picked AS MATERIALIZED (
          SELECT j.id FROM ranked r JOIN site.forum_mirror_jobs j ON j.id = r.id
           -- Re-checked on the locked row itself (the reviewer's S4): a job another process claimed and
           -- committed after the ranking was made is not claimed again.
           WHERE j.state = 'waiting' AND j.next_at <= $1::timestamptz
           ORDER BY r.rn, j.id LIMIT ${BATCH} FOR UPDATE OF j SKIP LOCKED)
        UPDATE site.forum_mirror_jobs SET next_at = $2::timestamptz FROM picked WHERE site.forum_mirror_jobs.id = picked.id
        RETURNING site.forum_mirror_jobs.id, direction, op, source_key, payload, tries, created_at`, [iso(now()), iso(now() + LEASE_S * 1000)])).rows as Job[];
    // The creates run first within a pass (a removal of one of them, claimed in the same pass,
    // then finds its record); a removal whose create is still waiting waits for it (inDelete).
    // Reactions (task 78): their own share, claimed after every other job and run after them, so a
    // flood of reactions never delays a post, an edit or a removal.
    const reactions = await claimOthers(`op IN ('react', 'unreact')`, REACT_BATCH);
    const claimed = [...fairOrder(creates), ...others.sort((a, b) => Number(a.id) - Number(b.id)), ...reactions.sort((a, b) => Number(a.id) - Number(b.id))];
    for (const j of claimed) {
      const h = HANDLERS[`${j.direction}:${j.op}`];
      let r: Result;
      try { r = h ? await h(cfg, j) : { state: "skipped", reason: null }; } catch (e) {
        log.warn(`[forum-mirror] job ${j.id} (${j.direction} ${j.op}) stopped: ${e instanceof Error ? e.name : "error"}`);
        r = { state: "retry" };
      }
      await finish(j, r);
    }
    return claimed.length;
  }

  /** A finished job keeps ids and the author's id only: no words, no names. */
  const strip = (id: number, on: Query = q) => on(`UPDATE site.forum_mirror_jobs SET payload = (SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb)
      FROM jsonb_each(payload) AS e(k, v) WHERE k = ANY($2::text[]) AND (k <> 'author' OR jsonb_typeof(v) = 'string')) WHERE id = $1`, [id, KEEP_KEYS]);

  /** Past the queue's bound, the newest of the author holding the MOST are dropped (never an
   *  innocent's because one account filled it), and listed. */
  async function boundQueue() {
    // Reactions (task 78): their own bound, in ONE statement per side — a raid of thousands costs one
    // query, not one per job. The same fairness: each author's oldest are kept first, round-robin
    // across authors (row_number by author, then by that rank), and the newest past the bound go,
    // listed with the reason and stripped of everything but ids.
    for (const dir of ["out", "in"]) {
      await q(`UPDATE site.forum_mirror_jobs SET state = 'limited', reason = $3, done_at = $4::timestamptz,
          payload = (SELECT COALESCE(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(payload) AS e(k, v) WHERE k = ANY($5::text[]) AND (k <> 'author' OR jsonb_typeof(v) = 'string'))
        WHERE id IN (SELECT id FROM (SELECT id, row_number() OVER (ORDER BY rn, id) AS pos FROM (
            SELECT id, row_number() OVER (PARTITION BY COALESCE(payload->>'authorId', payload->>'author', '') ORDER BY id) AS rn
              FROM site.forum_mirror_jobs WHERE direction = $1 AND state = 'waiting' AND op = 'react') a) b WHERE pos > $2)`,
        [dir, REACT_QUEUE_MAX, REASONS.queueFull, iso(now()), KEEP_KEYS]);
    }
    // Posts and comments.
    for (const [ops, max] of [["'post', 'comment'", QUEUE_MAX]] as const) for (const dir of ["out", "in"]) {
      const total = Number((await q(`SELECT count(*)::int AS n FROM site.forum_mirror_jobs WHERE direction = $1 AND state = 'waiting' AND op IN (${ops})`, [dir])).rows[0]?.n ?? 0);
      const over: number[] = [];
      for (let k = 0; k < total - max && k < 1000; k++) {
        const r = (await q(`SELECT id FROM site.forum_mirror_jobs j WHERE direction = $1 AND state = 'waiting' AND op IN (${ops}) AND NOT (id = ANY($2::bigint[]))
            AND COALESCE(payload->>'authorId', payload->>'author', '') = (
              SELECT COALESCE(payload->>'authorId', payload->>'author', '') AS who FROM site.forum_mirror_jobs
               WHERE direction = $1 AND state = 'waiting' AND op IN (${ops}) AND NOT (id = ANY($2::bigint[]))
               GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 1)
          ORDER BY id DESC LIMIT 1`, [dir, over])).rows[0];
        if (!r) break;
        over.push(r.id as number);
      }
      for (const id of over) {
        await q(`UPDATE site.forum_mirror_jobs SET state = 'limited', reason = $2, done_at = $3::timestamptz WHERE id = $1`, [id, REASONS.queueFull, iso(now())]);
        await strip(id);
      }
    }
  }

  /** The removals of copied files. The site holds facts 1 and 3 of the delete rule — its own record
   *  (a message it mirrored in holds the file, by the event that shows it) and nothing else on the
   *  site using it — and asks THE BRIDGE, beside the homeserver, which holds fact 2: its own record of
   *  writing that file into that event as one of its own accounts, the event itself, and the
   *  homeserver's uploader (install/ooye/forum.js mediaDelete), and its media janitor (janitor.js, the one
   *  holder of the admin token) re-checks the uploader and deletes. Done only on the bridge's "deleted" or
   *  "gone"; anything it will not do goes to the by-hand list with its reason. Never given up while
   *  it may still be done; an end (by hand) when it cannot. */
  async function purgeMedia() {
    const rows = (await q(`SELECT m.mxc, m.matrix_event_id, m.tries,
          EXISTS (SELECT 1 FROM site.forum_mirror_items i WHERE i.id = m.item_id AND i.origin = 'discord') AS ours
        FROM site.forum_mirror_media m WHERE m.state = 'purge' AND m.next_at <= $1::timestamptz ORDER BY m.next_at LIMIT ${BATCH}`, [iso(now())])).rows;
    const byHand = (mxc: unknown, reason: string) => q(`UPDATE site.forum_mirror_media SET state = 'byhand', reason = $2 WHERE mxc = $1`, [mxc, reason]);
    const later = (mxc: unknown, reason: string | null, ms: number, tries?: number) =>
      q(`UPDATE site.forum_mirror_media SET reason = $2, next_at = $3::timestamptz, tries = COALESCE($4, tries) WHERE mxc = $1`, [mxc, reason, iso(now() + ms), tries ?? null]);
    for (const r of rows) {
      // Fact 1: the site's own record — a message it mirrored in holds the file, by its event.
      if (r.ours !== true || typeof r.matrix_event_id !== "string") { await byHand(r.mxc, REASONS.mediaNoRecord); continue; }
      // Fact 3: nothing else on the site uses it.
      if ((await q(REFERENCED_SQL, [r.mxc])).rows[0]?.used === true) { await byHand(r.mxc, REASONS.mediaReferenced); continue; }
      if (!relay.known) continue;
      if (!can("mediaDelete") || !d.transport.mediaDelete) { await later(r.mxc, REASONS.mediaNotOffered, 6 * 3_600_000); continue; }
      const got = await d.transport.mediaDelete({ key: `media:${String(r.mxc).slice(6, 280)}`, mxc: r.mxc as string, eventId: r.matrix_event_id, at: Date.now() }).catch(() => "unreachable" as const);
      const tries = Number(r.tries ?? 0) + 1;
      if (got === "deleted" || got === "gone") await q(`UPDATE site.forum_mirror_media SET state = 'purged', purged_at = $2::timestamptz, reason = NULL WHERE mxc = $1`, [r.mxc, iso(now())]);
      else if (got === "notOurs" || got === "refused") await byHand(r.mxc, REASONS.mediaNotBridge);
      else if (got === "unsupported") await byHand(r.mxc, REASONS.mediaUnsupported);
      else if (got === "off" || got === "notOffered") await later(r.mxc, REASONS.mediaNotOffered, 6 * 3_600_000);
      else if (got === "notAllowed") await later(r.mxc, REASONS.mediaNotAllowed, 5 * 60_000, tries);
      // The janitor's own hourly cap: a wait, not a failure — no try is spent toward the by-hand end.
      else if (got === "limited") await later(r.mxc, REASONS.mediaLimited, 15 * 60_000);
      else if (tries >= 20) await byHand(r.mxc, REASONS.mediaUnreachable);
      else await later(r.mxc, null, Math.min(30_000 * 2 ** Math.min(tries, 7), 3_600_000), tries);
    }
  }

  /** One pass: read both sides, then deliver. Does nothing while the mirror is off. */
  async function tickOnce(): Promise<{ ran: boolean; delivered: number }> {
    const cfg = await config();
    // Off (the default): one row read, and the bridge is not even asked.
    if (!cfg.usable) return { ran: false, delivered: 0 };
    await syncRelay(cfg).catch(() => null);
    // Never a wall: a failed catch-up is tried again by the next pass, and this one goes on.
    if (!caughtUp) caughtUp = await q(ERASE_UNSURE_EARLIER_SQL).then(() => true, () => { log.warn("[forum-mirror] the catch-up of earlier deletions' searches failed: tried again next pass"); return false; });
    await readSite(cfg);
    await readDiscord(cfg);
    await boundQueue();
    const delivered = await deliver(await config());
    await purgeMedia();
    // A send to Discord that may have landed without a record (its answer lost, its tries run out, or
    // stopped after an attempt: SEARCHED_SEND) is the ONLY record of a copy that may be there (it has
    // no item row): its words-free row (ids, author, times) is kept for as long as the account is, so
    // an erase years later still finds it and the privacy policy still counts it — until that erase
    // has queued its search (whose own row is then the record).
    // Never while the catch-up has not run (it failed this pass): the prune would delete the sends of
    // accounts deleted before this release that it has not yet queued a search for (a wrong "none").
    if (caughtUp) await q(`DELETE FROM site.forum_mirror_jobs j WHERE j.state <> 'waiting' AND j.created_at < $1::timestamptz
              AND NOT ${SEARCH_KEPT("j")}
              -- and never a send that could be the twin of a send the deletion may still look for
              -- (TWIN_GUARDED: every searched send, not only lost ones — the relay may answer any of
              -- them from its search; and one still out), by the same match as the twin check,
              -- TWIN_OF: the evidence lives as long as the send that may need it — its account, or
              -- while its erase waits (the review of f22a9b12). Only a KEPT send protects: two sends
              -- of deleted accounts whose erases finished do not hold each other for ever.
              AND NOT EXISTS (SELECT 1 FROM site.forum_mirror_jobs u
                   WHERE ${TWIN_GUARDED("u")}
                     AND ${TWIN_OF("j", { op: "u.op", key: "u.source_key", author: "COALESCE(u.payload->>'author', '')", root: "COALESCE(u.payload->>'root', '')", from: "u.created_at", to: "COALESCE(u.done_at, 'infinity'::timestamptz)", secs: "$2" })})`,
      [iso(now() - KEEP_DAYS * 86_400_000), LOST_TWIN_S]);
    return { ran: true, delivered };
  }

  return {
    /** Single-flight within the process; across processes the job claims and cursor moves are atomic. */
    tick(): Promise<{ ran: boolean; delivered: number }> {
      if (running) return running as Promise<{ ran: boolean; delivered: number }>;
      const p = tickOnce().finally(() => { running = null; });
      running = p;
      return p;
    },
    config,
    /** A new pairing, or the switch moved: positions start again at "now" on both sides, and
     *  whatever was waiting is dropped (never sent late). */
    async repair(by: string): Promise<void> {
      const st = await d.transport.status().catch(() => null);
      await q(`UPDATE site.forum_mirror SET paired_at = CASE WHEN enabled THEN $1::timestamptz ELSE NULL END, out_cursor = NULL, in_cursor = $2, updated_at = $1::timestamptz, updated_by = $3 WHERE id = 1`,
        [iso(now()), st?.head ?? 0, by]);
      // An account deletion's removals are never dropped: they wait for the mirror to be on again.
      await q(`UPDATE site.forum_mirror_jobs SET state = 'skipped', reason = $1, done_at = $2::timestamptz WHERE state = 'waiting' AND NOT (payload ? 'erase')`, [REASONS.switchedOff, iso(now())]);
      const cfg = await config();
      // On: the room's position is taken now, so a post made before the first pass is not missed.
      // (Nothing older than this position is ever read: new posts only.)
      if (cfg.enabled && cfg.roomId) {
        const head = await d.room.head(cfg.roomId).catch(() => null);
        if (head) await q(`UPDATE site.forum_mirror SET out_cursor = $1 WHERE id = 1 AND out_cursor IS NULL`, [head]);
      }
      // Off: the relay closes its Discord session now (on, it is set by the next pass).
      if (!cfg.enabled && st?.config?.on) await d.transport.configure({ ...st.config, on: false }).catch(() => false);
    },
  };
}

/** Each author's jobs oldest first, taken round-robin across authors (one flood never starves others).
 *  @test-only exported for its own case; deliver() is its caller */
export function fairOrder<T extends { id: number; op?: string; payload: Record<string, unknown> }>(jobs: T[]): T[] {
  const sorted = [...jobs].sort((a, b) => Number(a.id) - Number(b.id));
  // Only creates take turns; an edit or removal goes after them, in its own order, so it never runs
  // before the create of the same message (which would leave that create to publish it later).
  const creates = sorted.filter((j) => j.op === undefined || j.op === "post" || j.op === "comment");
  const rest = sorted.filter((j) => !creates.includes(j));
  const by = new Map<string, T[]>();
  for (const j of creates) {
    const k = String(j.payload?.authorId ?? j.payload?.author ?? "");
    const list = by.get(k) ?? [];
    list.push(j);
    by.set(k, list);
  }
  const out: T[] = [];
  for (let i = 0; out.length < creates.length; i++) for (const list of by.values()) if (list[i]) out.push(list[i]!);
  return [...out, ...rest];
}

export type ForumMirror = ReturnType<typeof createForumMirror>;
