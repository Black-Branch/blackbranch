// The Webhooks page's state line and delivery rows (webhooksWords.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { endpointState, deliveryWords } from "./webhooksWords.ts";

const NOW = Date.parse("2026-11-08T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const base = { enabled: true, failingSince: null, lastDeliveredAt: null, pending: 0, dropped: 0 };

test("an endpoint's state: off, failing since, ok, nothing sent yet — with what waits", () => {
  assert.deepEqual(endpointState({ ...base, enabled: false, failingSince: ago(5) }, NOW), { tone: "off", words: "Off" });
  assert.deepEqual(endpointState({ ...base, failingSince: ago(12), pending: 3 }, NOW), { tone: "fail", words: "Failing since 12 min ago · 3 waiting" });
  assert.deepEqual(endpointState({ ...base, lastDeliveredAt: ago(180) }, NOW), { tone: "ok", words: "OK · last delivered 3 h ago" });
  assert.deepEqual(endpointState({ ...base, dropped: 4 }, NOW), { tone: "idle", words: "Nothing sent yet · 4 dropped (queue full)" });
});

test("a delivery row: when, the event, its state, tries, the last answer and the next try", () => {
  assert.deepEqual(deliveryWords({ id: "d", event: "tip", status: "delivered", tries: 1, code: 204, error: null, at: ago(0), doneAt: ago(0), nextAt: null }, NOW),
    { when: "just now", event: "tip", status: "delivered", detail: "1 try" });
  assert.deepEqual(deliveryWords({ id: "d", event: "sub", status: "pending", tries: 2, code: 503, error: "answered 503", at: ago(7), doneAt: null, nextAt: new Date(NOW + 5 * 60_000).toISOString() }, NOW),
    { when: "7 min ago", event: "sub", status: "waiting", detail: "2 tries · answered 503 · next try in 5 min" });
  assert.deepEqual(deliveryWords({ id: "d", event: "cheer", status: "failed", tries: 5, code: null, error: "no answer in 10 s", at: ago(70), doneAt: ago(9), nextAt: null }, NOW),
    { when: "70 min ago", event: "cheer", status: "failed", detail: "5 tries · no answer in 10 s" });
  assert.deepEqual(deliveryWords({ id: "d", event: "tip", status: "dropped", tries: 1, code: 500, error: "the endpoint was switched off", at: ago(3), doneAt: ago(1), nextAt: null }, NOW).status, "dropped");
});
