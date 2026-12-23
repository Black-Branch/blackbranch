// Watch on's rows and the clock's stand-in: what each platform's recording holds and its word for
// it, under the clock's one rule (a stretch lacked for two minutes or less is not a difference: the
// strip draws it held and the word agrees), and YouTube's first frame on the clock.
// Run: node --test app/lib/watchOn.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { watchOnRows } from "./watchOn.ts";
import { firstFrame, momentOf, type Recording } from "./replayClock.ts";
import type { TimelinePiece } from "./pastStreamTimeline.ts";

const piece = (platform: TimelinePiece["platform"], at: number, length: number | null): TimelinePiece =>
  ({ platform, recordingId: `${platform}-${at}`, at, length });

test("one row per platform, PeerTube first; all of it / gap at / from", () => {
  const rows = watchOnRows([
    piece("twitch", 2460, null),
    piece("youtube", 0, null),
    piece("peertube", 0, 14290), piece("peertube", 14400, 10000),
  ], 24400);
  assert.deepEqual(rows.map((r) => [r.platform, r.label]), [
    ["peertube", "all of it"], // a 110 s hole: under two minutes
    ["youtube", "all of it"],
    ["twitch", "from 41:00"],
  ]);
  assert.deepEqual(rows[0]!.holds, [{ from: 0, to: 24400 }], "the strip agrees with the word: whole");
  const gap = watchOnRows([piece("peertube", 0, 14290), piece("peertube", 14500, 9900)], 24400);
  assert.equal(gap[0]!.label, "gap at 3:58:10");
  assert.deepEqual(gap[0]!.holds, [{ from: 0, to: 14290 }, { from: 14500, to: 24400 }]);
});

test("no slivers: a recording that starts 8 s late, has a 60 s hole, or ends 20 s early is all of it, its strip whole", () => {
  const [late] = watchOnRows([piece("peertube", 8, 3592)], 3600);
  assert.deepEqual([late!.label, late!.holds], ["all of it", [{ from: 0, to: 3600 }]]);
  const [holed] = watchOnRows([piece("peertube", 0, 1500), piece("peertube", 1560, 2040)], 3600);
  assert.deepEqual([holed!.label, holed!.holds], ["all of it", [{ from: 0, to: 3600 }]]);
  const [early] = watchOnRows([piece("youtube", 0, 3580)], 3600);
  assert.deepEqual([early!.label, early!.holds], ["all of it", [{ from: 0, to: 3600 }]]);
});

test("a 10-minute hole is drawn and named; a short one beside it is not", () => {
  const [row] = watchOnRows([piece("peertube", 0, 1500), piece("peertube", 2100, 1000), piece("peertube", 3150, 450)], 3600);
  assert.equal(row!.label, "gap at 25:00");
  assert.deepEqual(row!.holds, [{ from: 0, to: 1500 }, { from: 2100, to: 3600 }], "the 50 s hole at 51:40 is closed");
});

test("the clock: YouTube's first frame is 5.8 s before its reported start", () => {
  const z = 1_000_000_000_000;
  const yt: Recording = { platform: "youtube", recordingId: "y", reportedStart: z + 5800, reportedEnd: null, length: null, unsure: false };
  assert.equal(firstFrame(yt), z);
  assert.equal(momentOf(yt, 10), z + 10_000);
});
