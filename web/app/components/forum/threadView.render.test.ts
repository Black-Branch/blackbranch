import "../../lib/testInstallValues.ts"; // the test build's bridge template: which ids are Discord bridge accounts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "../../lib/testTsx.ts";
import type { ForumReplyView, ForumThreadView } from "../../lib/forumModel.ts";
const { ThreadView } = await import("./ThreadView.tsx");

// The Forums tab's thread from the server model, through the community row's parts: what a
// reader SEES — signed out included (no client, no actions, everything readable).
const PARTS = { content: {}, edited: false, reactions: [], attachments: [] };
const root = {
  roomId: "!r", roomName: "Content", id: "$root", sender: "@m:site.test", senderName: "morgan", senderAvatar: null,
  title: "Stream lead-up videos", preview: "A few ideas", body: "A few ideas for the pre-stream.",
  formatted: "<p>A few <b>ideas</b> for the pre-stream.</p>", tags: ["ideas"], thumbnail: null, replyCount: 1, lastTs: 2,
  postedTs: 1, score: 0, myVote: null, pinned: false, removed: false, ...PARTS,
  content: { msgtype: "m.text", body: "A few ideas for the pre-stream.", format: "org.matrix.custom.html", formatted_body: "<p>A few <b>ideas</b> for the pre-stream.</p>" },
  description: "A few ideas for the pre-stream.",
};
const reply = (o: Partial<ForumReplyView> = {}): ForumReplyView => ({
  id: "$r1", sender: "@b:site.test", senderName: "bram", senderAvatar: null, body: "this one first", formatted: null, ts: 2,
  ...PARTS, content: { msgtype: "m.text", body: "this one first" }, replyTo: null, score: 2, myVote: null, ...o,
});
const t = (o: Partial<ForumThreadView> = {}): ForumThreadView => ({ root, replies: [reply()], canModerate: false, ...o });
const noop = () => {};
const render = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(ThreadView, { loading: false, error: false, composer: null, userColors: {}, ...props } as never));

test("renders the root with its HTML body sanitised, the replies, and the composer slot", () => {
  const out = render({ thread: t(), composer: createElement("p", null, "COMPOSER"), onBack: noop });
  assert.match(out, /Stream lead-up videos/);
  // sanitizeMatrixHtml degrades to plain text when there is no DOMParser (the server render).
  assert.match(out, /A few ideas for the pre-stream\./);
  assert.match(out, /bram/);
  assert.match(out, /this one first/);
  assert.match(out, /COMPOSER/);
  assert.match(out, /aria-label="Back"/);
});

test("loading and failure read as such; a removed post says so; a thread with no replies invites the first one", () => {
  assert.match(render({ thread: null, loading: true }), /Loading/);
  assert.match(render({ thread: null, error: true }), /Couldn/);
  assert.match(render({ thread: null, gone: true }), /This post was removed/);
  assert.match(render({ thread: t({ replies: [] }) }), /No replies yet/);
});

test("a hostile formatted body cannot script", () => {
  const evil = { ...root, content: { ...root.content, formatted_body: `<p>hi</p><script>alert(1)</script><img src=x onerror=alert(1)>` }, formatted: "<p>hi</p>" };
  const out = render({ thread: t({ root: evil }) });
  assert.doesNotMatch(out, /<script/);
  assert.doesNotMatch(out, /onerror/);
});

test("a comment's picture shows in place, through the media proxy, with its caption — signed in, or from Discord", () => {
  const pic = reply({ content: { msgtype: "m.image", body: "look at this", filename: "cat.png", url: "mxc://site.test/Cat123", info: { w: 400, h: 300, mimetype: "image/png" } } });
  const out = render({ thread: t({ replies: [pic] }), viewer: { matrixId: "@me:site.test", canModerate: false } });
  assert.match(out, /\/api\/matrix\/media\/thumbnail\/site\.test\/Cat123/);
  assert.match(out, /look at this/, "the words are the picture's caption");
  const fromDiscord = render({ thread: t({ replies: [{ ...pic, sender: "@discord_100000000000000001:example.tv" }] }) });
  assert.match(fromDiscord, /site\.test\/Cat123/, "a bridge account's picture is public, as its words are");
});

