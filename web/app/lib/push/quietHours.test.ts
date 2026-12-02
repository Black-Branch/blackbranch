// Quiet hours are judged at SEND time in the person's own stored zone: a table over zones, the two
// DST change days, windows that cross midnight and ones that do not, and the instant each ends (the
// summary's time). The instants are written as UTC so the table does not depend on this machine's zone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { quietState, zoneOk, summaryPayload, quietInput } from "./quietHours.ts";

const at = (iso: string) => Date.parse(iso);
const hm = (h: number, m = 0) => h * 60 + m;

type Row = { name: string; zone: string; start: number; end: number; now: string; quiet: boolean; ends?: string };
const TABLE: Row[] = [
  // A window inside one day.
  { name: "inside 13–15 (UTC)", zone: "UTC", start: hm(13), end: hm(15), now: "2026-06-01T14:00:00Z", quiet: true, ends: "2026-06-01T15:00:00Z" },
  { name: "at the start minute is quiet", zone: "UTC", start: hm(13), end: hm(15), now: "2026-06-01T13:00:00Z", quiet: true, ends: "2026-06-01T15:00:00Z" },
  { name: "at the end minute is not", zone: "UTC", start: hm(13), end: hm(15), now: "2026-06-01T15:00:00Z", quiet: false },
  { name: "before it", zone: "UTC", start: hm(13), end: hm(15), now: "2026-06-01T12:59:00Z", quiet: false },
  // Across midnight, in a zone with an offset (New York, summer: UTC−4).
  { name: "22–07 NY, 23:30 local", zone: "America/New_York", start: hm(22), end: hm(7), now: "2026-06-02T03:30:00Z", quiet: true, ends: "2026-06-02T11:00:00Z" },
  { name: "22–07 NY, 03:00 local (after midnight)", zone: "America/New_York", start: hm(22), end: hm(7), now: "2026-06-02T07:00:00Z", quiet: true, ends: "2026-06-02T11:00:00Z" },
  { name: "22–07 NY, 07:00 local (the end minute) is not", zone: "America/New_York", start: hm(22), end: hm(7), now: "2026-06-02T11:00:00Z", quiet: false },
  { name: "22–07 NY, 12:00 local", zone: "America/New_York", start: hm(22), end: hm(7), now: "2026-06-02T16:00:00Z", quiet: false },
  // DST begins in the US on 2026-03-08 (02:00 → 03:00): a night that is one hour shorter.
  { name: "spring forward: 22–07 NY, 23:00 on the 7th (UTC−5) ends 07:00 EDT", zone: "America/New_York", start: hm(22), end: hm(7), now: "2026-03-08T04:00:00Z", quiet: true, ends: "2026-03-08T11:00:00Z" },
  { name: "spring forward: 02:30 does not exist; 03:30 EDT is inside", zone: "America/New_York", start: hm(22), end: hm(7), now: "2026-03-08T07:30:00Z", quiet: true, ends: "2026-03-08T11:00:00Z" },
  { name: "spring forward: an end at 02:30 (in the gap) ends at the first instant after it", zone: "America/New_York", start: hm(1), end: hm(2, 30), now: "2026-03-08T06:30:00Z", quiet: true, ends: "2026-03-08T07:00:00Z" },
  // DST ends in the US on 2026-11-01 (02:00 → 01:00): a night that is one hour longer.
  { name: "fall back: 22–07 NY, 23:00 on Oct 31 (UTC−4) ends 07:00 EST", zone: "America/New_York", start: hm(22), end: hm(7), now: "2026-11-01T03:00:00Z", quiet: true, ends: "2026-11-01T12:00:00Z" },
  { name: "fall back: the second 01:30 (EST) is inside", zone: "America/New_York", start: hm(22), end: hm(7), now: "2026-11-01T06:30:00Z", quiet: true, ends: "2026-11-01T12:00:00Z" },
  // Europe's change days (Berlin: 2026-03-29 and 2026-10-25), and a zone half an hour off UTC.
  { name: "Berlin spring: 23–06 ends 06:00 CEST", zone: "Europe/Berlin", start: hm(23), end: hm(6), now: "2026-03-28T22:30:00Z", quiet: true, ends: "2026-03-29T04:00:00Z" },
  { name: "Berlin autumn: 23–06 ends 06:00 CET", zone: "Europe/Berlin", start: hm(23), end: hm(6), now: "2026-10-24T21:30:00Z", quiet: true, ends: "2026-10-25T05:00:00Z" },
  { name: "Kolkata (+05:30): 21:30–06:00", zone: "Asia/Kolkata", start: hm(21, 30), end: hm(6), now: "2026-06-01T16:00:00Z", quiet: true, ends: "2026-06-02T00:30:00Z" },
  { name: "Kolkata: 21:29 local is not", zone: "Asia/Kolkata", start: hm(21, 30), end: hm(6), now: "2026-06-01T15:59:00Z", quiet: false },
  // Southern hemisphere: Sydney's DST ends 2026-04-05 (03:00 → 02:00).
  { name: "Sydney autumn: 22–07 ends 07:00 AEST", zone: "Australia/Sydney", start: hm(22), end: hm(7), now: "2026-04-04T12:00:00Z", quiet: true, ends: "2026-04-04T21:00:00Z" },
];

