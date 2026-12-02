// The forum relay's two rules (install/ooye/forum.js, its header): OWNERSHIP — every edit or
// removal on Discord is reached only after the ONE ownership function (oursOnDiscord) said the
// message is the mirror's; ERASE COMPLETION — the lost-send search reports "nothing there" only
// after every lookup was answered. A source scan: a new DELETE or PATCH that bypasses the
// ownership check, or a search that reports done on a failed lookup, fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const raw = readFileSync(path.join(here, "ooye/forum.js"), "utf8");
// Line comments out (the scan reads the code, not what it says about itself).
const src = raw.split("\n").map((l) => (/^\s*\/\//.test(l) ? "" : l)).join("\n");

test("the two rules are written at the top of forum.js", () => {
  assert.match(raw, /THE TWO RULES[\s\S]*OWNERSHIP —[\s\S]*ERASE COMPLETION —/);
});

test("every DELETE or PATCH to Discord is reached only through the ownership check", () => {
  const calls = [...src.matchAll(/discord\("(DELETE|PATCH)"/g)];
  assert.ok(calls.length >= 5, `only ${calls.length} edits/removals found: the scan is reading nothing`);
  // A method chosen by an expression would hide a removal from this scan: every call names its method.
  assert.deepEqual([...src.matchAll(/(?<!function )\bdiscord\((?!")/g)].map((x) => src.slice(x.index, x.index + 40)), [], "every Discord call names its method literally");
  for (const m of calls) {
    const before = src.slice(0, m.index);
    // The ONE exception (task 78): the bot's own reaction (`@me`) — never anyone else's — on a
    // message in a post of a paired forum, inside reactOnDiscord after that check.
    const own = /async function reactOnDiscord[\s\S]*?\n {2}\}/.exec(src);
    if (m[1] === "DELETE" && own && m.index > own.index && m.index < own.index + own[0].length) {
      assert.match(src.slice(m.index, m.index + 40), /^discord\("DELETE", own\)/);
      assert.match(own[0], /const own = `\/channels\/\$\{op\.threadId\}\/messages\/\$\{op\.messageId\}\/reactions\/\$\{enc\}\/@me`/, "only the bot's own reaction");
      assert.ok(own[0].indexOf("await inMirroredForum(op.threadId)") < own[0].indexOf('discord("DELETE"'), "only in a paired forum's post, checked first");
      assert.match(own[0], /if \(!where\) return/);
      continue;
    }
    // The op branch it is in: the last `if (op.op === ...` before it.
    // The op branch: the last top-level `if (op.op === ...` of discordOpOnce (four spaces in).
    const branch = before.lastIndexOf('\n    if (op.op === "');
    assert.ok(branch > 0, `a ${m[1]} outside any op branch`);
    const body = before.slice(branch);
    assert.match(body, /const mine = await oursOnDiscord\(/, `a ${m[1]} not behind oursOnDiscord`);
    assert.match(body, /if \(!mine(\b| \|\|)/, `a ${m[1]} whose ownership answer is not checked`);
  }
  // The ownership function adopts nothing before the bot knows who it is.
  const ensure = /async function ensureWebhook[\s\S]*?\n {2}\}/.exec(src)?.[0] ?? "";
  assert.ok(ensure.indexOf("whoAmI()") > 0 && ensure.indexOf("whoAmI()") < ensure.indexOf("ownHook("), "adoption only after the bot's own ids are known");
  assert.match(src, /const madeByUs = \(w\) => [^\n]*w\.user\?\.id === botId && w\.application_id === appId/);
  // The saved state is a claim: the cached webhook is used only after Discord's list confirmed it,
  // and only after the bot's own ids are known; saved webhook ids count only with a valid seal.
  assert.ok(ensure.indexOf("whoAmI()") < ensure.indexOf("webhookChecked && st.webhook"), "the bot's ids before the cached webhook");
  assert.match(src, /st\.hooks = \(Array\.isArray\(st\.hooks\) \? st\.hooks : \[\]\)\.filter\(sealed\)/);
  assert.doesNotMatch(src, /st\.hooks\.includes\(/, "ownership reads only the sealed ids (hookIds())");
});

test("the lost-send search says 'nothing there' only after every lookup was answered", () => {
  const find = /async function findLost[\s\S]*?\n {2}\}/.exec(src)?.[0] ?? "";
  assert.ok(find.length > 200, "vacuity: findLost was read");
  // The record is kept through the creates' own list (round 6: a lost send never shares a list with reactions).
  const done = find.indexOf("rememberCreate(");
  assert.ok(done > 0, "vacuity: the record's write was found");
  const fails = [...find.matchAll(/return unreachable/g)].map((x) => x.index);
  assert.ok(fails.length >= 3 && fails.every((i) => i < done), "every failed lookup returns before the record is dropped");
});

test("vacuity: the scan read the whole of forum.js", () => {
  assert.match(raw.trimEnd(), /module\.exports = \{ createForumRelay, simNameFor, downcaseUsername, TIMING, RECORD_LISTS, STATE_KEYS, WINDOW \}$/);
});
