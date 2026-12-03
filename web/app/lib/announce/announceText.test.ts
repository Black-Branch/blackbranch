// The announcement's words and its Matrix content: the template, its placeholders, the empty-line
// rule, and the mention shape — the ping is the "@room" prefix plus m.mentions.room, and nothing
// else in the text can ping (the Discord bridge turns ANY written "@room" into @everyone).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  renderTemplate, templateProblem, platformWords, quietMentions, announcementContent, testText,
  MAX_TITLE,
} from "./announceText.ts";

const FACTS = { streamer: "Casey", title: "Tuesday news", platforms: ["Twitch", "YouTube"], link: "https://site.test", site: "Casey's place" };

// The bridge's own pattern for a written mention (OOYE 3.8.3 m2d/converters/event-to-message.js
// checkWrittenMentions, the pattern unchanged since 3.7): its first match of "room" is what becomes
// @everyone on Discord (the channel's mention role, when a server set one). Since 3.8 a written
// "@room" is ignored when m.mentions is there without room: the quiet body's `m.mentions: {}`.
const OOYE_WRITTEN = /(?:^|[^"[<>/A-Za-z0-9])@([A-Za-z][A-Za-z0-9._[\]()-]+):?/;
const bridgePings = (body: string) => OOYE_WRITTEN.exec(body)?.[1] === "room";

test("the default template: the streamer, the title, the platforms, the link", () => {
  assert.equal(renderTemplate(null, FACTS), "Casey is live: Tuesday news\nOn Twitch and YouTube\nhttps://site.test");
  assert.equal(renderTemplate("", FACTS), renderTemplate(null, FACTS));
  assert.equal(renderTemplate("{streamer} is live: {title}\nOn {platforms}\n{link}", FACTS), renderTemplate(null, FACTS), "the default the schema quotes");
});

test("a line whose placeholders are all empty is left out; a dangling separator is trimmed", () => {
  assert.equal(renderTemplate(null, { ...FACTS, title: null, platforms: [] }), "Casey is live\nhttps://site.test");
  assert.equal(renderTemplate("{site} — {title}\nWatch: {link}", { ...FACTS, title: "" }), "Casey's place\nWatch: https://site.test");
  // A line without placeholders always stays.
  assert.equal(renderTemplate("Hello\n{title}", { ...FACTS, title: null }), "Hello");
});

test("a template that cannot be used posts the default, never a broken line", () => {
  assert.equal(renderTemplate("{streamer} is {mood}", FACTS), renderTemplate(null, FACTS));
  assert.equal(renderTemplate("x".repeat(1001), FACTS), renderTemplate(null, FACTS));
});

test("platform words", () => {
  assert.equal(platformWords([]), "");
  assert.equal(platformWords(["Kick"]), "Kick");
  assert.equal(platformWords(["Twitch", "Kick"]), "Twitch and Kick");
  assert.equal(platformWords(["Twitch", "YouTube", "Kick"]), "Twitch, YouTube and Kick");
});

test("a long title is cut to MAX_TITLE; the template is bounded", () => {
  const out = renderTemplate("{title}", { ...FACTS, title: "x".repeat(500) });
  assert.equal(out.length, MAX_TITLE);
  assert.equal(templateProblem("y".repeat(1000)), null);
  assert.match(templateProblem("y".repeat(1001)) ?? "", /longer than 1000/);
});

test("an unknown placeholder is refused with the allowed list", () => {
  assert.equal(templateProblem("{streamer} is live: {title}\nOn {platforms}\n{link}"), null);
  assert.equal(templateProblem("{streamer} {title} {platforms} {link} {site}"), null);
  assert.match(templateProblem("{streamer} is {mood}") ?? "", /\{mood\}.*\{streamer\} \{title\} \{platforms\} \{link\} \{site\}/);
});

test("the ping: '@room ' first and m.mentions.room — the bridge sees it as @everyone", () => {
  const c = announcementContent("Casey is live", true);
  assert.deepEqual(c, { msgtype: "m.text", body: "@room Casey is live", "m.mentions": { room: true } });
  assert.ok(bridgePings(c.body));
});

test("no ping: no written @room anywhere, and an empty m.mentions (so clients notify nobody)", () => {
  const c = announcementContent("Casey is live", false);
  assert.deepEqual(c, { msgtype: "m.text", body: "Casey is live", "m.mentions": {} });
  // A typed @room / @everyone / @here in a template or an admin's text cannot ping either side.
  for (const typed of ["@room look", "hey @room", "@Room!", "@everyone now", "@here", "(@room)"]) {
    const q = announcementContent(typed, false);
    assert.ok(!bridgePings(q.body), `${typed} → ${q.body}`);
    assert.doesNotMatch(q.body, /@(room|everyone|here)\b/i);
    assert.deepEqual(q["m.mentions"], {});
  }
  // With the ping on, only the prefix pings: a typed one is quieted too.
  const both = announcementContent("@room twice", true);
  assert.equal(both.body.match(/@room/g)?.length, 1);
});

test("quietMentions keeps the words readable and leaves other @names alone", () => {
  assert.equal(quietMentions("@room").replace(/⁠/g, ""), "@room");
  assert.equal(quietMentions("mail me@site.test, ask @casey"), "mail me@site.test, ask @casey");
});

test("the Test line is marked as one and never pings", () => {
  const t = testText("Casey's place");
  assert.match(t, /^Test: /);
  assert.ok(!bridgePings(announcementContent(t, false).body));
});
