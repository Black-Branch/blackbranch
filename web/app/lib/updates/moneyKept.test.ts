// Admin Panel → Updates: the money kept while the site showed "Updating" (task 79), from each
// service's status.json, in plain words — none kept, all added once, some waiting (and what to run),
// kept so far while the door is closed; nothing at all on a site that is not a bundle install.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { moneyKeptNow, moneyKeptWords } from "./moneyKept.ts";

function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bb-kept-"));
  const status = path.join(root, "money-status");
  const door = path.join(root, "door");
  fs.mkdirSync(door, { recursive: true });
  // As the bundle mounts them: the site's own counts and stream-api's.
  const env = { BB_MONEY_STATUS_DIR: path.join(status, "web"), BB_MONEY_STATUS_PEER_DIR: path.join(status, "stream-api"), BB_DOOR_DIR: door } as unknown as NodeJS.ProcessEnv;
  const put = (svc: string, o: object) => {
    fs.mkdirSync(path.join(status, svc), { recursive: true });
    fs.writeFileSync(path.join(status, svc, "status.json"), JSON.stringify(o));
  };
  return { root, env, put, door, status, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("not a bundle install: nothing to say", () => {
  assert.equal(moneyKeptNow({} as unknown as NodeJS.ProcessEnv), null);
  assert.equal(moneyKeptWords(null), null);
});

test("none kept, all added once, some waiting, kept while the door is closed", () => {
  const s = scratch();
  try {
    assert.equal(moneyKeptWords(moneyKeptNow(s.env)), null, "nothing kept: no line");
    s.put("stream-api", { kept: 3, applied: 3, waiting: 0, lastAt: "2026-11-19T01:01:00.000Z", doneAt: "x" });
    s.put("web", { kept: 1, applied: 1, waiting: 0, lastAt: "2026-11-19T01:00:00.000Z", doneAt: "x" });
    assert.deepEqual(moneyKeptWords(moneyKeptNow(s.env)), { tone: "ok", text: '4 payment events arrived while the site showed "Updating": all 4 added, each once, and celebrated after the site opened.' });
    s.put("web", { kept: 1, applied: 0, waiting: 1, lastAt: "2026-11-19T01:00:00.000Z", doneAt: null });
    const w = moneyKeptWords(moneyKeptNow(s.env))!;
    assert.equal(w.tone, "warn");
    assert.equal(w.text, "1 payment event kept during the last update is still waiting to be added (3 of 4 added). The site tries again every few seconds; if this stays, on the server run: sudo blackbranch logs stream-api and sudo blackbranch logs web");
    fs.writeFileSync(path.join(s.door, "closed"), "since=x\n");
    assert.deepEqual(moneyKeptWords(moneyKeptNow(s.env)), { tone: "muted", text: '1 payment event kept so far while the site shows "Updating" — each is added once the update has finished.' });
    // A finished update's counts (doneAt) wait for nothing.
    fs.rmSync(path.join(s.door, "closed"));
    s.put("web", { kept: 1, applied: 1, waiting: 0, lastAt: "2026-11-19T01:00:00.000Z", doneAt: "y" });
    s.put("stream-api", { kept: 1, applied: 1, waiting: 0, lastAt: "2026-11-19T01:01:00.000Z", doneAt: "y" });
    assert.equal(moneyKeptWords(moneyKeptNow(s.env))!.text, '2 payment events arrived while the site showed "Updating": all 2 added, each once, and celebrated after the site opened.');
  } finally { s.done(); }
});

test("a status file that is not what a hold writes counts nothing (never throws)", () => {
  const s = scratch();
  try {
    fs.mkdirSync(path.join(s.status, "web"), { recursive: true });
    fs.writeFileSync(path.join(s.status, "web", "status.json"), "{not json");
    s.put("stream-api", { kept: -4, applied: "x", waiting: 1e20 });
    assert.deepEqual(moneyKeptNow(s.env), { kept: 0, applied: 0, waiting: 0, lastAt: null, doorClosed: false, notOurs: 0, resolvedMarks: 0, keyProblems: [] });
  } finally { s.done(); }
});

test("lines still on disk that a person must look at: said first, in amber — and only while that journal is there", () => {
  const s = scratch();
  try {
    s.put("web", { kept: 2, applied: 2, waiting: 1, notOurs: 1, lastAt: "2026-11-19T01:00:00.000Z", doneAt: null });
    const w = moneyKeptWords(moneyKeptNow(s.env))!;
    assert.equal(w.tone, "warn");
    assert.equal(w.text, "1 payment line in the server's journal needs a person: not written by this install (never applied), or held because applying it again could count it twice. On the server run: sudo blackbranch status");
  } finally { s.done(); }
});

test("marks not believed during a FINISHED update: said once as history in the ok sentence, never as an alarm", () => {
  const s = scratch();
  try {
    s.put("stream-api", { kept: 3, applied: 3, waiting: 0, notOurs: 0, forgedMarks: 0, forgedMarksResolved: 2, lastAt: "2026-11-19T01:00:00.000Z", doneAt: "2026-11-19T01:05:00.000Z" });
    const w = moneyKeptWords(moneyKeptNow(s.env))!;
    assert.equal(w.tone, "ok");
    assert.equal(w.text, '3 payment events arrived while the site showed "Updating": all 3 added, each once, and celebrated after the site opened. 2 "applied" marks were not believed during it; every payment was still added once.');
  } finally { s.done(); }
});

test("an unusable journal key: amber, says payments during the next update will be refused and what to run; a usable one says nothing", () => {
  const s = scratch();
  try {
    fs.mkdirSync(path.join(s.status, "web"), { recursive: true });
    fs.writeFileSync(path.join(s.status, "web", "key.json"), JSON.stringify({ v: 1, writer: "web", ok: false, problem: "unreadable" }));
    const w = moneyKeptWords(moneyKeptNow(s.env))!;
    assert.equal(w.tone, "warn");
    assert.equal(w.text, "Payments that arrive during the next update will be refused (their senders send them again) until the journal key is readable: web (unreadable). On the server run: sudo blackbranch render, then sudo blackbranch restart stream-api and sudo blackbranch restart web");
    fs.writeFileSync(path.join(s.status, "web", "key.json"), JSON.stringify({ v: 1, writer: "web", ok: true, problem: null }));
    assert.equal(moneyKeptWords(moneyKeptNow(s.env)), null);
  } finally { s.done(); }
});
