// Task 65: the two buttons of the sign-in page, run. "Create account" asks the initiate route for the
// register screen, "Sign in" for the sign-in screen, both with this browser's device id; a refusal
// leaves both buttons usable (retry), and a fresh page (restart) starts from the same two.
// Run: systemd-run --user --scope -p MemoryMax=8G node --test "app/(main)/auth/signin/signInButtons.render.test.ts"
import "../../../lib/testInstallValues.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import "../../../lib/testTsx.ts";

const { dom, act } = await import("../../../lib/testDom.ts");
// next-auth/react reads `self` (a browser global jsdom does not install on globalThis).
(globalThis as unknown as { self: unknown }).self = globalThis;
const React = (await import("react")).default;
const { createRoot } = await import("react-dom/client");
const { default: SignInForm } = await import("./SignInForm.tsx");

type Call = { url: string; body: Record<string, unknown> };
function stubFetch(answer: () => { status: number; json: unknown }) {
  const calls: Call[] = [];
  (globalThis as unknown as { fetch: unknown }).fetch = async (url: string, init?: { body?: string }) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body) : {} });
    const a = answer();
    return { ok: a.status < 400, status: a.status, json: async () => a.json };
  };
  return calls;
}

async function mount(signup: "open" | "closed" | "unknown") {
  const doc = dom.window.document;
  doc.body.innerHTML = "";
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(React.createElement(SignInForm, { options: { federated: "off", signup } })); });
  const button = (name: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === name) ?? null;
  return { host, root, button };
}
const click = async (b: Element | null) => {
  assert.ok(b, "the button is there");
  await act(async () => { b!.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};

test("Create account asks for the register screen; Sign in for the sign-in screen; each with a device id", async () => {
  // A refused start, so the page stays (no navigation) and both presses can be read.
  const calls = stubFetch(() => ({ status: 500, json: {} }));
  const m = await mount("open");
  await click(m.button("Create account"));
  await click(m.button("Sign in"));
  assert.deepEqual(calls.map((c) => c.url), ["/api/auth/mas-initiate", "/api/auth/mas-initiate"]);
  assert.equal(calls[0]!.body.create, true);
  assert.equal("create" in calls[1]!.body, false, "a sign-in after a create attempt asks for nothing extra (retry)");
  assert.match(String(calls[0]!.body.deviceId), /^web[0-9a-f]{18}$/);
  // The device id is deviceIdForSignIn's to choose (a fresh one while no crypto store holds the last).
  assert.match(String(calls[1]!.body.deviceId), /^web[0-9a-f]{18}$/);
  assert.match(m.host.textContent ?? "", /Failed to start sign in\. Try again\./, "a refusal says so");
  assert.ok(m.button("Create account") && !m.button("Create account")!.hasAttribute("disabled"), "and both buttons work again");
  assert.ok(!m.button("Sign in")!.hasAttribute("disabled"));
  await act(async () => { m.root.unmount(); });
});

test("retry: a second Create account after a refusal sends the same request again", async () => {
  let n = 0;
  const calls = stubFetch(() => (n++ === 0 ? { status: 503, json: {} } : { status: 500, json: {} }));
  const m = await mount("open");
  await click(m.button("Create account"));
  assert.match(m.host.textContent ?? "", /the account server is not answering/);
  await click(m.button("Create account"));
  assert.equal(calls.length, 2);
  const { deviceId: _a, ...first } = calls[0]!.body;
  const { deviceId: _b, ...second } = calls[1]!.body;
  void _a; void _b;
  assert.deepEqual(second, first);
  assert.deepEqual(first, { create: true });
  await act(async () => { m.root.unmount(); });
});

test("restart: a fresh page with sign-up closed offers Sign in alone, which still works", async () => {
  const calls = stubFetch(() => ({ status: 500, json: {} }));
  const m = await mount("closed");
  assert.equal(m.button("Create account"), null);
  await click(m.button("Sign in"));
  assert.equal(calls.length, 1);
  assert.equal("create" in calls[0]!.body, false);
  await act(async () => { m.root.unmount(); });
});
