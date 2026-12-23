// A past stream with no title carries the day it began, in the site's time zone (pastStreams.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { dateTitle } from "./pastStreams.ts";

test("an evening stream carries its own evening's date in the site's time zone, not the next day's in UTC", () => {
  const evening = new Date("2026-12-20T03:30:00Z"); // 20:30 on 19 December in Denver
  assert.equal(dateTitle(evening, "America/Denver"), "Dec 19, 2026");
  assert.equal(dateTitle(evening, "Asia/Tokyo"), "Dec 20, 2026");
  assert.equal(dateTitle(evening, null), "Dec 20, 2026", "no time zone set: UTC");
  assert.equal(dateTitle(evening, "Not/AZone"), "Dec 20, 2026", "a zone this runtime does not know: UTC");
});
