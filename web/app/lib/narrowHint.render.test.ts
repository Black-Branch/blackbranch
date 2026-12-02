// Task 65: the stream page's first paint is the phone shape on a phone. The server renders with
// its guess (viewportHint.ts → NarrowHintProvider), the hydration render agrees with it, and a
// right guess means the client never re-renders into another shape — the jump that cost the
// front page 0.8–1.3 layout shift. A wrong guess still corrects itself (one re-render, as every
// phone had before), and the device's real answer is recorded for the next load.
//
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/lib/narrowHint.render.test.ts

import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import "./testTsx.ts";

const React = (await import("react")).default;
const { renderToString } = await import("react-dom/server");
const { NarrowHintProvider, useNarrowViewport } = await import("./useNarrowViewport.ts");

const seen: boolean[] = [];
function Probe() {
  const narrow = useNarrowViewport();
  seen.push(narrow);
  return React.createElement("p", { "data-shape": narrow ? "phone" : "computer" }, narrow ? "phone" : "computer");
}
const page = (hint: boolean | null) =>
  hint === null ? React.createElement(Probe) : React.createElement(NarrowHintProvider, { narrow: hint }, React.createElement(Probe));

// The server pass, with no DOM (what Next's server render sees).
const g = globalThis as unknown as Record<string, unknown>;
const lifted = { window: g.window, document: g.document };
delete g.window;
delete g.document;
const serverHtml = { phone: renderToString(page(true)), computer: renderToString(page(false)), none: renderToString(page(null)) };
Object.assign(g, lifted);

const { dom, act } = await import("./testDom.ts");
const { hydrateRoot } = await import("react-dom/client");

/** A viewport whose narrow query answers `narrow`, with a way to cross the breakpoint. */
function viewport(narrow: boolean) {
  const listeners = new Set<() => void>();
  const mql = {
    get matches() { return narrow; },
    addEventListener: (_: string, cb: () => void) => { listeners.add(cb); },
    removeEventListener: (_: string, cb: () => void) => { listeners.delete(cb); },
  };
  (dom.window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => {
    assert.match(q, /max-width: 767px/, "only the narrow question is asked");
    return mql;
  };
  return { cross: async (to: boolean) => { narrow = to; await act(async () => { for (const cb of listeners) cb(); }); } };
}

/** Every `document.cookie` write, in order (jsdom keeps the jar; this records the assignments). */
function recordCookieWrites() {
  const writes: string[] = [];
  const desc = Object.getOwnPropertyDescriptor(dom.window.Document.prototype, "cookie")!;
  Object.defineProperty(dom.window.document, "cookie", {
    configurable: true,
    get: () => desc.get!.call(dom.window.document),
    set: (v: string) => { writes.push(v); desc.set!.call(dom.window.document, v); },
  });
  return writes;
}
function clearCookie() {
  dom.window.document.cookie = "bb_narrow=; max-age=0; path=/";
}

async function hydrate(html: string, hint: boolean | null) {
  const doc = dom.window.document;
  doc.body.innerHTML = "";
  const shell = doc.createElement("div");
  shell.innerHTML = html;
  doc.body.appendChild(shell);
  const recoverable: unknown[] = [];
  seen.length = 0;
  let root: ReturnType<typeof hydrateRoot> | null = null;
  await act(async () => {
    root = hydrateRoot(shell, page(hint), { onRecoverableError: (e) => { recoverable.push(e); } });
  });
  return { shell, recoverable, root: root! };
}

test("the server renders the phone shape when it guesses a phone, and the computer shape otherwise or with no guess", () => {
  assert.match(serverHtml.phone, /data-shape="phone"/);
  assert.match(serverHtml.computer, /data-shape="computer"/);
  assert.match(serverHtml.none, /data-shape="computer"/, "every other page keeps the desktop-first render");
});

test("the provider marks the cookie secure on https (jsdom's page is https)", () => {
  assert.equal(dom.window.location.protocol, "https:");
});

test("a right guess on a phone: hydrates without a mismatch and never renders the computer shape", async () => {
  clearCookie();
  viewport(true);
  const writes = recordCookieWrites();
  const { shell, recoverable, root } = await hydrate(serverHtml.phone, true);
  assert.deepEqual(recoverable, [], "hydration reported a mismatch");
  assert.deepEqual(seen, [true], "one render, already the phone shape — nothing to move after the first paint");
  assert.equal(shell.querySelector("p")!.getAttribute("data-shape"), "phone");
  assert.deepEqual(writes, ["bb_narrow=1; path=/; max-age=31536000; samesite=lax; secure"], "the device's answer is recorded");
  await act(async () => { root.unmount(); });
});

test("restart: the next load with the record already right writes nothing", async () => {
  viewport(true);
  const writes = recordCookieWrites();
  assert.match(dom.window.document.cookie, /bb_narrow=1/, "the jar kept the first load's record");
  const { root } = await hydrate(serverHtml.phone, true);
  assert.deepEqual(writes, []);
  await act(async () => { root.unmount(); });
});

test("a wrong guess (a phone browser in a wide window) corrects itself once and fixes the record for the next load", async () => {
  viewport(false);
  const writes = recordCookieWrites();
  const { shell, recoverable, root } = await hydrate(serverHtml.phone, true);
  assert.deepEqual(recoverable, [], "the guess is what the server rendered, so hydration still agrees");
  assert.deepEqual(seen, [true, false], "the hydration render, then the real answer");
  assert.equal(shell.querySelector("p")!.getAttribute("data-shape"), "computer");
  assert.deepEqual(writes, ["bb_narrow=0; path=/; max-age=31536000; samesite=lax; secure"]);
  await act(async () => { root.unmount(); });
});

test("retry: crossing the breakpoint and back records each crossing once, and a repeat of the same answer writes nothing", async () => {
  const vp = viewport(false);
  const writes = recordCookieWrites();
  const { root } = await hydrate(serverHtml.computer, false);
  assert.deepEqual(writes, [], "the record already says computer");
  await vp.cross(true);
  await vp.cross(true);
  await vp.cross(false);
  assert.deepEqual(writes, [
    "bb_narrow=1; path=/; max-age=31536000; samesite=lax; secure",
    "bb_narrow=0; path=/; max-age=31536000; samesite=lax; secure",
  ]);
  await act(async () => { root.unmount(); });
});
