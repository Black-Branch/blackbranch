// Every rule the Forums tab offers, run: own vs someone else's, a moderator vs a member, signed out.
// The homeserver is the real guard (an edit counts only from its sender — forumReader.test.ts; a
// redaction needs the power); these pin what the menu OFFERS, so it never offers more than a room.
import { test } from "node:test";
import assert from "node:assert/strict";
import { canDelete, canEdit, canVote, type ForumViewer } from "./forumPermissions.ts";
import { applyThreadJoins, mayModerate } from "./forumJoins.ts";
import type { ReaderThread } from "./forumReader.ts";

const ME = "@me:site.test";
const OTHER = "@other:site.test";
const member: ForumViewer = { matrixId: ME, canModerate: false };
const mod: ForumViewer = { matrixId: ME, canModerate: true };
const out: ForumViewer = { matrixId: null, canModerate: false };
const text = (sender: string, extra: Record<string, unknown> = {}) => ({ sender, content: { msgtype: "m.text", body: "x" }, ...extra });
const picture = (sender: string) => ({ sender, content: { msgtype: "m.image", body: "a.png", url: "mxc://s/a" } });

test("edit: your own post and comment; never someone else's — not even a moderator's power edits", () => {
  assert.equal(canEdit(member, text(ME)), true);
  assert.equal(canEdit(member, text(OTHER)), false);
  assert.equal(canEdit(mod, text(OTHER)), false, "power deletes; it never puts words in someone's mouth");
  assert.equal(canEdit(out, text(ME)), false);
});

test("edit: your own picture comment too — its caption; the file stays (buildEditContent) — and never a removed post", () => {
  assert.equal(canEdit(member, picture(ME)), true);
  assert.equal(canEdit(member, picture(OTHER)), false);
  assert.equal(canEdit(member, text(ME, { removed: true })), false, "a removed post has nothing to edit");
});

test("delete: your own; anyone's for a moderator; nothing signed out", () => {
  assert.equal(canDelete(member, text(ME)), true);
  assert.equal(canDelete(member, text(OTHER)), false);
  assert.equal(canDelete(mod, text(OTHER)), true);
  assert.equal(canDelete(out, text(ME)), false);
  assert.equal(canDelete(mod, text(OTHER, { removed: true })), false);
});

test("vote: signed in only; your own message keeps its fixed +1", () => {
  assert.equal(canVote(member, text(OTHER)), true);
  assert.equal(canVote(member, text(ME)), false);
  assert.equal(canVote(out, text(OTHER)), false);
});

test("mayModerate: power at the redact level or above; a signed-out reader or unreadable levels never", () => {
  const pl = { users: { [ME]: 50, [OTHER]: 49 }, usersDefault: 0, redact: 50 };
  assert.equal(mayModerate(pl, ME), true);
  assert.equal(mayModerate(pl, OTHER), false, "one below the level");
  assert.equal(mayModerate(pl, "@new:site.test"), false, "the default");
  assert.equal(mayModerate({ ...pl, usersDefault: 50 }, "@new:site.test"), true, "a room whose default reaches it");
  assert.equal(mayModerate(pl, null), false);
  assert.equal(mayModerate(null, ME), false);
});

test("applyThreadJoins: one tally for posts AND comments; `mine` is the viewer's own reaction; moderation per viewer", () => {
  const parts = { content: {}, edited: false, attachments: [] };
  const t: ReaderThread = {
    root: { roomId: "!r", roomName: "C", id: "$root", sender: OTHER, senderName: "o", senderAvatar: null, title: "t", preview: "", body: "", formatted: null, tags: [], thumbnailMxc: null, replyCount: 1, lastTs: 1, postedTs: 1, removed: false, description: "", ...parts },
    replies: [{ id: "$c1", sender: OTHER, senderName: "o", senderAvatar: null, body: "b", formatted: null, ts: 2, replyTo: null, ...parts }],
    reactions: [
      { type: "m.reaction", redacted: false, sender: ME, id: "$mine", content: { "m.relates_to": { rel_type: "m.annotation", event_id: "$c1", key: "👍" } } },
      { type: "m.reaction", redacted: false, sender: OTHER, id: "$theirs", content: { "m.relates_to": { rel_type: "m.annotation", event_id: "$c1", key: "👍" } } },
      { type: "m.reaction", redacted: true, sender: OTHER, id: "$undone", content: { "m.relates_to": { rel_type: "m.annotation", event_id: "$root", key: "🎲" } } },
    ],
    power: { users: { [ME]: 50 }, usersDefault: 0, redact: 50 },
  };
  const joins = { scores: new Map([["$root", 3], ["$c1", -2]]), myVotes: new Map<string, -1 | 1>([["$c1", -1]]), pins: new Set<string>() };
  const v = applyThreadJoins(t, joins, ME);
  assert.equal(v.root.score, 3);
  assert.equal(v.replies[0]!.score, -2);
  assert.equal(v.replies[0]!.myVote, -1);
  assert.deepEqual(v.replies[0]!.reactions.map((r) => [r.key, r.count, r.mine]), [["👍", 2, "$mine"]]);
  assert.deepEqual(v.root.reactions, [], "an undone reaction is gone");
  assert.equal(v.canModerate, true);
  const anon = applyThreadJoins(t, { ...joins, myVotes: new Map() }, null);
  assert.equal(anon.replies[0]!.reactions[0]!.mine, null, "signed out: nothing is theirs");
  assert.equal(anon.canModerate, false);
  assert.equal(anon.replies[0]!.myVote, null);
  assert.equal("power" in anon || "reactions" in (anon as Record<string, unknown>), false, "the raw power levels and reaction list stay on the server");
});
