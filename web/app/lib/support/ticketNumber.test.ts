// Tickets carry their number (task 87, item 2): `#261` is site.support_tickets.id, written the same
// way everywhere — the Admin Panel's list, its notes, and the line a viewer sees when they file one.
// Run: node --test app/lib/support/ticketNumber.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { ticketNo, parseTicketNo, filedLine, bugFiledNotice, ticketMatches } from "./ticketNumber.ts";

test("a ticket's number is #id", () => {
  assert.equal(ticketNo(261), "#261");
});

test("a typed number, with or without #, is a ticket number; anything else is not", () => {
  for (const s of ["261", "#261", " # 261 ", "#0261"]) assert.equal(parseTicketNo(s), 261, s);
  for (const s of ["", "#", "26a", "-3", "0", "1.5", "player froze", "#99999999999"]) assert.equal(parseTicketNo(s), null, s);
});

test("the viewer's confirmation names the number so they can quote it; without one it says what it always said", () => {
  assert.equal(filedLine(261), "Filed as ticket #261. A human reads these — expect a follow-up if it needs one. Quote #261 if you ask about it.");
  assert.equal(filedLine(null), "Filed. A human reads these — expect a follow-up if it needs one.");
  assert.equal(bugFiledNotice(262), "✓ Bug filed as ticket #262 — thank you. Quote #262 if you ask about it.");
  assert.equal(bugFiledNotice(null), "✓ Bug filed — thank you. The mods will see it.");
});

test("the list's search: a number finds that ticket only; words find the text, the kind or who sent it", () => {
  const t = { id: 261, kind: "bug", body: "The player froze on the VOD tab.", who: "casey" };
  assert.ok(ticketMatches(t, "#261"));
  assert.ok(ticketMatches(t, "261"));
  assert.ok(!ticketMatches(t, "26"), "a number is the whole number, never a part of another");
  assert.ok(!ticketMatches({ ...t, id: 2610 }, "261"));
  assert.ok(ticketMatches(t, "froze"));
  assert.ok(ticketMatches(t, "CASEY"));
  assert.ok(ticketMatches(t, "bug"));
  assert.ok(!ticketMatches(t, "kick"));
  assert.ok(ticketMatches(t, "  "), "an empty search shows everything");
});
