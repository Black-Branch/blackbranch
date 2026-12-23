// The in-house player's part in the device's one level and the visit's muted-or-not
// (playerVolume.ts, visitMute.ts), mounted for real: the first player of a visit starts as the
// setting says, the next as the viewer left the last, and its slider writes the one level every
// other player starts at. The stream itself never connects here (the offer hangs).
// Run: systemd-run --user --scope -p MemoryMax=6G env -u DATABASE_URL node --test app/features/player/nativePlayerVisit.render.test.ts
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { React, act, dom } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
import { leaveMuted, newVisit, visitMuted } from "../../lib/visitMute.ts";
import { VOLUME_KEY } from "../../lib/playerVolume.ts";

const { default: StreamplaceThinPlayer } = await import("@/app/features/player/StreamplaceThinPlayer");
const { createRoot } = await import("react-dom/client");

class FakePC extends EventTarget {
  connectionState = "new";
  iceConnectionState = "new";
  iceGatheringState = "complete";
  localDescription = { type: "offer", sdp: "v=0" };
  addTransceiver() {}
  async createOffer() { return { type: "offer", sdp: "v=0" }; }
  async setLocalDescription() {}
  async setRemoteDescription() {}
  async getStats() { return new Map(); }
  getReceivers() { return []; }
  close() { this.connectionState = "closed"; }
}
const g = globalThis as Record<string, unknown>;
g.RTCPeerConnection = FakePC;
g.MediaStream = class { addTrack() {} };
g.fetch = (_url: string, init?: RequestInit) => new Promise((_, reject) => {
  init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
});
const media = dom.window.HTMLMediaElement.prototype as unknown as Record<string, unknown>;
media.play = () => Promise.resolve();
media.pause = () => {};

const timersOn = new WeakSet<object>();
async function mount(t: { mock: typeof mock }, startMuted: boolean) {
  if (!timersOn.has(t)) { t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] }); timersOn.add(t); }
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(StreamplaceThinPlayer, { startMuted, channel: "casey.example", onFallback: () => {} }));
  });
  await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });
  return {
    mute: () => host.querySelector<HTMLButtonElement>('button[title="Mute"], button[title="Unmute"]')!,
    slider: () => host.querySelector<HTMLInputElement>('input[aria-label="Volume"]'),
    unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); },
  };
}

test("the visit's first player follows the setting; unmuted by hand, the next starts unmuted whatever the setting says", async (t) => {
  newVisit();
  dom.window.localStorage.clear();
  const first = await mount(t, true);
  assert.equal(first.mute().title, "Unmute", "started muted, as the setting says");
  await act(async () => { first.mute().click(); });
  assert.equal(first.mute().title, "Mute");
  await first.unmount();
  assert.equal(visitMuted(), false);

  const next = await mount(t, true);
  assert.equal(next.mute().title, "Mute", "starts as the last player was left");
  await next.unmount();
});

test("left muted, the next starts muted even where the setting would not", async (t) => {
  leaveMuted(true);
  const p = await mount(t, false);
  assert.equal(p.mute().title, "Unmute");
  await p.unmount();
  newVisit();
});

test("a level from the device's one level is where the in-house player starts; its slider writes that one level", async (t) => {
  newVisit();
  dom.window.localStorage.clear();
  dom.window.localStorage.setItem("player_volume_native", "0.4"); // set on this player before the one level
  const p = await mount(t, false);
  assert.equal(dom.window.localStorage.getItem(VOLUME_KEY), "0.4", "moved onto the one level");
  assert.equal(dom.window.localStorage.getItem("player_volume_native"), null);
  const slider = p.slider();
  assert.ok(slider, "the volume slider was not found");
  assert.equal(slider.value, "40");
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
    set.call(slider, "70");
    slider.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  assert.equal(dom.window.localStorage.getItem(VOLUME_KEY), "0.7");
  await p.unmount();
  dom.window.localStorage.clear();
});
