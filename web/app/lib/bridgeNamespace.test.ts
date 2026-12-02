// What the site knows of the bridge's account names: reserved ONLY on positive knowledge (the door
// or the bundle's record says the registration's user namespace is exclusive, for exactly the bridge
// this install's template pins); every other answer is not reserved, and the signed-out forum media
// rule fails closed on it. The trust matcher is built FROM the pattern reported exclusive.
import "./testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { matcherFrom, namesFromDoorState, namesFromHostFile } from "./bridgeNamespace.ts";

const pinned = { bot: "@discord_bot:example.tv", userPatterns: ["@discord_.*:example\\.tv"] };
const said = (extra: Record<string, unknown>) => ({ v: 1, state: "running", bot: pinned.bot, userPatterns: pinned.userPatterns, ...extra });

test("door: reserved only when it names the pinned bridge AND says its users are exclusive", () => {
  assert.equal(namesFromDoorState(said({ usersExclusive: true }), pinned), "reserved");
  assert.equal(namesFromDoorState(said({ usersExclusive: false }), pinned), "open");
  assert.equal(namesFromDoorState(said({}), pinned), "unknown", "a door from before the field");
  assert.equal(namesFromDoorState(said({ usersExclusive: "true" }), pinned), "unknown", "only the boolean");
  assert.equal(namesFromDoorState({ ...said({ usersExclusive: true }), bot: "@other:example.tv" }, pinned), "unknown", "another bridge's word");
  assert.equal(namesFromDoorState({ ...said({ usersExclusive: true }), userPatterns: ["@.*:example\\.tv"] }, pinned), "unknown", "a wider namespace");
  assert.equal(namesFromDoorState(null, pinned), "unknown", "no answer");
  assert.equal(namesFromDoorState(said({ usersExclusive: true }), null), "none", "no bridge set up");
});

test("bundle: the host's record counts only for the pinned bridge — another exclusive pattern is unknown", () => {
  assert.equal(namesFromHostFile(said({ usersExclusive: true }), pinned), "reserved");
  assert.equal(namesFromHostFile({ ...said({ usersExclusive: true }), userPatterns: ["@_ooye_.*:example\\.tv"] }, pinned), "unknown",
    "the registration keeps ANOTHER pattern exclusive than the one this install trusts: nothing is trusted");
  assert.equal(namesFromHostFile(said({}), pinned), "unknown", "a record from before the field");
  assert.equal(namesFromHostFile(said({ usersExclusive: false }), pinned), "open");
  assert.equal(namesFromHostFile({ ...said({ usersExclusive: true }), v: 2 }, pinned), "unknown");
  assert.equal(namesFromHostFile(null, pinned), "none", "no bridge on this box");
});

test("the matcher is the reported pattern, anchored, on our own server only", () => {
  const m = matcherFrom(["@_ooye_.*:example\\.tv"], "example.tv")!;
  assert.equal(m("@_ooye_someone:example.tv"), true);
  assert.equal(m("@discord_1:example.tv"), false, "another shape is not the bridge, whatever isDiscordGhost says");
  assert.equal(m("@_ooye_someone:example.tv.evil.example"), false, "a server that only starts like ours");
  assert.equal(m("x@_ooye_someone:example.tv"), false, "anchored");
  assert.equal(matcherFrom([], "example.tv"), null);
  assert.equal(matcherFrom(["(unclosed"], "example.tv"), null, "a pattern that does not compile: nothing is trusted");
});
