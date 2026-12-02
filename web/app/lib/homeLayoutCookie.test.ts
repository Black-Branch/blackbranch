// The layout cookie's two parts (task 102): the own card's facts in front, the layout after. Read by
// the server on every page render from whatever the browser sends, so every value here is hostile
// until parsed: never an exception, never a layout over 256 characters, never a row count above the
// card's bound, and anything malformed reads as "facts unknown" (everything assumed: never cut).
import { test } from "node:test";
import assert from "node:assert/strict";
import { homeCardFactsFromCookies, homeLayoutFromCookies, homeFactsOwner } from "./homeLayoutCookie.ts";
import { meRows, ME_ASSUMED } from "../features/home/cardRows.ts";

const ME = "@someone:example.test";
const TAG = homeFactsOwner(ME);
const cookie = (v: string) => (n: string) => (n === "home_grid" ? encodeURIComponent(v) : undefined);
const raw = (v: string) => (n: string) => (n === "home_grid" ? v : undefined);
const ALL_OPEN = { stats: true, status: true, account: "open" as const };
const BOUND = meRows(ALL_OPEN, true, 2);

test("well-formed facts read back, for their owner only", () => {
  assert.deepEqual(homeCardFactsFromCookies(cookie(`mbrc@1.25~${TAG}|2:me`), ME), { bio: true, read: true, scale: 1.25, phoneField: false });
  assert.deepEqual(homeCardFactsFromCookies(cookie(`mp@0.8~${TAG}|`), ME), { bio: false, read: false, scale: 0.8, phoneField: true });
  assert.equal(homeCardFactsFromCookies(cookie(`mbrc@1~${TAG}|2:me`), "@someone-else:example.test"), null, "another account's facts: unknown");
  assert.equal(homeCardFactsFromCookies(cookie("mbrc@1|2:me"), ME), null, "no owner: unknown");
  assert.equal(homeCardFactsFromCookies(cookie(`mbrc@1~${TAG}|2:me`), null), null, "signed out: never facts");
  assert.equal(homeLayoutFromCookies(cookie(`mbrc@1~${TAG}|2:me,news`)), "2:me,news", "the layout after the facts");
});

test("hostile and malformed values: never an exception, the layout at most 256, the facts unknown, the rows within the bound", () => {
  const long = "x".repeat(400);
  const cases = [
    "", "|", "||", "m", "m||", "mm|", "mbb|", "mrb|", "mbx|", "mz|", "mbrr|", "mpc|", "mcp|", "mb;2:me", "mb:2:me", "m b|",
    `mb@|2:me`, `mb@abc|`, `mb@-1|`, `mb@0|`, `mb@0.79|`, `mb@2.01|`, `mb@9999|`, `mb@1e9|`, `mb@NaN|`, `mb@Infinity|`, `mb@1.2.3|`, `mb@${"9".repeat(300)}|`,
    `mb@1~|`, `mb@1~${TAG}${TAG}|`, `mb@1~zz~${TAG}|`, `mb~${TAG}@1|`, `${long}|2:me`, `m${long}|`, `mb@1~${TAG}|${long}`,
    `mb@1~${TAG}|<script>alert(1)</script>`, `mb<img src=x>@1|`, `mb@1~${TAG}|2:"><b>`, "%E0%A4%A", "\u0000mb|", `m‮b|`,
  ];
  for (const v of cases) for (const get of [cookie(v), raw(v)]) {
    let facts: ReturnType<typeof homeCardFactsFromCookies> = null, layout: string | null = null;
    assert.doesNotThrow(() => { facts = homeCardFactsFromCookies(get, ME); layout = homeLayoutFromCookies(get); }, JSON.stringify(v).slice(0, 60));
    assert.ok(layout === null || (layout as string).length <= 256, `layout cut: ${JSON.stringify(v).slice(0, 40)}`);
    const valid = v === `mb@1~${TAG}|${long}` || v === `mb@1~${TAG}|<script>alert(1)</script>` || v === `mb@1~${TAG}|2:"><b>`;
    if (!valid) assert.equal(facts, null, `facts unknown for ${JSON.stringify(v).slice(0, 60)}`);
    const rows = meRows(ALL_OPEN, true, 2, facts ?? ME_ASSUMED);
    assert.ok(rows >= 1 && rows <= BOUND, `rows ${rows} within ${BOUND}`);
  }
});

test("end anchor", () => {
  assert.equal(typeof homeFactsOwner, "function");
});
