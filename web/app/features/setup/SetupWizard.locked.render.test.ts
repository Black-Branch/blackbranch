// A setup page field the server's environment sets is shown LOCKED (the lock mark and its value),
// never as a field that can only fail, and the page never sends it (task 101, second review item 4;
// the server writes only what changed, setupWrites.ts). A real mount of the wizard on a module page.
//
// Run: systemd-run --user --scope -p MemoryMax=4G --quiet node --test app/features/setup/SetupWizard.locked.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

const posts: { url: string; body: unknown }[] = [];
/** What /api/setup/step answers next: 200 {} unless a test sets a refusal. */
let answer: { status: number; body: unknown } = { status: 200, body: {} };
(globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: RequestInit) => {
  posts.push({ url: String(url), body: init?.body ? JSON.parse(init.body as string) : null });
  return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
};

const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
const router = { push() {}, replace() {}, back() {}, forward() {}, refresh() {}, prefetch() {} };
const { SetupWizard } = await import("./SetupWizard.tsx");
const { moduleSetupPage } = await import("../../lib/setup/setupPages.ts");
const { createRoot } = await import("react-dom/client");

const ADDRESSES = { origin: "https://site.test", apiOrigin: "https://api.site.test", matrixOrigin: "https://matrix.site.test", serverName: "site.test" };
const ORDER = ["recovery", "site", "points", "modules", "module:youtube", "community", "finish"];
const CHANNEL = "platform.youtube.channelId";
const KEY = "youtube.apiKey";
// A made-up value of the shape the wizard accepts, put together here: written out whole it reads as a
// real key to a secret scanner (GitHub raised an alert on the public repository, 2026-12-02).
const TYPED_KEY = `AIza${"0".repeat(35)}`;

test("a field the server sets: the lock mark and its value, no box; the page saves without sending it", async () => {
  const page = moduleSetupPage("youtube", ADDRESSES);
  assert.ok(page && page.steps.some((s) => s.fields.some((f) => f.key === CHANNEL)), "vacuity anchor: the YouTube page asks for the channel");
  const view = { phase: "wizard" as const, me: "@casey:site.test", step: "module:youtube", order: ORDER,
    data: { page, values: { [CHANNEL]: "UC-from-the-env" }, isSet: { [CHANNEL]: true }, locked: { [CHANNEL]: true }, skipped: [] } };
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(AppRouterContext.Provider, { value: router as never },
    React.createElement(SetupWizard, { view, siteName: "Gadget", serverName: "site.test", domain: "site.test", token: null }))));
  try {
    const field = host.querySelector(`[data-setup-field="${CHANNEL}"]`);
    assert.ok(field, "the channel is on the page");
    assert.ok(field!.querySelector("[data-locked-mark]"), "with the lock mark");
    assert.match(field!.querySelector("[data-setup-locked]")?.textContent ?? "", /UC-from-the-env/, "and its value");
    assert.ok(field!.querySelector("input, select") === null, "no box that could only fail");
    const keyField = host.querySelector(`[data-setup-field="${KEY}"]`);
    assert.ok(keyField?.querySelector("input"), "the key it does not set stays a box");
    // Type the key (the one change) and continue.
    const input = keyField!.querySelector("input") as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, TYPED_KEY);
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
    posts.length = 0;
    await act(async () => { host.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
    const step = posts.find((p) => p.url === "/api/setup/step");
    assert.ok(step, `the page saved (posted: ${posts.map((p) => p.url).join(", ")}; page says: ${(host.textContent ?? "").slice(-300)})`);
    const values = ((step!.body as { data: { values: Record<string, string> } }).data.values);
    assert.deepEqual(values, { [KEY]: TYPED_KEY }, "only the value the person typed; never the locked one");
  } finally { act(() => root.unmount()); host.remove(); }
});

// Third review, item 2: inside stream-api's first minute the save is refused with "try again in a
// moment" (a fresh install is exactly there). The page says that sentence, keeps what was typed, and
// Continue works again; an unexpected answer is a plain sentence, never raw.
test("a refused save: the sentence on the page, the typed value kept, Continue again; an odd answer is plain words", async () => {
  const page = moduleSetupPage("youtube", ADDRESSES);
  const view = { phase: "wizard" as const, me: "@casey:site.test", step: "module:youtube", order: ORDER,
    data: { page, values: { [CHANNEL]: "" }, isSet: {}, locked: {}, skipped: [] } };
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(AppRouterContext.Provider, { value: router as never },
    React.createElement(SetupWizard, { view, siteName: "Gadget", serverName: "site.test", domain: "site.test", token: null }))));
  const type = async (key: string, v: string) => {
    const input = host.querySelector(`[data-setup-field="${key}"] input`) as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!.call(input, v);
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
  };
  const submit = () => act(async () => { host.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); });
  try {
    await type(CHANNEL, "UCabcdefghijklmnopqrstuv");
    await type(KEY, TYPED_KEY);
    const unasked = "Could not check this setting on every service. Try again in a moment.";
    answer = { status: 502, body: { error: unasked } };
    posts.length = 0;
    await submit();
    assert.equal(posts.filter((p) => p.url === "/api/setup/step").length, 1);
    const text = host.textContent ?? "";
    assert.ok(text.includes(unasked), "the sentence itself");
    assert.doesNotMatch(text, /\{"error"/, "never raw");
    assert.equal((host.querySelector(`[data-setup-field="${KEY}"] input`) as HTMLInputElement).value, TYPED_KEY, "what was typed is kept");
    // Continue again (the window has passed): it posts again.
    answer = { status: 200, body: {} };
    await submit();
    assert.equal(posts.filter((p) => p.url === "/api/setup/step").length, 2, "Continue works again");
    // An answer with no words: a plain sentence.
    answer = { status: 500, body: { weird: { nested: true } } };
    await submit();
    assert.ok((host.textContent ?? "").includes("That didn't work. Try again."), "a plain fallback");
    assert.doesNotMatch(host.textContent ?? "", /weird|nested|\{/, "nothing raw");
  } finally { answer = { status: 200, body: {} }; act(() => root.unmount()); host.remove(); }
});
