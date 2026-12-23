// The replay band's first row, the position across the whole stream (moved out of the video box
// into the band), on a real mount of ReplayBand: the gaps the chosen platform's recordings leave and
// a tick per chapter after the start; moving it seeks the replay to that stream time; a stream with
// no box still has the bar. Folded, the band is inert (nothing in it can be reached). The band
// reports its body's height as the page measures it, the number the fold and the desktop video's
// fit read. (That the height follows the content up to the cap, and the fold's frames, are layout:
// the headless look measures them.)
//
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/components/replayBandPosition.render.test.ts
import "../lib/testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../lib/testDom.ts";
import "../lib/testTsx.ts";
import type { PastStream } from "../lib/pastStreams.ts";

const { ReplayBand } = await import("@/app/components/ReplayBand");
const { takeReplaySeeks, setReplayNow } = await import("@/app/lib/replayState");
const { createRoot } = await import("react-dom/client");

const g = globalThis as unknown as Record<string, unknown>;
g.self ??= dom.window;
g.getComputedStyle ??= dom.window.getComputedStyle.bind(dom.window);
// The page's observer, standing in for layout: it reports the height the test sets.
let reportedHeight = 0;
class FakeObserver {
  cb: (entries: { borderBoxSize: { blockSize: number }[] }[]) => void;
  constructor(cb: FakeObserver["cb"]) { this.cb = cb; }
  observe() { this.cb([{ borderBoxSize: [{ blockSize: reportedHeight }] }]); }
  unobserve() {}
  disconnect() {}
}
g.ResizeObserver = FakeObserver;

const ZERO = Date.parse("2026-12-09T20:00:00.000Z");
/** PeerTube in two pieces with a gap (1500–1800 s), three chapters. */
const stream = (over: Partial<PastStream> = {}): PastStream => ({
  streamId: "s-bar", title: "A made-up stream", startedAt: new Date(ZERO).toISOString(), zero: ZERO, length: 3600,
  recordings: [],
  chapters: [{ t: 0, title: "Opening" }, { t: 600, title: "The first subject" }, { t: 2400, title: "Questions" }],
  pieces: [{ platform: "peertube", recordingId: "uuid-one", at: 0, length: 1500 }, { platform: "peertube", recordingId: "uuid-two", at: 1800, length: 1800 }],
  transcriptLangs: [],
  ...over,
});

async function mount(s: PastStream, { open = true, narrow = false } = {}) {
  const heights: number[] = [];
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  const render = (o: boolean) => React.createElement(ReplayBand, { stream: s, narrow, open: o, onHeight: (px: number) => { heights.push(px); } });
  await act(async () => { root.render(render(open)); });
  return {
    host, heights,
    setOpen: (o: boolean) => act(async () => { root.render(render(o)); }),
    done: async () => { await act(async () => { root.unmount(); }); host.remove(); },
  };
}

function slide(input: HTMLInputElement, value: number) {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, String(value));
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
}

test("the band's first row is the position bar: the gap and the chapters marked, the viewer's moment as its value, above the boxes", async () => {
  setReplayNow(700, "peertube");
  const { host, done } = await mount(stream());
  try {
    const band = host.querySelector("[data-replay-band]")!;
    const bar = band.querySelector<HTMLInputElement>('input[type="range"][aria-label="Position"]')!;
    assert.ok(bar, "the bar is in the band");
    assert.equal(band.querySelectorAll("[data-gap]").length, 1, "one gap, 1500–1800 s");
    assert.equal(band.querySelectorAll("[data-chapter-tick]").length, 2, "a tick per chapter after the start");
    assert.equal(bar.max, "3600");
    assert.equal(bar.value, "700");
    const body = band.firstElementChild!;
    assert.ok(body.firstElementChild!.contains(bar), "the bar's row comes first");
    assert.ok(body.querySelector("section") !== null && body.firstElementChild!.querySelector("section") === null, "the boxes under it");
    assert.ok(band.classList.contains("page-text-scope"), "its text follows Text › Pages, as the VODs list's does");
    assert.ok([...band.querySelectorAll("section")].every((s) => s.classList.contains("bb-card")), "the boxes are the site's cards: Colours › Cards reaches them");
  } finally {
    setReplayNow(0, null);
    await done();
  }
});

test("moving the bar seeks the replay to that stream time, a piece of another recording included", async () => {
  const seeks: number[] = [];
  const release = takeReplaySeeks((t) => { seeks.push(t); });
  const { host, done } = await mount(stream());
  try {
    const bar = host.querySelector<HTMLInputElement>('input[aria-label="Position"]')!;
    slide(bar, 600);
    slide(bar, 2400);
    assert.deepEqual(seeks, [600, 2400]);
  } finally {
    release();
    await done();
  }
});