test("signed out, a site account's picture says Sign in to see it — its caption stays, nothing is fetched", () => {
  const pic = reply({ content: { msgtype: "m.image", body: "look at this", filename: "cat.png", url: "mxc://site.test/Cat123" } });
  const out = render({ thread: t({ replies: [pic] }) });
  assert.match(out, /data-media-locked=""/);
  assert.match(out, /Sign in to see it/);
  assert.match(out, /look at this/);
  assert.doesNotMatch(out, /Cat123/);
});

test("a Discord message's later files show under the first", () => {
  const first = reply({ sender: "@discord_100000000000000001:example.tv", content: { msgtype: "m.image", body: "a.png", url: "mxc://site.test/A1" }, attachments: [{ id: "$a2", content: { msgtype: "m.image", body: "b.png", url: "mxc://site.test/B2" } }] });
  const out = render({ thread: t({ replies: [first] }) });
  assert.match(out, /site\.test\/A1/);
  assert.match(out, /data-attachment="\$a2"[\s\S]*site\.test\/B2/);
});

test("reactions show with counts for everyone, the viewer's own lit", () => {
  const r = reply({ reactions: [{ key: "👍", count: 3, mine: "$myReaction", mxc: null, senders: ["@me:site.test"] }] });
  const out = render({ thread: t({ replies: [r] }), viewer: { matrixId: "@me:site.test", canModerate: false } });
  assert.match(out, /data-reaction-key="👍"/);
  assert.match(out, /aria-pressed="true"/);
  assert.match(out, />3</);
  const signedOut = render({ thread: t({ replies: [{ ...r, reactions: [{ ...r.reactions[0]!, mine: null }] }] }) });
  assert.match(signedOut, /aria-pressed="false"/, "signed out sees the pill, never as theirs");
});

test("a reply to a comment shows whom it answers as the room's quote line; a deleted target says so", () => {
  const first = reply({ id: "$c1", senderName: "casey", sender: "@c:site.test", content: { msgtype: "m.text", body: "pineapple belongs on pizza" }, body: "pineapple belongs on pizza" });
  const answer = reply({ id: "$c2", replyTo: "$c1", content: { msgtype: "m.text", body: "> <@c:site.test> pineapple belongs on pizza\n\nit does not" } });
  const out = render({ thread: t({ replies: [first, answer] }) });
  assert.match(out, /data-quote=""[\s\S]*casey[\s\S]*pineapple belongs on pizza/);
  assert.match(out, /it does not/);
  assert.doesNotMatch(out, /&gt; &lt;@c:site\.test&gt;/, "the reply fallback is stripped from the body");
  const orphan = render({ thread: t({ replies: [reply({ id: "$c3", replyTo: "$gone" })] }) });
  assert.match(orphan, /Reply to a deleted comment/);
});

test("a deleted post with comments keeps its place as [removed]: no words, no author", () => {
  const removed = { ...root, removed: true, title: "[removed]", sender: "", senderName: "", content: {}, description: "" };
  const out = render({ thread: t({ root: removed }) });
  assert.match(out, /\[removed\]/);
  assert.doesNotMatch(out, /morgan/);
  assert.match(out, /this one first/, "the comments keep their place");
});

test("an edited comment carries the room's (edited) mark", () => {
  const out = render({ thread: t({ replies: [reply({ edited: true })] }) });
  assert.match(out, /\(edited\)/);
});

test("comments carry the vote control the posts carry", () => {
  const out = render({ thread: t() });
  assert.match(out, /aria-label="Upvote"|title="Upvote"|Upvote/);
});
