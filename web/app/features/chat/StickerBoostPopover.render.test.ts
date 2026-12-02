// The sticker boost control, mounted (task 109): it offers at most the growth the sticker has left,
// and at the sticker's largest it says "Max" and offers the re-post alone, at the floor.
//
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet node --test app/features/chat/StickerBoostPopover.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";
import { STICKER_BOOST_CAP } from "../../lib/coins.ts";

const FLOOR = 10;
(globalThis as unknown as { fetch: unknown }).fetch = async (url: string) =>
  String(url).includes("/api/store/prices")
    ? new Response(JSON.stringify({ prices: { sticker_boost: FLOOR }, e: 1000, purchasable: true }), { status: 200 })
    : new Response("{}", { status: 404 });

const { StickerBoostPopover } = await import("./StickerBoostPopover.tsx");
const { HttpError } = await import("../../lib/http.ts");
const { createRoot } = await import("react-dom/client");

async function mount(cumulative: number, answer?: (a: number) => Promise<void>) {
  const confirms: number[] = [];
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  const render = (c: number) => root.render(React.createElement(StickerBoostPopover as never, {
    x: 10, y: 10, cumulative: c, onClose: () => {}, onConfirm: async (a: number) => { confirms.push(a); if (answer) await answer(a); },
  }));
  await act(async () => { render(cumulative); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const panel = dom.window.document.querySelector("[data-chat-panel]") as HTMLElement;
  assert.ok(panel, "the control rendered");
  const buttons = () => [...panel.querySelectorAll("button")] as HTMLButtonElement[];
  const plus = () => buttons().find((b) => b.textContent === "+");
  const confirm = () => buttons()[buttons().length - 1]!;
  const click = async (b: HTMLButtonElement) => { await act(async () => { b.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); }); };
  const rerender = async (c: number) => { await act(async () => { render(c); }); };
  return { panel, plus, confirm, click, confirms, rerender, unmount: async () => { await act(async () => root.unmount()); host.remove(); } };
}

test("below the largest: the stepper stops at the growth left", async () => {
  const m = await mount(200); // 50 points of growth left, the floor 10
  assert.match(m.confirm().textContent ?? "", /^Boost for 10 /);
  for (let i = 0; i < 10; i++) { const p = m.plus(); if (p && !p.disabled) await m.click(p); }
  assert.match(m.confirm().textContent ?? "", new RegExp(`^Boost for ${STICKER_BOOST_CAP - 200} `), "the most it offers is the growth left");
  assert.equal(m.plus()!.disabled, true);
  assert.ok(![...m.panel.querySelectorAll("div")].some((d) => d.textContent === "Max"), "no Max label below the largest");
  await m.click(m.confirm());
  assert.deepEqual(m.confirms, [STICKER_BOOST_CAP - 200], "the amount it sends is the one it shows");
  await m.unmount();
});

test("at the largest: it says Max, offers no more points for size, and re-posts at the floor", async () => {
  const m = await mount(STICKER_BOOST_CAP);
  assert.ok([...m.panel.querySelectorAll("div")].some((d) => d.textContent === "Max"), "a Max label");
  assert.equal(m.plus(), undefined, "no stepper to add points for size");
  assert.match(m.confirm().textContent ?? "", /^Re-post for 10 /);
  await m.click(m.confirm());
  assert.deepEqual(m.confirms, [FLOOR]);
  await m.unmount();
});

test("the sticker grows while the control is open: the amount shown drops to the new most", async () => {
  const m = await mount(200);
  for (let i = 0; i < 10; i++) { const p = m.plus(); if (p && !p.disabled) await m.click(p); }
  assert.match(m.confirm().textContent ?? "", /^Boost for 50 /);
  await m.rerender(230); // another viewer's 30 landed: 20 points of growth left
  assert.match(m.confirm().textContent ?? "", /^Boost for 20 /);
  await m.click(m.confirm());
  assert.deepEqual(m.confirms, [20], "it never sends more than the sticker can still grow");
  await m.unmount();
});

// Fix round (S1b): the server's answer to an amount past the limit, exactly as the route sends it
// (409 { error: "past_max", min, max, cumulative }), reaches the control through postJsonOrThrow's
// HttpError. The control takes the sticker's real total from it.
const pastMax = (max: number, cumulative: number) => async () => {
  throw new HttpError(409, "past_max", { error: "past_max", min: FLOOR, max, cumulative });
};
const has = (m: { panel: HTMLElement }, text: string) => [...m.panel.querySelectorAll("div")].some((d) => d.textContent === text);

test("refused past the limit: the control takes the server's total and offers what is still possible", async () => {
  const m = await mount(200, pastMax(30, 220)); // its copy said 200; the sticker is really at 220
  for (let i = 0; i < 10; i++) { const p = m.plus(); if (p && !p.disabled) await m.click(p); }
  assert.match(m.confirm().textContent ?? "", /^Boost for 50 /);
  await m.click(m.confirm());
  assert.match(m.confirm().textContent ?? "", /^Boost for 30 /, "the most the server allows now");
  assert.equal(m.plus()!.disabled, true);
  assert.ok(has(m, "Up to 30 points"), "a label that says what is possible");
  assert.doesNotMatch(m.panel.textContent ?? "", /failed|past_max/i, "never 'failed' for an amount that was only past the limit");
  await m.unmount();
});

test("refused because the sticker reached its largest: Max and the re-post", async () => {
  const m = await mount(200, pastMax(FLOOR, STICKER_BOOST_CAP));
  for (let i = 0; i < 3; i++) { const p = m.plus(); if (p && !p.disabled) await m.click(p); }
  await m.click(m.confirm());
  assert.ok(has(m, "Max"), "Max");
  assert.match(m.confirm().textContent ?? "", /^Re-post for 10 /);
  assert.doesNotMatch(m.panel.textContent ?? "", /failed|past_max/i);
  await m.unmount();
});

// Task 113b: a refused boost refunded while the control is open. The control had taken the server's
// larger total from a past_max answer; the corrected total then arrives (the stickerTotal frame sets
// the row's boostCoins, the control's `cumulative`) and the control uses it: never a smaller top
// amount than the sticker can still take, and never a larger one.
test("the corrected total arrives while the control is open after a refusal: it offers exactly the growth now left", async () => {
  const m = await mount(200, pastMax(10, 240)); // refused: the sticker was really at 240 (a boost since refunded counted)
  try {
    for (let i = 0; i < 10; i++) { const p = m.plus(); if (p && !p.disabled) await m.click(p); }
    await m.click(m.confirm());
    assert.match(m.confirm().textContent ?? "", /^Boost for 10 /, "premise: the server's total was taken");
    await m.rerender(50); // the refund: the sticker's true total is 50
    for (let i = 0; i < 30; i++) { const p = m.plus(); if (p && !p.disabled) await m.click(p); }
    assert.match(m.confirm().textContent ?? "", new RegExp(`^Boost for ${STICKER_BOOST_CAP - 50} `), "the whole growth left, not the refused total's 10");
    assert.equal(m.plus()!.disabled, true, "and no more than that");
  } finally { await m.unmount(); }
});

test("a throttle answer shows a plain label, not the code", async () => {
  const m = await mount(100, async () => { throw new HttpError(429, "throttled", { error: "throttled", retryAfterSeconds: 4 }); });
  await m.click(m.confirm());
  assert.ok([...m.panel.querySelectorAll("[role=alert]")].some((d) => d.textContent === "Wait 4 seconds"));
  assert.doesNotMatch(m.panel.textContent ?? "", /throttled/);
  await m.unmount();
});
