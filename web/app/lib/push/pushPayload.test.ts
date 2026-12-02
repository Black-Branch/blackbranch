// What a notification says: only what the site shows anyone (its name, the streamer, the title, the
// admin's posted words) — never an id of a person — and short enough for one encrypted record.
import { test } from "node:test";
import assert from "node:assert/strict";
import { goLivePayload, announcementPayload } from "./pushSender.ts";
import { MAX_PLAINTEXT } from "./webPush.ts";

const F = { streamer: "Casey", title: "News night", platforms: ["Twitch"], link: "https://site.test", site: "Casey's place" };

test("go-live: '<streamer> is live: <title>', the site's name as the title, the site to open", () => {
  assert.deepEqual(goLivePayload(F, "s1", "/i.png"), { title: "Casey's place", body: "Casey is live: News night", url: "/", tag: "golive-s1", icon: "/i.png" });
  assert.equal(goLivePayload({ ...F, title: null }, "s1", "/i.png").body, "Casey is live", "no title known: no colon");
  assert.equal(goLivePayload({ ...F, streamer: "" }, "s1", "/i.png").body, "Casey's place is live: News night", "no streamer name: the site's");
  const long = goLivePayload({ ...F, title: "x".repeat(5000) }, "s1", "/i.png");
  assert.ok(long.body.length < 260 && long.body.endsWith("…"));
});

test("an announcement: the posted words on one line, a typed @room not repeated, always within one record", () => {
  assert.equal(announcementPayload("Site", "@room Merch drop\n\nat 8", "7", "/i.png").body, "Merch drop at 8");
  assert.equal(announcementPayload("Site", "@room", "7", "/i.png").body, "A new announcement");
  const big = announcementPayload("S".repeat(500), "y".repeat(4000), "7", "/i.png");
  assert.ok(Buffer.byteLength(JSON.stringify(big)) < MAX_PLAINTEXT, "fits one record");
  assert.ok(big.title.length <= 80 && big.body.length <= 300);
});
