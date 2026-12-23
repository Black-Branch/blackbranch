// React #185 ("maximum update depth exceeded") from dragging in a color picker or along a slider.
//
// The same rule as the chat box (features/chat/composerTypingLoop.render.test.ts): React 19.2 counts
// consecutive commits that end with work still waiting and throws at the 51st. A color picker and a
// slider send `input` events as fast as the pointer moves, so a control that writes state from a
// passive effect on each change leaves such work every time. One Windows Firefox hit it on the home
// page on 2026-12-17 (`site.client_errors`, the stack ending in the color input's change handler).
//
// The harness holds React's scheduler tasks while the events arrive, so only each event's own sync
// work runs. A change must finish its own work; it must leave nothing for later.
//
// Run: node --test app/components/settingsControlsLoop.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";

// React's scheduler captures setImmediate when it loads, so the gate goes in BEFORE react-dom.
type Job = () => void;
const realSetImmediate = globalThis.setImmediate;
const gate = { hold: false, queue: [] as Job[] };
(globalThis as unknown as { setImmediate: unknown }).setImmediate = ((fn: (...a: unknown[]) => void, ...args: unknown[]) => {
  if (gate.hold) { gate.queue.push(() => fn(...args)); return 0; }
  return realSetImmediate(fn, ...args);
}) as unknown as typeof setImmediate;

const { dom, React, act } = await import("../lib/testDom.ts");
await import("../lib/testTsx.ts");

const { ColorInput, Slider } = await import("./SettingsControls.tsx");
const { createRoot } = await import("react-dom/client");

const errors: unknown[] = [];
dom.window.addEventListener("error", (e) => { errors.push((e as ErrorEvent).error ?? (e as ErrorEvent).message); e.preventDefault(); });
process.on("uncaughtException", (e) => { errors.push(e); });

async function settle() {
  for (let i = 0; i < 20; i++) await new Promise<void>((r) => realSetImmediate(r));
  await new Promise<void>((r) => setTimeout(r, 20));
}

/** The control under a parent that keeps its value, the way every settings panel holds one. */
function Held({ kind }: { kind: "color" | "slider" }) {
  const [color, setColor] = React.useState("#000000");
  const [n, setN] = React.useState(0);
  return kind === "color"
    ? React.createElement(ColorInput, { value: color, onChange: setColor })
    : React.createElement(Slider, { label: "Size", min: 0, max: 200, value: n, onChange: setN, display: `${n} %` });
}

async function mount(kind: "color" | "slider") {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(Held, { kind })); });
  await act(async () => { await settle(); });
  const input = host.querySelector(kind === "color" ? 'input[type="color"]' : 'input[type="range"]');
  assert.ok(input, "the control mounted");
  return { host, input: input as HTMLInputElement, unmount: async () => { await act(async () => { root.unmount(); }); host.remove(); } };
}

const valueSetter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;

/** One step of a drag the way a browser delivers it: the value moves, then `input` fires. */
async function step(input: HTMLInputElement, value: string) {
  valueSetter.call(input, value);
  input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  // Microtasks (React's sync flush) and timers run; scheduler tasks wait.
  await new Promise<void>((r) => setTimeout(r, 2));
}

/** Drag through `n` values with React's scheduler tasks held, then release them. Returns the errors seen. */
async function drag(input: HTMLInputElement, values: string[]) {
  const before = errors.length;
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  gate.hold = true;
  try {
    for (const v of values) { if (errors.length !== before) break; await step(input, v); }
  } finally {
    gate.hold = false;
    for (const job of gate.queue.splice(0)) job();
    await settle();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  }
  return errors.slice(before);
}

const depth = (es: unknown[]) => es.filter((e) => /Maximum update depth|#185/.test(String((e as Error)?.message ?? e)));
const firstLines = (es: unknown[]) => depth(es).map((e) => String((e as Error).stack ?? e).split("\n").slice(0, 8).join("\n"));
const hex = (i: number) => "#" + (i * 3).toString(16).padStart(2, "0").repeat(3);

test("dragging through 80 colors while the browser holds React's scheduler tasks never trips React #185", async () => {
  const m = await mount("color");
  const seen = await drag(m.input, Array.from({ length: 80 }, (_, i) => hex(i + 1)));
  assert.deepEqual(firstLines(seen), [], "a color change left work for later and React counted it as a render loop");
  assert.equal(m.input.value, hex(80), "the picker ends on the last color of the drag");
  assert.equal((m.host.querySelector('input[type="text"]') as HTMLInputElement).value, hex(80), "the hex field shows the last color");
  await m.unmount();
});

test("dragging a slider through 80 values the same way never trips React #185, and its readout follows", async () => {
  const m = await mount("slider");
  const seen = await drag(m.input, Array.from({ length: 80 }, (_, i) => String(i + 1)));
  assert.deepEqual(firstLines(seen), [], "a slider step left work for later and React counted it as a render loop");
  assert.equal(m.input.value, "80");
  assert.equal((m.host.querySelector('input[type="text"]') as HTMLInputElement).value, "80", "the typeable readout shows the last value");
  await m.unmount();
});

test("retry: a second drag after the held work has run stays clean", async () => {
  const m = await mount("color");
  assert.deepEqual(firstLines(await drag(m.input, Array.from({ length: 60 }, (_, i) => hex(i + 1)))), []);
  assert.deepEqual(firstLines(await drag(m.input, Array.from({ length: 60 }, (_, i) => hex(60 - i)))), []);
  assert.equal(m.input.value, hex(1));
  await m.unmount();
});

/** Type into a text field the way a person does: focus, the text arrives, then Enter or a blur. */
async function type(field: HTMLInputElement, text: string, end: "enter" | "blur") {
  await act(async () => { field.focus(); });
  await act(async () => {
    valueSetter.call(field, text);
    field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  await act(async () => {
    if (end === "enter") field.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    else field.blur();
  });
}

test("typing the short hex #1a2 is left as typed, and Enter commits #11aa22", async () => {
  const m = await mount("color");
  const field = m.host.querySelector('input[type="text"]') as HTMLInputElement;
  await act(async () => { field.focus(); });
  await act(async () => {
    valueSetter.call(field, "#1a2");
    field.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
  assert.equal(field.value, "#1a2", "a short hex is not rewritten mid-entry");
  await act(async () => { field.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  assert.equal(field.value, "#11aa22", "the field shows the committed color");
  assert.equal(m.input.value, "#11aa22", "the swatch took the committed color");
  await m.unmount();
});

test("typing garbage into the hex field and leaving it falls back to the color", async () => {
  const m = await mount("color");
  const field = m.host.querySelector('input[type="text"]') as HTMLInputElement;
  await type(field, "#11aa22", "enter");
  await type(field, "zz9", "blur");
  assert.equal(field.value, "#11aa22", "the invalid entry is dropped for the value");
  assert.equal(m.input.value, "#11aa22");
  await m.unmount();
});

test("a slider's readout typed and committed with Enter moves the slider", async () => {
  const m = await mount("slider");
  const field = m.host.querySelector('input[type="text"]') as HTMLInputElement;
  await type(field, "42", "enter");
  assert.equal(m.input.value, "42", "the slider moved to the typed value");
  assert.equal(field.value, "42", "the readout shows it");
  await m.unmount();
});
