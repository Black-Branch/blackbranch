// A subtitle pick reaches the server at once: the status poll (useStreamStatusPoll.ts) carries the
// language a tab wants translated (`cc`), and it fires as soon as the subtitles are switched on or a
// language is picked — not at the next 30 s tick. Any other setting changing asks nothing.
// The real hook, mounted; the change is made as the CC menu makes it (the setting written, then the
// page's `bb:setting` event with its key).
// Run: systemd-run --user --scope -p MemoryMax=3G node --test app/lib/statusPollCaptions.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "./testDom.ts";
import "./testTsx.ts";

const polls: URL[] = [];
(globalThis as Record<string, unknown>).fetch = async (input: RequestInfo | URL) => {
  const u = new URL(String(input), "https://example.org");
  if (u.pathname === "/api/stream/status") polls.push(u);
  return new Response(JSON.stringify({ live: true, viewers: 3 }), { status: 200, headers: { "Content-Type": "application/json" } });
};
Object.assign(globalThis, { CustomEvent: dom.window.CustomEvent, Event: dom.window.Event, sessionStorage: dom.window.sessionStorage });

const { useStreamStatusPoll } = await import("./useStreamStatusPoll.ts");
const { settingSet } = await import("./settingsRegistry.ts");
const { createRoot } = await import("react-dom/client");

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
/** The CC menu's write: the value stored, then the page's settings event. */
const pick = async (ls: string, value: string) => {
  await act(async () => {
    settingSet(ls, value);
    window.dispatchEvent(new dom.window.CustomEvent("bb:setting", { detail: ls }));
  });
  await flush();
};

test("switching subtitles on or picking a language polls at once with the language; another setting does not poll", async () => {
  localStorage.clear();
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  function Probe() {
    const sourceRef = React.useRef("youtube");
    useStreamStatusPoll(true, null, null, () => {}, sourceRef, "live");
    return null;
  }
  await act(async () => { root.render(React.createElement(Probe)); });
  await flush();
  assert.equal(polls.length, 1, "the mount's poll");
  assert.equal(polls[0]!.searchParams.get("cc"), null, "subtitles off: no language asked");

  await pick("chatStyle_captionsLang", "es");
  assert.equal(polls.length, 2, "a language picked: polled at once");
  assert.equal(polls[1]!.searchParams.get("cc"), null, "still off: nothing to translate yet");

  await pick("chatStyle_captionsOn", "1");
  assert.equal(polls.length, 3, "switched on: polled at once");
  assert.equal(polls[2]!.searchParams.get("cc"), "es");

  await pick("chatStyle_captionsLang", "fr");
  assert.equal(polls.length, 4);
  assert.equal(polls[3]!.searchParams.get("cc"), "fr", "the new language rides the poll");

  await pick("chatStyle_captionsFont", "serif");
  assert.equal(polls.length, 4, "another setting: no poll");

  await act(async () => { root.unmount(); });
  host.remove();
  await pick("chatStyle_captionsLang", "de");
  assert.equal(polls.length, 4, "unmounted: the listener is gone");
});
