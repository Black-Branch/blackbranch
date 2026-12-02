// The admin's read-only view of points and the store (task 87): the pure half — what a request may
// ask for, how a search becomes a LIKE pattern, and what "in circulation" means (owner and house
// wallets are named, never counted; earned + bought is the whole of what participants hold).
// Run: node --test app/lib/economyAdmin.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseBalanceQuery, likePattern, parsePeriod, periodStart, circulationTotals, storeItemLabel, walletMark, BALANCE_PAGE,
} from "./economyAdmin.ts";
import { attribute, PRODUCT_DRAIN, type LedgerEntry } from "./coinProvenance.ts";

const q = (s: string) => parseBalanceQuery(new URLSearchParams(s));

test("a balances request: sort is one of two, direction one of two, the page is a whole number ≥ 0, the search is trimmed and capped", () => {
  assert.deepEqual(q(""), { q: "", sort: "balance", dir: "desc", page: 0 });
  assert.deepEqual(q("sort=name"), { q: "", sort: "name", dir: "asc", page: 0 }, "a name sort starts A→Z");
  assert.deepEqual(q("sort=name&dir=desc&page=3&q=%20al%20"), { q: "al", sort: "name", dir: "desc", page: 3 });
  // Anything else falls back — never interpolated into SQL.
  assert.deepEqual(q("sort=purchased&dir=sideways&page=-2"), { q: "", sort: "balance", dir: "desc", page: 0 });
  assert.equal(q("page=1.5").page, 0);
  assert.equal(q("page=999999999").page, 10_000, "a page past any real list is clamped");
  assert.equal(q(`q=${"x".repeat(500)}`).q.length, 64);
  assert.equal(BALANCE_PAGE, 50);
});

test("a search is a LIKE pattern that matches its own text: % _ and \\ are literal", () => {
  assert.equal(likePattern(""), null);
  assert.equal(likePattern("al"), "%al%");
  assert.equal(likePattern("100%"), "%100\\%%");
  assert.equal(likePattern("a_b"), "%a\\_b%");
  assert.equal(likePattern("c:\\d"), "%c:\\\\d%");
});

test("the store's period: 7 days, 30 days or all time (no start)", () => {
  assert.equal(parsePeriod("7d"), "7d");
  assert.equal(parsePeriod("30d"), "30d");
  assert.equal(parsePeriod("all"), "all");
  assert.equal(parsePeriod("365d"), "30d", "unknown → the default");
  assert.equal(parsePeriod(null), "30d");
  const now = new Date("2026-11-17T12:00:00Z");
  assert.equal(periodStart("7d", now)?.toISOString(), "2026-11-10T12:00:00.000Z");
  assert.equal(periodStart("30d", now)?.toISOString(), "2026-10-18T12:00:00.000Z");
  assert.equal(periodStart("all", now), null);
});

test("a wallet's mark: granted = owner (before anything else), a house account or bot = house, else none", () => {
  assert.equal(walletMark({ granted: true, house: true }), "owner");
  assert.equal(walletMark({ granted: false, house: true }), "house");
  assert.equal(walletMark({ granted: false, house: false }), null);
});

// Folded the way the product folds (PRODUCT_DRAIN), from made-up ledgers.
const wallet = (matrixId: string, entries: LedgerEntry[]) => ({ matrixId, ...attribute(entries, PRODUCT_DRAIN) });

test("in circulation = what participants hold; owner and house wallets are named and left out; earned + bought is the whole of it", () => {
  const all = [
    wallet("@owner:x", [{ kind: "admin_adjust", delta: 1_000_000 }, { kind: "spend", delta: -500 }]),
    wallet("@bot:x", [{ kind: "earn_watch", delta: 40 }]),
    // Bought 500, earned 120, spent 200 in the store: the store drains bought first.
    wallet("@a:x", [{ kind: "purchase", delta: 500 }, { kind: "earn_chat", delta: 120 }, { kind: "spend", delta: -200 }]),
    // Tip points count as bought; legacy market winnings count as earned (earnedBalance).
    wallet("@b:x", [{ kind: "tip", delta: 100 }, { kind: "earn_vote", delta: 10 }, { kind: "market_buy", delta: -10 }, { kind: "market_payout", delta: 25 }]),
    // Refunded after spending: below zero, owes 300.
    wallet("@c:x", [{ kind: "purchase", delta: 300 }, { kind: "spend", delta: -300 }, { kind: "clawback", delta: -300 }]),
  ];
  const t = circulationTotals(all, new Set(["@bot:x"]));
  assert.equal(t.bought, 300 + 100, "a: 500 − 200 drained bought-first; b: the tip");
  assert.equal(t.earned, 120 + 10 + 15, "a: 120; b: 10 earned − 10 staked + 25 back (10 restored, 15 winnings)");
  assert.equal(t.circulation, t.earned + t.bought, "nothing else is in a participant's wallet");
  assert.equal(t.owed, 300);
  assert.equal(t.participants, 3);
  assert.deepEqual(t.left.map((w) => [w.matrixId, w.mark]), [["@owner:x", "owner"], ["@bot:x", "house"]], "named, never netted out silently");
  // The sum of the participants' balances is circulation less what is owed.
  const balances = all.filter((w) => !["@owner:x", "@bot:x"].includes(w.matrixId)).map((w) => w.split.purchased + w.split.earned + w.split.granted + w.split.winnings - w.debt);
  assert.equal(balances.reduce((s, b) => s + b, 0), t.circulation - t.owed);
});

test("no wallets at all: every total is zero", () => {
  assert.deepEqual(circulationTotals([], new Set()), { circulation: 0, earned: 0, bought: 0, owed: 0, participants: 0, left: [] });
});

test("a store item's name: each sink in words; a badge and a name style by their own name, else their id", () => {
  assert.equal(storeItemLabel("sticker", null, {}), "Sticker");
  assert.equal(storeItemLabel("tts", null, {}), "Read a message aloud");
  assert.equal(storeItemLabel("badge_slot", null, {}), "Extra badge slot");
  assert.equal(storeItemLabel("badge", "7", { "7": "Night Owl" }), "Badge: Night Owl");
  assert.equal(storeItemLabel("badge", "9", {}), "Badge #9");
  assert.equal(storeItemLabel("style", "gothic", {}), "Name style: Blackletter");
  assert.equal(storeItemLabel("style", "nope", {}), "Name style: nope");
  assert.equal(storeItemLabel("cheer", null, {}), "Cheer (retired)");
  assert.equal(storeItemLabel("mystery", null, {}), "mystery", "a sink this build does not know keeps its own name");
});
