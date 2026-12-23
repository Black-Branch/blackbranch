// A line the site sent on to other platforms cycles its bar and dot through the
// site's colour and each destination's, by OPACITY: the bar and the dot keep the
// site's colour as their own background and hold one layer per leg, layer k in
// colour k+1 and the last in the site's colour again, each naming its own fade.
// A line that went nowhere else has no layers.
// The last tests read globals.css: animation timing and the off-switches are style
// rules no renderer here can see (the tests rule's exception for paint-only rules).
//
// Run: node --test app/features/chat/piLayers.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dom, React, act } from "../../lib/testDom.ts";
import { stripCssComments } from "../../lib/testSource.ts";
import { installResizeObserverStub, installRafStub } from "../../lib/testTsx.ts";

installResizeObserverStub();
installRafStub();
for (const k of ["HTMLElement", "Node", "Element"] as const) {
  (globalThis as Record<string, unknown>)[k] ??= dom.window[k];
}
const { default: ChatMessage } = await import("./ChatMessage.tsx");
const { platformColorVar } = await import("../../lib/platformColors.ts");
const { createRoot } = await import("react-dom/client");

type Props = Parameters<typeof ChatMessage>[0];
type Msg = Props["msg"];

const mounted: (() => Promise<void>)[] = [];
test.afterEach(async () => { for (const u of mounted.splice(0)) await u(); });

async function render(msg: Msg): Promise<HTMLElement> {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(ChatMessage, { msg, emotes: {} })); });
  mounted.push(async () => { await act(async () => { root.unmount(); }); host.remove(); });
  return host;
}

const line = (id: number, extra: Record<string, unknown>) =>
  ({ id, platform: "native", username: "Casey", message: "hi", ts: 1, ...extra }) as unknown as Msg;

function layersOf(el: Element | null) {
  assert.ok(el, "the indicator element is missing");
  return [...el.querySelectorAll<HTMLElement>(":scope > .chat-pi-layer")].map((l) => ({
    bg: l.style.getPropertyValue("background") || l.style.getPropertyValue("background-color"),
    fade: l.style.getPropertyValue("--pi-fade"),
  }));
}

const DESTS = ["twitch", "youtube", "kick", "discord"];

for (let n = 2; n <= 5; n++) {
  test(`a line sent to ${n - 1} other platform(s): ${n} layers in colours c2…c${n}, c1, on the bar and the dot`, async () => {
    const dests = DESTS.slice(0, n - 1);
    const msg = line(100 + n, n === 2 ? { destPlatform: dests[0] } : { destPlatforms: dests });
    const host = await render(msg);
    const cycle = ["native", ...dests];
    const want = cycle.map((_, i) => ({
      bg: platformColorVar(cycle[(i + 1) % n]!),
      fade: `chat-pi-fade-${n}-${i + 1}`,
    }));
    for (const sel of [".chat-pi-bar-el", ".chat-pi-dot-el"]) {
      const el = host.querySelector<HTMLElement>(sel);
      assert.deepEqual(layersOf(el), want, `${sel} layers`);
      assert.ok(el!.classList.contains(`chat-pi-cycle-${n}`), `${sel} lost the class that sets the period`);
      const base = el!.style.getPropertyValue("background") || el!.style.getPropertyValue("background-color");
      assert.equal(base, platformColorVar("native"), `${sel} base is the site's colour`);
    }
  });
}

test("a line that went nowhere else has no layers and no cycle class", async () => {
  const host = await render(line(200, {}));
  for (const sel of [".chat-pi-bar-el", ".chat-pi-dot-el"]) {
    const el = host.querySelector(sel);
    assert.deepEqual(layersOf(el), [], `${sel} has layers`);
    assert.doesNotMatch(el!.className, /chat-pi-cycle-/);
  }
});

const CSS = stripCssComments(readFileSync(join(process.cwd(), "app", "globals.css"), "utf8"));

function stops(name: string): [number, number][] {
  const body = CSS.match(new RegExp(`@keyframes ${name} \\{(.*)\\}\\s*$`, "m"))?.[1];
  assert.ok(body, `missing @keyframes ${name}`);
  assert.doesNotMatch(body, /background|color/, `${name} animates a paint property`);
  const out: [number, number][] = [];
  for (const [, sel, op] of body.matchAll(/([\d.%,\s]+)\{\s*opacity:\s*([\d.]+);\s*\}/g)) {
    for (const s of sel!.split(",")) out.push([parseFloat(s), Number(op)]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

test("layer k of N is 0 until k−1 legs in, rises to 1 over leg k, holds 1 to the end", () => {
  for (let n = 2; n <= 5; n++) {
    assert.match(CSS, new RegExp(`\\.chat-pi-cycle-${n} \\{ --pi-period: ${+(0.6 * n).toFixed(1)}s; \\}`), `period of ${n}`);
    for (let k = 1; k <= n; k++) {
      const s = stops(`chat-pi-fade-${n}-${k}`);
      const at = (p: number) => {
        // Linear between the stops, as the browser plays it.
        for (let i = 0; i < s.length - 1; i++) {
          const [p0, o0] = s[i]!, [p1, o1] = s[i + 1]!;
          if (p >= p0 && p <= p1) return p1 === p0 ? o1 : o0 + ((o1 - o0) * (p - p0)) / (p1 - p0);
        }
        return NaN;
      };
      const leg = 100 / n;
      assert.ok(Math.abs(at(0)) < 1e-9 && Math.abs(at(leg * (k - 1))) < 1e-3, `${n}-${k} not 0 before its leg`);
      assert.ok(Math.abs(at(leg * (k - 0.5)) - 0.5) < 1e-3, `${n}-${k} not halfway mid-leg`);
      assert.ok(Math.abs(at(leg * k) - 1) < 1e-3 && at(100) === 1, `${n}-${k} not 1 after its leg`);
    }
  }
});

test("every off-switch reaches the layers: Animate multi-platform / Low power, reduced motion, the off-screen fence", () => {
  assert.match(CSS, /\.chat-pi-layer \{[^}]*opacity: 0;[^}]*animation: var\(--pi-fade\) var\(--pi-period\) linear infinite;/);
  assert.match(CSS, /\.chat-pi-nocycle \.chat-pi-layer \{ animation: none; \}/);
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.chat-pi-layer \{ animation: none; \}/);
  assert.match(CSS, /\[data-anim-off\] \.chat-pi-layer,[\s\S]{0,80}\{ animation-play-state: paused !important; \}/);
  assert.ok(CSS.trim().endsWith("}"), "vacuity anchor");
});