for (const r of TABLE) {
  test(`quiet hours: ${r.name}`, () => {
    const s = quietState(at(r.now), { zone: r.zone, start: r.start, end: r.end });
    assert.equal(s.quiet, r.quiet, JSON.stringify(s));
    if (r.quiet && s.quiet) assert.equal(new Date(s.endsAt).toISOString(), new Date(at(r.ends!)).toISOString());
  });
}

test("quiet hours off, or a zone that no longer exists: never quiet (a notification is never lost to a bad setting)", () => {
  assert.equal(quietState(at("2026-06-01T14:00:00Z"), null).quiet, false);
  assert.equal(quietState(at("2026-06-01T14:00:00Z"), { zone: "Mars/Olympus", start: 0, end: 1439 }).quiet, false);
});

test("a zone is an IANA name the runtime knows, nothing else", () => {
  for (const z of ["UTC", "America/New_York", "Europe/Berlin", "Asia/Kolkata", "America/Argentina/Buenos_Aires"]) assert.ok(zoneOk(z), z);
  for (const z of ["", "Mars/Olympus", "../etc", "a".repeat(65), 7, null, "UTC; DROP"]) assert.ok(!zoneOk(z), String(z));
});

test("the card's input: off, or a zone + two different minutes of the day", () => {
  assert.deepEqual(quietInput({ off: true }), { ok: true, quiet: null });
  assert.deepEqual(quietInput({ zone: "Europe/Berlin", start: 1320, end: 420 }), { ok: true, quiet: { zone: "Europe/Berlin", start: 1320, end: 420 } });
  for (const bad of [{ zone: "Europe/Berlin", start: 60, end: 60 }, { zone: "Europe/Berlin", start: -1, end: 60 }, { zone: "Europe/Berlin", start: 60, end: 1440 },
    { zone: "Nowhere", start: 1, end: 2 }, { zone: "UTC", start: "1", end: 2 }, { zone: "UTC", start: 1.5, end: 2 }, {}]) {
    assert.equal(quietInput(bad as never).ok, false, JSON.stringify(bad));
  }
});

test("the summary is ONE notification that counts, and never says what was written or by whom", () => {
  assert.equal(summaryPayload({ messages: 3, reports: 0 }, "Site", "/i.png").body, "3 new messages while you were away");
  assert.equal(summaryPayload({ messages: 1, reports: 0 }, "Site", "/i.png").body, "1 new message while you were away");
  assert.equal(summaryPayload({ messages: 2, reports: 1 }, "Site", "/i.png").body, "2 new messages and 1 new report while you were away");
  assert.equal(summaryPayload({ messages: 0, reports: 2 }, "Site", "/i.png").body, "2 new reports while you were away");
  const p = summaryPayload({ messages: 3, reports: 0 }, "Site", "/i.png");
  assert.deepEqual(p, { title: "Site", body: "3 new messages while you were away", url: "/community", tag: "quiet-summary", icon: "/i.png" });
  assert.equal(summaryPayload({ messages: 0, reports: 1 }, "Site", "/i.png").url, "/mod?place=reports");
});
