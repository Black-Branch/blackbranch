// The replay band's search box, on a real mount of ReplayBand: drawn only for a stream whose
// transcript the site keeps; typing asks the public search route once the person pauses, the count
// and the lines come back with the words marked and a speaker other than the owner named, and a
// click seeks the replay to the line's time. On a phone the box is the switch's third choice, and
// what was typed stays when the switch moves away and back. (That the list scrolls inside the box
// and never grows the page is a layout fact: the headless look checks it.)
//
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/components/replayBandSearch.render.test.ts
import "../lib/testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../lib/testDom.ts";
import "../lib/testTsx.ts";
import type { PastStream } from "../lib/pastStreams.ts";

const { ReplayBand } = await import("@/app/components/ReplayBand");
const { takeReplaySeeks } = await import("@/app/lib/replayState");
const { createRoot } = await import("react-dom/client");

const g = globalThis as unknown as Record<string, unknown>;
g.self ??= dom.window;
g.getComputedStyle ??= dom.window.getComputedStyle.bind(dom.window);
g.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const ZERO = Date.parse("2026-12-09T20:00:00.000Z");
const stream = (over: Partial<PastStream> = {}): PastStream => ({
  streamId: "s-said", title: "A made-up stream", startedAt: new Date(ZERO).toISOString(), zero: ZERO, length: 7200,
  recordings: [], chapters: [{ t: 0, title: "Opening" }, { t: 3000, title: "A second subject" }],
  pieces: [{ platform: "peertube", recordingId: "uuid-a", at: 0, length: 7200 }, { platform: "youtube", recordingId: "ytvideo0001", at: 0, length: null }],
  transcriptLangs: ["en"],
  ...over,
});

// The search route: made-up lines for "bridge", nothing for anything else.
const asked: string[] = [];
g.fetch = async (input: RequestInfo | URL) => {
  const u = new URL(String(input), "https://example.org");
  asked.push(`${u.pathname}?${u.searchParams.get("q")}`);
  const body = u.searchParams.get("q") === "bridge"
    ? { count: 2, results: [{ t: 60, speaker: null, text: "The made-up bridge plan comes first." }, { t: 2463.5, speaker: "guest", text: "A Bridge is only as good as its plan." }] }
    : { count: 0, results: [] };
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
};

const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const pause = () => act(async () => { await new Promise((r) => setTimeout(r, 320)); });
function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(el, value);
    el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
}

async function mount(s: PastStream, narrow: boolean) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(ReplayBand, { stream: s, narrow, open: true, onHeight: () => {} })); });
  return { host, done: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}

test("desktop: the box sits between Chapters and Source; a search shows the count and the lines, and a click seeks to the line", async () => {
  const seeks: number[] = [];
  const release = takeReplaySeeks((t) => { seeks.push(t); });
  const { host, done } = await mount(stream(), false);
  try {
    assert.deepEqual([...host.querySelectorAll("section")].map((s) => s.getAttribute("aria-label")), ["Chapters", "Transcript", "Source"]);
    const box = host.querySelector('section[aria-label="Transcript"]')!;
    const field = box.querySelector<HTMLInputElement>('input[type="search"]')!;
    assert.ok(field);
    asked.length = 0;
    type(field, "b");
    await pause();
    assert.deepEqual(asked, [], "one letter is not searched");
    type(field, "bri");
    type(field, "bridge");
    await pause();
    assert.deepEqual(asked, ["/api/streams/s-said/search?bridge"], "asked once, after the pause, for the last words");
    assert.match(text(box.firstElementChild), /2 results$/);
    const rows = [...box.querySelectorAll("ol li button")];
    const cells = (b: Element) => [...b.children].map(text).join(" | ");
    assert.deepEqual(rows.map(cells), ["1:00 | The made-up bridge plan comes first.", "41:03 | guest · A Bridge is only as good as its plan."]);
    assert.deepEqual([...box.querySelectorAll("mark")].map(text), ["bridge", "Bridge"], "the words marked, in any case");
    await act(async () => { (rows[1] as HTMLButtonElement).click(); });
    assert.deepEqual(seeks, [2463.5], "the replay seeks to the line's time into the stream");

    type(field, "nothing like it");
    await pause();
    assert.match(text(box.firstElementChild), /0 results$/);
    assert.equal(box.querySelectorAll("ol li").length, 0);
  } finally {
    release();
    await done();
  }
});

test("a stream with no transcript: no search box", async () => {
  const { host, done } = await mount(stream({ transcriptLangs: [] }), false);
  try {
    assert.deepEqual([...host.querySelectorAll("section")].map((s) => s.getAttribute("aria-label")), ["Chapters", "Source"]);
    assert.equal(host.querySelector('input[type="search"]'), null);
  } finally {
    await done();
  }
});

test("phone: Transcript is the switch's second choice, and the words typed stay when the switch moves away and back", async () => {
  const { host, done } = await mount(stream(), true);
  try {
    const choices = () => [...host.querySelectorAll<HTMLButtonElement>(".chrome-segmented button")];
    assert.deepEqual(choices().map(text), ["Chapters", "Transcript", "Source"]);
    await act(async () => { choices()[1]!.click(); });
    const field = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    assert.ok(field, "the search box");
    type(field, "bridge");
    await pause();
    assert.equal(host.querySelectorAll("ol li").length, 2);
    assert.match(text(field.parentElement), /2 results/, "the count beside the field: the phone's box has no head");
    await act(async () => { choices()[0]!.click(); });
    assert.equal(host.querySelector('input[type="search"]'), null);
    await act(async () => { choices()[1]!.click(); });
    assert.equal(host.querySelector<HTMLInputElement>('input[type="search"]')?.value, "bridge");
    assert.equal(host.querySelectorAll("ol li").length, 2);
  } finally {
    await done();
  }
});
