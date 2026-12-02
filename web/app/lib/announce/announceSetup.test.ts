// When the Stream tab's Announcement card shows its controls: once the setup is done (the module on,
// a room, a token that works, the account in the room with the power to post). A red verdict that
// only the ping causes is NOT a setup gap: the ping switch lives on that card, and turning it off is
// one of the two ways to clear it. Judged by the Doctor's own row, so the card and the Doctor agree.
// Run: node --test app/lib/announce/announceSetup.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { DOCTOR } from "../doctor.generated.mjs";
import { everydayReady } from "./announceSetup.ts";

const base = { on: true, roomSet: true, tokenSet: true, account: "@ann:site.test", userId: "@ann:site.test", ping: false, onGoLive: true, templateError: null,
  roomName: "Alerts", tokenError: null, joined: true, power: 50, postLevel: 50, notifyLevel: 50, modLevel: 50, encrypted: false, roomError: null, last: null };
const judge = (facts: Record<string, unknown>) => {
  const row = DOCTOR.evaluate({ host: null, hostState: "none", site: { announce: facts }, siteError: null }).find((r: { id: string }) => r.id === "alerts.announce")!;
  return { status: row.status as string, ready: everydayReady(facts, row.status as "ok" | "warn" | "fail" | "grey") };
};

test("set up: ready, whatever the switches say", () => {
  assert.deepEqual(judge(base), { status: "ok", ready: true });
  assert.deepEqual(judge({ ...base, onGoLive: false }), { status: "ok", ready: true });
});

test("every setup gap the Doctor names red is not ready", () => {
  for (const gap of [{ on: false }, { roomSet: false }, { tokenSet: false }, { tokenError: "M_UNKNOWN_TOKEN" }, { userId: "@other:site.test" },
    { joined: false }, { encrypted: true }, { power: 0 }]) {
    const r = judge({ ...base, ...gap });
    assert.equal(r.ready, false, JSON.stringify(gap));
    if (!("on" in gap)) assert.equal(r.status, "fail", JSON.stringify(gap));
  }
});

test("red only for the ping's power: ready, so the ping switch can be turned off from the card", () => {
  const r = judge({ ...base, ping: true, power: 40, postLevel: 40, notifyLevel: 50 });
  assert.deepEqual(r, { status: "fail", ready: true });
  // …but a seat that cannot even post is a setup gap, ping or not.
  assert.equal(judge({ ...base, ping: true, power: 10, postLevel: 40, notifyLevel: 50 }).ready, false);
});

test("amber and grey-while-on keep the controls (the line says what is wrong)", () => {
  assert.deepEqual(judge({ ...base, account: null }), { status: "warn", ready: true });
  assert.deepEqual(judge({ ...base, power: null }), { status: "grey", ready: true });
  assert.equal(everydayReady({}, "grey"), false, "the site did not report: nothing to show");
});
