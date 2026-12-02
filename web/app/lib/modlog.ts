import pool from "@/lib/db";

export type ModLogEntry = {
  // No DB CHECK backs this column — the union IS the contract, so anything
  // added here must also be understood by the mod-log readers.
  action:
    | "ban" | "timeout" | "unban" | "delete" | "purge" | "slowmode" | "slowmode_user"
    // Site-wide raid posture (v82). Unlike every other action these target the
    // SITE, not a user — `target` is the literal "site". HistorySection renders
    // unknown actions via its fallback branch, so adding here is safe; it has a
    // colour branch of its own so a site-wide lockdown doesn't read like a
    // routine delete.
    | "signups_disabled" | "signups_enabled"
    | "crosspost_disabled" | "crosspost_enabled"
    // v85. One action for both directions, with the threshold in the reason —
    // "min age 7d" and "min age off" are the same lever moving, and splitting
    // them into _enabled/_disabled would lose the NUMBER, which is the part a
    // post-raid review actually asks about.
    | "min_account_age_set"
    // v87. Re-grading a blocklist term at runtime. Target is the TERM, not a
    // user — the whole point is accountability for changing what the slur filter
    // does, and "who allowed this word" is the question a later review asks.
    // One action for both directions (the severity is in the reason) for the
    // same reason min_account_age_set is: /blacklist and /whitelist are the same
    // lever moving, and splitting them would lose the NUMBER.
    | "blocklist_override_set" | "blocklist_override_cleared"
    // v88. The link gate's posture. Site-wide like the raid levers, so `target`
    // is the literal "site"; the posture itself rides in the reason, because
    // "which of off/flag/hold" is the whole content of the action.
    | "link_gate_enabled" | "link_gate_disabled"
    // The mod kill switch (/api/mod/stream/end). Site-wide, so
    // `target` is the literal "site" and the ended session id rides in the
    // reason — so it is always known who ended the stream, even when the
    // poller re-opens a session moments later.
    | "stream_force_offline"
    // A mod setting someone's pronouns from their card or
    // `/pronouns @name`; the value (or "cleared") rides in the reason.
    // Admin Panel › Site › Community, Made outside the site (task 85): the owner's decision on a room
    // ban made by hand (target the account) or a room not in the panel (target the room id), one row
    // per room; the decision IS the action (community/outsideChanges.ts reads them).
    | "community_ban_kept" | "community_ban_lifted" | "community_room_left_out" | "community_room_adopted" | "community_decision_undone"
    | "pronouns_set"
    // The AI automod switch flipped from the Mod Panel; the lockdown's
    // levers (ingest per platform, sub-only chat) and its expiry. Site-wide: target "site";
    // the platforms / expiry ride in the reason.
    | "automod_enabled" | "automod_disabled"
    | "ingest_paused_set" | "sub_only_enabled" | "sub_only_disabled" | "lockdown_expiry_set" | "lockdown_reason_set"
    // A mod deleting someone's terminal password (`sudo passwd -d
    // name`) so they can run passwd for a new one — the promise in the message
    // passwd prints ("ask a mod to reset it for you").
    | "term_passwd_deleted"
    // A person's AI memory forgotten — written by stream-api memory.js,
    // never through appendModLog; listed so the readers' contract is complete.
    // performed_by = the admin, or the person themselves when they opted out.
    | "memory_forget"
    // A mod's announcement to everyone on the site; target is
    // the literal "site", the text rides in the reason.
    | "announce"
    // The mod role granted or removed (/mod, /unmod, the user card, the Admin Panel's
    // moderator list, or a permanent ban of a mod — reason "banned"). The newest of the two
    // per account is what the owner's client reads to take community room powers back.
    | "mod_granted" | "mod_revoked"
    // The Staff role (site.users.is_staff) given or taken on the Admin Panel's Staff list.
    | "staff_granted" | "staff_revoked"
    // The admin role given or taken (Admin Panel › Moderators › Admins, or `blackbranch user admin`
    // on the server, performed_by "blackbranch"). Never the last admin (adminRole.ts).
    | "admin_granted" | "admin_revoked"
    // An installed plugin's runtime switch moved by a mod (a bot paused or resumed). Site-wide:
    // target "site"; the plugin, the switch and its new value ride in the reason, written by the
    // plugin's own route — core never names a plugin.
    | "plugin_switch_set"
    // An installed plugin's setting changed (a bot's dials, its prompt text, what it knows). Site-
    // wide (target "site") unless the plugin's route names a person; what changed rides in the
    // reason, written by the plugin's own route — core never names a plugin.
    | "plugin_setting_set"
    // Two chat identities folded into one (Identity links): target = the survivor; the merged-away
    // identity (gone after the merge) rides in the reason. A report resolved: target = who it was
    // about. A held line released into chat: target = its sender. Rows built by modlogActions.ts.
    | "identity_merged" | "report_resolved" | "held_released"
    // A ban's "Delete message history" (banHistory.ts): target = the person; the window and the
    // community and site-chat counts ride in the reason ("1h · 3 community · 2 site chat").
    | "history_deleted"
    // An admin's nickname for a person set or cleared (ADR 0148; the nickname rides in the reason).
    // Written in one statement with the row (adminNicknameServer.ts), never through appendModLog;
    // api/mod/log shows these to admins only.
    | "nickname_set" | "nickname_cleared"
    // v188. A moderator's pause of the forum mirror (target "site"): nothing crosses while paused.
    | "forum_mirror_paused" | "forum_mirror_resumed"
    // v188. An admin ticked off a deleted account's copy on Discord the bridge could not remove
    // (Admin Panel › Site › Discord › Forum): target "site"; the Discord link (ids only) rides in the reason.
    | "forum_mirror_removed_by_hand"
    // v197 (task 112). A ban, timeout, unban or by-author removal made ON a platform, as the platform
    // reported it: written by stream-api (chat-mod.js), never through appendModLog; target = the
    // chatter's canonical id, performed_by "platform:<platform>". Never the site's own standing
    // (config/canonical-standing.mjs reads only ban/timeout/unban). And a moderator's Dismiss of the
    // offer to ban them everywhere (platformEvents.ts).
    | "platform_ban" | "platform_timeout" | "platform_unban" | "platform_removed" | "platform_ban_dismissed";
  target: string;
  by: string;
  durationMinutes?: number | null;
  expiresAt?: string | null;
  reason?: string | null;
  /** Groups a purge's site row with its platform_mod_actions fan-out rows. */
  batchId?: string | null;
};

// Append-only moderation audit trail in site.mod_log. Never throws — logging
// must not break a mod action — but a failed write is said loudly in the server log: a missing row
// is how "it didn't work" becomes unanswerable.
export async function appendModLog(entry: ModLogEntry) {
  try {
    await pool.query(
      `INSERT INTO site.mod_log
         (action, target_id, performed_by, duration_minutes, expires_at, reason, batch_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        entry.action,
        entry.target,
        entry.by,
        entry.durationMinutes ?? null,
        entry.expiresAt ?? null,
        entry.reason ?? null,
        entry.batchId ?? null,
      ]
    );
  } catch (e) {
    console.error(`[mod-log] write failed action=${entry.action} target=${entry.target} by=${entry.by}: ${(e as Error)?.message ?? e}`);
  }
}
