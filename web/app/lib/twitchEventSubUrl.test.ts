// Run: node --test app/lib/twitchEventSubUrl.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { EVENTSUB_WS_URL, isEventSubReconnectUrl } from "./twitchEventSubUrl.ts";

test("a reconnect_url on Twitch's EventSub host is followed", () => {
  // The shape Twitch documents for session_reconnect.
  assert.equal(isEventSubReconnectUrl("wss://eventsub.wss.twitch.tv?reconnect_id=abc123"), true);
  assert.equal(isEventSubReconnectUrl("wss://eventsub.wss.twitch.tv/ws?reconnect_id=abc"), true);
  assert.equal(isEventSubReconnectUrl(EVENTSUB_WS_URL), true);
});

test("any other address is refused", () => {
  for (const bad of [
    "ws://eventsub.wss.twitch.tv/ws",               // not TLS
    "wss://eventsub.wss.twitch.tv.example.test/ws", // a host that merely starts with Twitch's
    "wss://evil.test/?eventsub.wss.twitch.tv",
    "wss://x.eventsub.wss.twitch.tv/ws",
    "wss://eventsub.wss.twitch.tv:8443/ws",
    Object.assign(new URL(EVENTSUB_WS_URL), { username: "u", password: "p" }).href, // credentials in the URL
    "https://eventsub.wss.twitch.tv/ws",
    "wss://10.0.0.1/ws",
    "not a url", "", undefined, null, 42,
  ]) {
    assert.equal(isEventSubReconnectUrl(bad), false, String(bad));
  }
});