// The bar laid out 360 px wide from x = 20: 10 s a pixel, the ticks at 600 s (x 80) and 2400 s (x 260).
const LEFT = 20;
const xAt = (t: number) => LEFT + t / 10;
function layOut(bar: HTMLInputElement) {
  const wrap = bar.parentElement!;
  wrap.getBoundingClientRect = () => ({ left: LEFT, top: 400, width: 360, height: 20, right: LEFT + 360, bottom: 420, x: LEFT, y: 400, toJSON() {} }) as DOMRect;
  return wrap;
}
/** A pointer event as the browser sends it, from the range (the wrapper hears it as it bubbles). */
function pointer(el: Element, type: string, clientX: number, pointerType: "mouse" | "touch", buttons = 0, button = 0) {
  act(() => {
    const e = new dom.window.MouseEvent(type, { bubbles: true, clientX, buttons, button });
    Object.defineProperty(e, "pointerType", { value: pointerType });
    el.dispatchEvent(e);
  });
}
const label = () => dom.window.document.querySelector("[data-scrub-label]");

test("pointing along the bar shows the chapter under the pointer by its title, with the time there; leaving the bar takes it away", async () => {
  const { host, done } = await mount(stream());
  try {
    const bar = host.querySelector<HTMLInputElement>('input[aria-label="Position"]')!;
    layOut(bar);
    pointer(bar, "pointermove", xAt(1000), "mouse");
    assert.match(label()?.textContent ?? "", /The first subject/);
    assert.match(label()!.textContent!, /16:40/);
    pointer(bar, "pointermove", xAt(50), "mouse");
    assert.match(label()!.textContent!, /Opening/, "before the first tick: the chapter the stream opens with");
    pointer(bar, "pointermove", xAt(3000), "mouse");
    assert.match(label()!.textContent!, /Questions.*50:00/);
    pointer(bar, "pointerout", xAt(3000), "mouse");
    assert.equal(label(), null);
  } finally {
    await done();
  }
});

test("a click on or just beside a chapter's tick goes to that chapter's start exactly, after the bar's own seek; farther off it stays where it was clicked", async () => {
  const seeks: number[] = [];
  const release = takeReplaySeeks((t) => { seeks.push(t); });
  const { host, done } = await mount(stream());
  try {
    const bar = host.querySelector<HTMLInputElement>('input[aria-label="Position"]')!;
    layOut(bar);
    // 5 px right of the 600 s tick: the range jumps to 650 s, the click lands on 600 s.
    pointer(bar, "pointerdown", xAt(650), "mouse", 1);
    slide(bar, 650);
    pointer(bar, "pointerup", xAt(650), "mouse");
    assert.deepEqual(seeks, [650, 600]);
    // A finger 6 px left of the 2400 s tick, the same reach.
    seeks.length = 0;
    pointer(bar, "pointerdown", xAt(2340), "touch");
    slide(bar, 2340);
    pointer(bar, "pointerup", xAt(2340), "touch");
    assert.deepEqual(seeks, [2340, 2400]);
    // 15 px off the tick: where it was clicked.
    seeks.length = 0;
    pointer(bar, "pointerdown", xAt(750), "mouse", 1);
    slide(bar, 750);
    pointer(bar, "pointerup", xAt(750), "mouse");
    assert.deepEqual(seeks, [750]);
  } finally {
    release();
    await done();
  }
});

test("a right-click beside a chapter's tick goes nowhere", async () => {
  const seeks: number[] = [];
  const release = takeReplaySeeks((t) => { seeks.push(t); });
  const { host, done } = await mount(stream());
  try {
    const bar = host.querySelector<HTMLInputElement>('input[aria-label="Position"]')!;
    layOut(bar);
    pointer(bar, "pointerdown", xAt(650), "mouse", 2, 2);
    pointer(bar, "pointerup", xAt(650), "mouse", 0, 2);
    assert.deepEqual(seeks, []);
  } finally {
    release();
    await done();
  }
});

test("pressing and dragging moves freely: no snap to a tick, even when the drag ends beside one", async () => {
  const seeks: number[] = [];
  const release = takeReplaySeeks((t) => { seeks.push(t); });
  const { host, done } = await mount(stream());
  try {
    const bar = host.querySelector<HTMLInputElement>('input[aria-label="Position"]')!;
    layOut(bar);
    pointer(bar, "pointerdown", xAt(620), "mouse", 1);
    slide(bar, 620);
    pointer(bar, "pointermove", xAt(1000), "mouse", 1);
    slide(bar, 1000);
    pointer(bar, "pointermove", xAt(610), "mouse", 1);
    slide(bar, 610);
    pointer(bar, "pointerup", xAt(610), "mouse");
    assert.deepEqual(seeks, [620, 1000, 610], "second by second, as dragged");
  } finally {
    release();
    await done();
  }
});

