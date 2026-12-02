// The stream cards the Admin Panel shows from this feature (Utility → Timer, Support bar, Effects)
// follow the panels redesign's row rules (task 88): one line per setting, one Save per card that is
// there and disabled until a change, a switch that applies at once above the boxes, help behind
// "?". The actions (Start, Add, Start night…) stay buttons of their own: they are not settings.
// Element assertions compare with === (a failed assert.equal on a jsdom element inspects the DOM).
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/features/moderation/streamCards.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

// No live socket in a test: the timer's frame never comes, which is the "connecting" state.
class NoSocket { onopen = null; onclose = null; onerror = null; onmessage = null; readyState = 0; close() {} send() {} }
(globalThis as unknown as { WebSocket: unknown }).WebSocket = NoSocket;
(dom.window as unknown as { WebSocket: unknown }).WebSocket = NoSocket;

const { default: TimerSection } = await import("./sections/TimerSection.tsx");
const { default: BarSection } = await import("./sections/BarSection.tsx");
const { default: EffectsSection } = await import("./sections/EffectsSection.tsx");
const { createRoot } = await import("react-dom/client");

let sent: { url: string; body: unknown }[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  sent.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

async function mount(C: unknown) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  const notes: string[] = [];
  await act(async () => { root.render(React.createElement(C as never, { note: (m: string) => notes.push(m) })); });
  return { el, notes, unmount: () => act(async () => { root.unmount(); el.remove(); }) };
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
}
const byLabel = (el: Element, name: string) => {
  const l = [...el.querySelectorAll("label")].find((x) => x.textContent === name);
  assert.ok(l, `a row named "${name}"`);
  return el.ownerDocument.getElementById(l!.htmlFor) as HTMLInputElement;
};
const saves = (card: Element) => [...card.querySelectorAll("button")].filter((b) => b.textContent === "Save") as HTMLButtonElement[];
const submit = (form: Element) => act(async () => { form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });

test("Timer: the clock's settings are one-line rows under ONE Save that sends both; the actions are their own buttons", async () => {
  const { el, unmount, notes } = await mount(TimerSection);
  const cards = [...el.querySelectorAll("section")];
  const timer = cards.find((c) => c.querySelector("h2")?.textContent === "Timer")!;
  assert.ok(timer, "the Timer card");
  assert.equal(saves(timer).length, 1, "one Save");
  assert.equal(saves(timer)[0]!.disabled, true, "disabled until a change");
  for (const b of ["Start", "Pause", "Reset", "Add", "Remove"]) assert.ok([...timer.querySelectorAll("button")].some((x) => x.textContent === b), `the ${b} action`);
  await type(byLabel(timer, "Starting length"), "1h30m");
  await type(byLabel(timer, "Longest it can run"), "8h");
  assert.equal(saves(timer)[0]!.disabled, false);
  sent = [];
  await submit(timer.querySelector("form")!);
  assert.deepEqual(sent.map((s) => s.body), [
    { action: "config", config: { baseSec: 5400 } },
    { action: "cap", input: "8h" },
  ]);
  // A cap with no unit is refused before the call (it would read as seconds).
  await type(byLabel(timer, "Longest it can run"), "10");
  sent = [];
  await submit(timer.querySelector("form")!);
  assert.equal(sent.length, 0);
  assert.match(notes.at(-1) ?? "", /needs a unit/);
  // Fund the Night: actions only, no Save.
  const night = cards.find((c) => c.querySelector("h2")?.textContent === "Fund the Night")!;
  assert.ok(night, "the night's card");
  assert.equal(saves(night).length, 0);
  for (const n of ["Ends at", "Free hours", "Income goal ($)", "Extend by (hours)"]) byLabel(night, n);
  await unmount();
});

// Re-pinned by task 101: no sentence, no "?" (the segments rule is the wiki's).
test("Support bar: goal and rate under one Save; no sentence and no '?'", async () => {
  const { el, unmount } = await mount(BarSection);
  const card = el.querySelector("section")!;
  assert.equal(saves(card).length, 1);
  assert.ok(card.querySelector("[data-card-help], [data-help-button]") === null);
  await type(byLabel(card, "Goal ($)"), "200");
  sent = [];
  await submit(card.querySelector("form")!);
  assert.deepEqual(sent.map((s) => s.body), [{ action: "fill", value: 200 }], "only what changed is sent");
  await unmount();
});

test("Low-timer effects: the Pulse switch applies at once and sits above the three boxes, which share one Save", async () => {
  const { el, unmount } = await mount(EffectsSection);
  const card = el.querySelector("section")!;
  const sw = card.querySelector('[role="switch"]')!;
  assert.ok(sw, "a switch, not a checkbox");
  assert.ok(card.querySelector('input[type="checkbox"]') === null);
  const box = byLabel(card, "Starts at (seconds left)");
  assert.ok(!!(sw.compareDocumentPosition(box) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING), "the switch is above the boxes");
  const was = sw.getAttribute("aria-checked") === "true";
  sent = [];
  await act(async () => { (sw as HTMLElement).click(); });
  assert.deepEqual(sent.map((s) => s.body), [{ action: "config", config: { lowPulseEnabled: !was } }], "a flip saves at once");
  assert.equal(saves(card).length, 1);
  await type(box, "300");
  await type(byLabel(card, "Glow ceiling"), "0.5");
  sent = [];
  await submit(card.querySelector("form")!);
  assert.deepEqual(sent.map((s) => s.body), [{ action: "config", config: { lowThresholdSec: 300, lowGlowMax: 0.5 } }], "one call with what changed");
  await unmount();
});
