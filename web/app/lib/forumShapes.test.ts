// The shapes the Forums tab writes and the reader reads back — round trips, so a writer and its
// reader cannot drift — and the list's hold while its reader is scrolled down.
import { test } from "node:test";
import assert from "node:assert/strict";
import { threadRelation, threadReplyTo } from "./matrixThreads.ts";
import { answersTo } from "./forumAttachments.ts";
import { heldOrder, type ForumPostView } from "./forumModel.ts";
import { readFileSync } from "node:fs";
import { stripComments } from "./testSource.ts";

test("a reply to a comment is a REAL reply in the thread; an ordinary comment only falls back", () => {
  const r = threadReplyTo("$root", "$c1");
  assert.deepEqual(r, { rel_type: "m.thread", event_id: "$root", is_falling_back: false, "m.in_reply_to": { event_id: "$c1" } });
  assert.equal(answersTo({ "m.relates_to": r }), "$c1");
  assert.equal(answersTo({ "m.relates_to": threadRelation("$root", "$c1") }), null, "the fallback names no one");
  // A reply outside a thread (a room's Reply) is real too.
  assert.equal(answersTo({ "m.relates_to": { "m.in_reply_to": { event_id: "$x" } } }), "$x");
});

const post = (id: string, lastTs: number): ForumPostView => ({
  roomId: "!r", roomName: "C", id, sender: "@a:x", senderName: "a", senderAvatar: null, title: id, preview: "", body: "", formatted: null,
  tags: [], thumbnail: null, replyCount: 0, lastTs, postedTs: 1, score: 0, myVote: null, pinned: false, removed: false,
});

test("held: the order being read stays; numbers update in place; new and moved posts wait behind the pill", () => {
  const before = [post("a", 3), post("b", 2), post("c", 1)];
  assert.deepEqual(heldOrder(before, null).posts.map((p) => p.id), ["a", "b", "c"], "not held: the live order");
  const frozen = ["a", "b", "c"];
  // A comment on c moves it to the top of "active"; a new post d arrives; b's score changes.
  const live = [post("d", 9), { ...post("c", 5) }, post("a", 3), { ...post("b", 2), score: 7 }];
  const held = heldOrder(live, frozen);
  assert.deepEqual(held.posts.map((p) => p.id), ["a", "b", "c"], "nothing moves under the reader");
  assert.equal(held.posts[1]!.score, 7, "but the numbers are current");
  assert.equal(held.waiting, 2, "one new post + the order changed");
  // A post that was removed outright cannot hold its place.
  assert.deepEqual(heldOrder([post("a", 3), post("c", 1)], frozen).posts.map((p) => p.id), ["a", "c"]);
  assert.equal(heldOrder(before, frozen).waiting, 0, "nothing new, nothing moved");
});

test("the media route lends the reader's token only to a request with no token of its own", () => {
  const src = stripComments(readFileSync(new URL("../api/matrix/media/[...path]/route.ts", import.meta.url), "utf8"));
  const at = src.indexOf("forumReader.media(");
  assert.ok(at > 0, "the forum fallback is gone");
  assert.equal(src.split("forumReader.media(").length, 2, "one call site");
  assert.match(src.slice(Math.max(0, at - 200), at), /if \(!token && server && mediaId\) \{/, "only signed out, only a full media path");
  // Vacuity: the scan reached the END of the route.
  assert.match(src, /return new Response\(null, \{ status: 404 \}\);\s*\}\s*$/);
});
