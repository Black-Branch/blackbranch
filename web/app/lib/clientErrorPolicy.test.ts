// Task 89, review round S1 + S2: the PayPal button's outcome rows in site.client_errors.
//   S1: a row stores the page address beside the signed-in id; a tip page can be /donate?amount=50.
//       A paypal row keeps the PATH only — no query, no fragment — in the sender and again at the sink.
//   S2: closing PayPal's window is normal behaviour, recorded as a cancel for the post-stream read,
//       but it must never count toward the "Client errors bursting" alarm (25 of one fingerprint in
//       10 min). Real refusals keep a fingerprint per step and code, and still count.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/clientErrorPolicy.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripComments } from "./testSource.ts";
import { pageUrlFor, countsTowardBurst, createBurstCounter } from "./clientErrorPolicy.ts";
import { reportClientError, _resetClientErrorThrottle } from "./clientError.ts";
import { fingerprintOf } from "./errorFingerprint.ts";

const AMOUNT_URL = "https://site.invalid/donate?amount=50&displayName=Jane%20Doe#tip";

test("S1: a paypal row keeps the path only — the amount and the name in the query are dropped", () => {
  assert.equal(pageUrlFor("paypal", AMOUNT_URL), "/donate");
  assert.equal(pageUrlFor("paypal", "/donate?amount=50"), "/donate");
  assert.doesNotMatch(pageUrlFor("paypal", "odd text ?amount=5#x") ?? "", /amount|\?|#/, "whatever it was, no query or fragment survives");
  assert.equal(pageUrlFor("paypal", null), null);
  assert.equal(pageUrlFor("player", AMOUNT_URL), AMOUNT_URL, "other sources are unchanged");
});

test("S1: the sender sends a paypal report's path only", async () => {
  const sent: Record<string, unknown>[] = [];
  (globalThis as unknown as { window: unknown }).window = { location: { href: AMOUNT_URL, pathname: "/donate" } };
  const realFetch = globalThis.fetch;
  (globalThis as unknown as { fetch: unknown }).fetch = async (_u: string, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body))); return new Response("{}"); };
  try {
    _resetClientErrorThrottle();
    reportClientError("paypal", "paypal cancel: cancel via=paypal for=tip");
    reportClientError("player", "stall");
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(sent.find((b) => b.source === "paypal")?.pageUrl, "/donate");
    assert.equal(sent.find((b) => b.source === "player")?.pageUrl, AMOUNT_URL);
    assert.doesNotMatch(JSON.stringify(sent.filter((b) => b.source === "paypal")), /amount|Jane/);
  } finally {
    delete (globalThis as unknown as { window?: unknown }).window;
    globalThis.fetch = realFetch;
  }
});

test("S2: N cancels raise no alarm; N real refusals of one code still do", () => {
  const burst = createBurstCounter(25, 10 * 60_000);
  const at = (i: number) => 1_000_000 + i * 1000;
  const cancel = "paypal cancel: cancel via=paypal for=tip";
  const closed = "paypal cancel: cancel class=popup_closed via=paypal for=tip";
  let fired = 0;
  for (let i = 0; i < 60; i++) for (const m of [cancel, closed]) {
    if (countsTowardBurst("paypal", m) && burst(fingerprintOf("paypal", m, null), at(i))) fired++;
  }
  assert.equal(fired, 0, "closing the window never pages anyone");
  const refused = "paypal sdk: error class=paypal_code code=INSTRUMENT_DECLINED via=paypal for=tip";
  for (let i = 0; i < 25; i++) if (countsTowardBurst("paypal", refused) && burst(fingerprintOf("paypal", refused, null), at(i))) fired++;
  assert.equal(fired, 1, "25 of one real refusal in 10 minutes still alarm, once");
  assert.notEqual(fingerprintOf("paypal", refused, null), fingerprintOf("paypal", refused.replace("INSTRUMENT_DECLINED", "PAYER_ACTION_REQUIRED"), null), "a fingerprint per code");
  assert.ok(countsTowardBurst("player", "paypal cancel: x"), "only the paypal source's cancels are exempt");
});

test("S2: a paypal report has its own per-load budget — a night of cancels does not silence a real error on the page", async () => {
  const sent: string[] = [];
  (globalThis as unknown as { window: unknown }).window = { location: { href: "https://test.invalid/", pathname: "/" } };
  const realFetch = globalThis.fetch;
  (globalThis as unknown as { fetch: unknown }).fetch = async (_u: string, init?: RequestInit) => { sent.push(String(JSON.parse(String(init?.body)).source)); return new Response("{}"); };
  try {
    _resetClientErrorThrottle();
    for (let i = 0; i < 15; i++) reportClientError("paypal", `paypal cancel: cancel via=paypal for=tip n${i}`);
    reportClientError("boundary", new Error("a real render error"));
    await new Promise((r) => setTimeout(r, 5));
    assert.ok(sent.includes("boundary"), "the general budget is untouched by paypal rows");
  } finally {
    delete (globalThis as unknown as { window?: unknown }).window;
    globalThis.fetch = realFetch;
  }
});

test("the sink uses the policy: path only for paypal, cancels kept out of the burst alarm — vacuity anchor", () => {
  const raw = readFileSync(new URL("../api/client-error/route.ts", import.meta.url), "utf8");
  const r = stripComments(raw);
  assert.match(r, /const pageUrl = pageUrlFor\(source, str\(body\?\.pageUrl, MAX_URL\)\);/);
  assert.match(r, /if \(countsTowardBurst\(source, fullMessage\) && isBursting\(fingerprint, Date\.now\(\)\)\) \{/);
  assert.match(r, /const isBursting = createBurstCounter\(BURST_COUNT, BURST_WINDOW_MS\);/);
  assert.ok(raw.trimEnd().endsWith("}"), "route truncated");
});
