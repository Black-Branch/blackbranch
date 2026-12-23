// Source scan: homeCache imports pool through @/lib/db, so it cannot load in
// node; the wiring of the loaders through the shared readers is what this pins.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./testSource.ts";

const src = stripComments(readFileSync(join(import.meta.dirname, "homeCache.ts"), "utf8"));

test("ONE 60s single-flight cache over buildHomePayload, read by getHomePayload", () => {
  assert.match(src, /homeBodyCache<HomePayload,/);
  assert.match(src, /buildHomePayload\(\{/);
  assert.match(src, /export function getHomePayload\(asked: HomeChoices = DEFAULT_CHOICES\): Promise<HomePayload> \{\s*return Promise\.all\(\[cache\.get\(\)\.then\(\(r\) => withChoices\(r\.choicesOk \? \{ \.\.\.r\.body, choices: r\.choices \} : \{ \.\.\.r\.body, choices: undefined, choicesUnknown: true \}, asked\)\), getHomeHighlights\(\)\.catch\(\(\) => null\)\]\)\s*\.then\(\(\[p, highlights\]\) => \(\{ \.\.\.p, highlights, leaderboard: \{ on: !instanceBool\("leaderboard\.off"\), hidden: instanceList\("leaderboard\.hidden"\) \} \}\)\);\s*\}/,
    "the Leaderboard's settings and the Highlights are laid over at every answer, never cached with the body");
  assert.match(src, /import \{ getHomeHighlights \} from "@\/app\/lib\/homeHighlightsServer"/);
});

test("every widget's loader is wired through the shared readers, never a second copy", () => {
  assert.match(src, /status: \(\) => getStreamStatus\(\)\.then\(\(s\) => \{\s*if \(!streamStatusFresh\(\)\) throw new Error\("status not fresh"\);\s*return statusFromStream\(s\);\s*\}\)/);
  assert.match(src, /cacheable: data\.status !== null && boardsWarm\(data\.boards\)/, "a body built while the boards are still warming is served but not remembered");
  assert.match(src, /lastStream: \(\) => getLastStream\(pool\)/);
  // Each list carries its widget's largest size; the widget shows its own count.
  assert.match(src, /news: \(\) => \{ kickRefresh\(\); return listItems\(\{ limit: HOME_LIST_MAX\.news \}\)\.then\(\(items\) => newsFromRss\(items, HOME_LIST_MAX\.news\)\); \}/);
  assert.match(src, /vods: \(\) => pastStreams\(\)\.then\(\(v\) => v\.slice\(0, HOME_LIST_MAX\.vods\)\)/);
  assert.match(src, /threads: \(\) => forumReader\.rooms\(\)/);
  assert.match(src, /, HOME_LIST_MAX\.threads\)\),\s*\}\);/, "threads capped at the largest size");
  assert.doesNotMatch(src, /loadHighlights/, "the Highlights are never a loader of the 60 s body");
  // The sign-in logos (the Home tab): the set-up platforms, Patreon's secret read from stream-api's snapshot.
  assert.match(src, /platforms: homeSignInPlatforms,/);
  assert.match(src, /export async function homeSignInPlatforms\(\): Promise<string\[\]> \{[\s\S]{0,400}homePlatforms\(\{[\s\S]{0,300}patreon: snap\?\.self\?\.\["patreon\.webhookSecret"\]\?\.display != null/);
});

test("the Leaderboard's part comes from boards.ts's own caches, awaited only inside its settled loader", () => {
  assert.match(src, /import \{ getBoards \} from "@\/app\/lib\/boards"/);
  assert.match(src, /boards: \(\) => getBoards\(\),/);
  assert.equal((src.match(/getBoards\(\)/g) ?? []).length, 1, "one call, inside the loader");
});

test("the page's copy races a timer and never rejects", () => {
  assert.match(src, /Promise\.race\(\[\s*getHomePayload\(asked\)\.catch\(\(\) => null\),\s*new Promise<null>/);
});

test("the money board never rides this body", () => {
  assert.doesNotMatch(src, /bot\/top/);
  assert.doesNotMatch(src, /support/);
  assert.match(src, /\}\s*$/); // END anchor
});

test("task 102: a person's order, forum and source are answered from caches keyed only by values this install has — the default is the shared body's own list", () => {
  assert.match(src, /const \{ c, chosen, known \} = choicesAnswer\(asked, p\.choices\);/, "unknown forum or feed = the default, before any key is made (choicesAnswer, executed in homeChoices.test.ts)");
  // Third review F4: the lists unknown, no new key from an unchecked value — only a list already made.
  assert.match(src, /known \|\| m\.has\(key\) \? make\(\) : null/);
  assert.match(src, /if \(!chosen\) return \{ \.\.\.p, chosen \};/, "the defaults: the shared body as it is");
  assert.match(src, /const key = `\$\{c\.sort\}:\$\{c\.forum\}`;/);
  assert.match(src, /topThreads\([\s\S]{0,160}HOME_LIST_MAX\.threads, c\.sort\)/, "the card's largest size, in the chosen order");
  assert.match(src, /listItems\(\{ limit: HOME_LIST_MAX\.news, feedId: feed\.id, strict: true \}\)/);
  assert.match(src, /already\(threadLists, `\$\{c\.sort\}:\$\{c\.forum\}`, known, \(\) => threadsFor\(c\)\)\?\.catch\(\(\) => null\) \?\? null/, "a failed list is that card's null");
  assert.match(src, /already\(newsLists, c\.source, known, \(\) => newsFor\(c\.source\)\)\?\.catch\(\(\) => null\) \?\? null/);
  assert.match(src, /withChoices\(r\.choicesOk \? \{ \.\.\.r\.body, choices: r\.choices \}/, "the install's forums and feeds ride every answer that read them (choicesOk is read)");
});

test("second review: the body and the install's choices are cached APART (homeBodyCache.ts, executed in its own test): a failed forum / feed read never makes the body uncacheable; a strict news read never remembers a failure, and a silent feed's empty list is remembered", () => {
  assert.match(src, /const cache = homeBodyCache<HomePayload, NonNullable<HomePayload\["choices"\]>>\(\{ choices: loadChoices, none: \{ forums: \[\], feeds: \[\] \}, body: async \(\) => \{/);
  assert.match(src, /return \{ data, cacheable: data\.status !== null && boardsWarm\(data\.boards\) \};/, "the body's cacheability is its own");
  assert.match(src, /const \[rooms, feeds\] = await Promise\.all\(\[forumReader\.rooms\(\), listFeeds\(\)\]\);/, "a failed forum read rejects, not 'no forums'");
  assert.match(src, /listItems\(\{ limit: HOME_LIST_MAX\.news, feedId: feed\.id, strict: true \}\)/);
  assert.match(src, /return \{ data: newsFromRss\(items, HOME_LIST_MAX\.news\), cacheable: true \};/);
});