test("a finger: the title shows while it is down and dragging, and goes when it lifts", async () => {
  const { host, done } = await mount(stream());
  try {
    const bar = host.querySelector<HTMLInputElement>('input[aria-label="Position"]')!;
    layOut(bar);
    pointer(bar, "pointermove", xAt(1000), "touch");
    assert.equal(label(), null, "no label before the finger is down");
    pointer(bar, "pointerdown", xAt(1000), "touch");
    assert.match(label()?.textContent ?? "", /The first subject/);
    pointer(bar, "pointermove", xAt(2500), "touch");
    assert.match(label()!.textContent!, /Questions/);
    pointer(bar, "pointerup", xAt(2500), "touch");
    assert.equal(label(), null);
  } finally {
    await done();
  }
});

test("the copy-link with the time sits at the bar's right end, whatever boxes are drawn, and nowhere else", async () => {
  setReplayNow(700, "peertube");
  for (const [s, narrow] of [
    [stream({ transcriptLangs: ["en"],pieces: [...stream().pieces, { platform: "youtube", recordingId: "ytvideo0001", at: 0, length: null }] }), false],
    [stream({ transcriptLangs: ["en"],pieces: [...stream().pieces, { platform: "youtube", recordingId: "ytvideo0001", at: 0, length: null }] }), true],
    [stream(), false], // one platform: no Watch on box
  ] as const) {
    const { host, done } = await mount(s, { narrow });
    try {
      const links = [...host.querySelectorAll('button[aria-label="Copy link"]')];
      assert.equal(links.length, 1, "one link");
      const row = host.querySelector("[data-replay-band]")!.firstElementChild!.firstElementChild!;
      assert.ok(row.lastElementChild === links[0] && row.contains(host.querySelector('input[aria-label="Position"]')), "the bar, then the link");
      assert.match(links[0]!.textContent ?? "", /11:40/, "with the time");
      if (narrow) assert.equal(host.querySelector(".chrome-segmented")!.parentElement!.children.length, 1, "the switch has its row to itself");
    } finally {
      await done();
    }
  }
  setReplayNow(0, null);
});

test("a lone box takes the band's whole width", async () => {
  const one = await mount(stream());
  try {
    const cols = [...one.host.querySelectorAll<HTMLElement>("[data-box-column]")];
    assert.equal(cols.length, 1);
    assert.equal(cols[0]!.style.maxWidth, "", "no width cap");
    assert.equal(cols[0]!.style.flexGrow, "1");
  } finally {
    await one.done();
  }
});

test("a stream with one platform, no chapters and no transcript: the band holds the bar alone", async () => {
  const { host, done } = await mount(stream({ chapters: [], pieces: [{ platform: "peertube", recordingId: "uuid-one", at: 0, length: 3600 }] }));
  try {
    assert.ok(host.querySelector('input[aria-label="Position"]'));
    assert.ok(host.querySelector('button[aria-label="Copy link"]'), "the link is still there");
    assert.equal(host.querySelectorAll("section").length, 0);
    assert.equal(host.querySelectorAll("[data-gap], [data-chapter-tick]").length, 0);
  } finally {
    await done();
  }
});

test("folded, the band is inert; unfolded, it is not; its body's height is reported for the fold and the video's fit", async () => {
  reportedHeight = 132;
  const m = await mount(stream(), { open: false });
  try {
    const band = m.host.querySelector<HTMLElement>("[data-replay-band]")!;
    assert.equal(band.hasAttribute("inert"), true, "folded: nothing in it is reachable");
    assert.equal(band.style.height, "var(--replay-band-h)");
    assert.deepEqual(m.heights, [132], "measured once, as the page lays it out");
    await m.setOpen(true);
    assert.equal(band.hasAttribute("inert"), false);
    assert.ok(m.host.querySelector("[data-replay-band]") === band, "the same band: unfolding animates, it never remounts");
  } finally {
    reportedHeight = 0;
    await m.done();
  }
});

test("phone: the bar sits above the box switch", async () => {
  const { host, done } = await mount(stream({ transcriptLangs: ["en"],pieces: [...stream().pieces, { platform: "youtube", recordingId: "ytvideo0001", at: 0, length: null }] }), { narrow: true });
  try {
    const body = host.querySelector("[data-replay-band]")!.firstElementChild!;
    assert.ok(body.firstElementChild!.querySelector('input[aria-label="Position"]'), "the bar first");
    assert.ok(body.children[1]!.querySelector(".chrome-segmented"), "the switch under it");
  } finally {
    await done();
  }
});
