// The privacy page names every personal-data field the site stores (the bio and
// the sign-up answers are personal data: they are named in /legal). Prose, so a
// source scan with an END anchor.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("/legal names the bio under Account & profile", () => {
  const src = fs.readFileSync(path.join(process.cwd(), "app/legal/LegalDocument.tsx"), "utf8");
  const start = src.indexOf("Account &amp; profile:");
  assert.notEqual(start, -1, "the Account & profile item moved");
  const item = src.slice(start, src.indexOf("</li>", start));
  for (const word of ["display name", "pronouns", "bio", "banner", "status line"]) {
    assert.ok(item.includes(word), `Account & profile item does not name "${word}"`);
  }
  assert.ok(src.trimEnd().endsWith("}"), "END anchor: page.tsx ends with a closing brace");
});

// Task 109: the privacy policy's Discord sentences (LegalDocument.tsx: the mirror on, or off with copies
// still on Discord). Each clause is held to the CODE that makes it true (fix round, L3: not to a
// comment); a change to one of those lines fails here, and the policy is read again.
const read = (rel: string) => {
  const src = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
  assert.match(src.trimEnd(), /[}`;]$/, `END anchor: ${rel} read to its end`);
  return src;
};
test("/legal's forum-mirror deletion sentences: each clause is the code that makes it true", () => {
  const del = read("app/lib/accountDeletion.ts");
  const mirror = read("app/lib/forumMirror/mirror.ts");
  const bridge = fs.readFileSync(path.join(process.cwd(), "..", "install", "ooye", "forum.js"), "utf8");
  assert.ok(bridge.length > 1000, "the bridge's forum code was read");

  // "deleting your account also deletes the copies of your posts there": the erase queues a removal of
  // every copy the site published for the account (its own copies only: origin 'site', not removed yet),
  // and of every send whose answer was lost; the mirror's delivery sends each removal to Discord.
  assert.match(del, /\["forumMirrorRemovals", ERASE_REMOVALS_SQL\],/);
  assert.match(del, /\["forumMirrorUnsure", ERASE_UNSURE_SQL\],/);
  assert.match(mirror, /export const ERASE_REMOVALS_SQL = `INSERT INTO site\.forum_mirror_jobs \(direction, op, source_key, payload\)\s+SELECT 'out', 'delete', 'erase:' \|\| i\.matrix_event_id, jsonb_build_object\('redacts', i\.matrix_event_id, 'erase', true\)\s+FROM site\.forum_mirror_items i\s+WHERE i\.origin = 'site' AND i\.removed_at IS NULL AND i\.content->>'author' = \$1/);
  assert.match(mirror, /const gone = p\.erase === true && it\.origin === "site" \? true : await removedOnSite\(cfg, p\.redacts\);/);
  assert.match(mirror, /const a = await d\.transport\.discord\(\{ key: `out:\$\{j\.source_key\}`, op: "delete", threadId: it\.discord_thread_id, messageId: it\.discord_message_id/);

  // "the title of a post you started and other people's replies to it, where Discord does not let the
  // site remove the whole post": the bridge removes the whole post (the thread) only when Discord lets
  // it; otherwise it falls through to removing the post's own first message.
  assert.match(bridge, /if \(op\.op === "delete" && op\.messageId === op\.threadId\) \{\s*const t = await discord\("DELETE", `\/channels\/\$\{op\.threadId\}`\)\s*if \(t\.status === 200 \|\| t\.status === 404\) return \{ ok: true, threadId: op\.threadId, messageId: op\.messageId, whole: true \}\s*\}/);
  assert.match(bridge, /: await discord\("DELETE", p, undefined, \{ auth: false \}\)/, "the fall-through removes the one message by the mirror's own webhook");

  // "any copy the site can no longer find, until an admin removes it": a removal the bridge refuses or
  // cannot prove its own becomes one of the reasons only an admin ends, by removing it by hand.
  assert.match(mirror, /export const ADMIN_REMOVAL_REASONS = \[REASONS\.refusedRemoval, REASONS\.unprovable, REASONS\.lostRecord, REASONS\.searchTooLong, REASONS\.ambiguousCopy\] as const;/);
  assert.match(mirror, /const eraseAnswer = \(a: RelayAnswer\): Result =>\s*!a\.ok && a\.outcome === "refused" \? \{ state: "refused", reason: a\.why === "notOurs" \? REASONS\.unprovable : REASONS\.refusedRemoval \}/);
  assert.match(read("app/lib/forumMirror/mirrorAdmin.ts"), /export async function removedByHandResponse\(/, "the admin's own way to end it");

  // "Posts you wrote on Discord itself stay until you remove them there": the erase removes the site's
  // copies only (origin 'site', above), and a removal on Discord comes back in as a delete.
  assert.match(mirror, /case "delete": return sn\.test\(e\.messageId\) \? addJob\("in", "delete"/);

  // "the next time that copying runs": the erase list queues the removals whatever the switch says (no
  // switch is read in accountDeletion.ts), a pass does nothing while the mirror is off, and switching it
  // on or pairing it again drops every waiting job EXCEPT a deletion's removals.
  assert.doesNotMatch(del, /forum_mirror WHERE|\.enabled/, "the deletion does not read the mirror's switch");
  assert.match(mirror, /if \(!cfg\.usable\) return \{ ran: false, delivered: 0 \};/);
  assert.match(mirror, /SET state = 'skipped', reason = \$1, done_at = \$2::timestamptz WHERE state = 'waiting' AND NOT \(payload \? 'erase'\)/);
  // The same, run on a real database: an erase while off sends nothing and waits; back on, both copies go.
  const run = read("app/lib/forumMirror/mirror.db.test.ts");
  assert.match(run, /test\("mirror_erase_removes_discord_copies: [^"]*while the mirror is off or the bridge is down they wait[^"]*a re-pairing never drops them"[\s\S]*?assert\.equal\(w\.discordCalls\(\)\.filter\(\(o\) => o\.op === "delete"\)\.length, 0, "off: nothing is sent"\);/);

  // The sentence itself is fixed text (2026-11-29): nothing reads the mirror's state to choose it.
  const page = read("app/legal/LegalDocument.tsx");
  assert.match(page, /If this site copies forum posts to Discord,\s+deleting your account also deletes the copies of your posts there the next time that copying runs\./);
  assert.doesNotMatch(page, /facts\.forumMirror/);
});

test("the Delete screen no longer calls the policy's Discord sentence a gap", () => {
  const screen = fs.readFileSync(path.join(process.cwd(), "app/components/DeleteAccount.tsx"), "utf8");
  assert.ok(screen.includes("const KEPT = ["), "anchor: the screen's KEPT list");
  assert.doesNotMatch(screen, /a gap for the legal text/);
});
