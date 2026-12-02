// Who set the stream's title through the site: which titles a Stream info send records (pure), and
// that the server records them BEFORE it sends and sends nothing when it cannot (source order,
// anchored on the end of the file). The real SQL is announce/announceWords.db.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { titlesSent } from "./streamTitleSets.ts";
import type { PlatformPlan } from "./streamInfo.ts";
import { stripComments } from "./testSource.ts";

const plan = (key: PlatformPlan["key"], over: Partial<PlatformPlan> = {}): PlatformPlan => ({
  key, label: key, status: "ready", accountId: "acct", slug: null, notes: [], blocked: null, target: null, targetAt: null, targetDetail: null, units: 0,
  changes: [{ field: "title", from: "old", to: `new on ${key}` }], request: { platform: "twitch", body: { title: "x" } }, ...over,
});

test("a send records each SENT platform's new title: not an unticked one, not one with nothing to send, not one without its account, not a change that is not the title", () => {
  const plans = [
    plan("twitch"),
    plan("kick"),
    plan("youtube", { request: null }),
    plan("streamplace", { accountId: null }),
  ];
  assert.deepEqual(titlesSent(plans, ["twitch", "youtube", "streamplace"]), [{ platform: "twitch", title: "new on twitch" }]);
  assert.deepEqual(titlesSent([plan("twitch", { changes: [{ field: "category", from: "a", to: "b" }] })], ["twitch"]), []);
  assert.deepEqual(titlesSent([plan("kick")], ["kick"]), [{ platform: "kick", title: "new on kick" }]);
});

test("the server records the titles BEFORE the send, as the admin who pressed Send, and sends nothing when it cannot", () => {
  const raw = readFileSync(join(process.cwd(), "app/lib/streamInfoServer.ts"), "utf8");
  const last = raw.trimEnd().split("\n").pop()!.trim();
  const src = stripComments(raw);
  assert.ok(last && src.trimEnd().endsWith(last), "vacuity: the read reached the last line");
  const rec = src.indexOf("await recordTitles((sql, params) => pool.query(sql, params), by, titles)");
  const refuse = src.indexOf("if (!noted) {");
  const send = src.indexOf("await sendPlans(d, ch, plans, picked, thumb)");
  assert.ok(rec > 0 && refuse > rec && send > refuse, `record (${rec}) → refuse when not noted (${refuse}) → send (${send})`);
  assert.equal(src.match(/sendPlans\(/g)?.length, 1, "one send");
  const route = stripComments(readFileSync(join(process.cwd(), "app/api/admin/stream/info/route.ts"), "utf8"));
  assert.match(route, /const admin = await requireAdminMutation\(req\);[\s\S]*streamInfoPlan\(form, thumb, picked, admin\)/, "the session's own admin id");
});
