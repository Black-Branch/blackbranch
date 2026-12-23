// Linked accounts › a disconnected stream.place link (its saved session ended, streamplaceSend.ts):
// Reconnect starts the link again from the handle the link stored. Before, the button only opened
// the handle box, and that box was drawn for unlinked rows only, so Reconnect did nothing visible.
// A link that stored no handle (its name is the DID) asks for one in the same row.
// Run: node --test app/lib/streamplaceReconnect.test.ts
import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "./testDom.ts";
import "./testTsx.ts";

const { createRoot } = await import("react-dom/client");
const { default: AccountLinkPanel } = await import("../components/AccountLinkPanel.tsx");
// The panel reads the OAuth return's query; outside the app router it gets an empty one.
const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
const doc = () => dom.window.document;

function mount(displayName: string) {
  const host = doc().createElement("div");
  doc().body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams() as never },
    React.createElement(AccountLinkPanel, {
      linked: [{ platform: "streamplace", displayName, linkedAt: "2026-11-09T12:00:00Z", missingScopes: [], expired: true, identityOnly: false }],
      configuredPlatforms: ["streamplace"],
    }))));
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

const button = (host: Element, words: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === words);

function stubInitiate() {
  const bodies: unknown[] = [];
  const saved = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    assert.equal(url, "/api/auth/link/streamplace/initiate");
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ authorizationUrl: `${dom.window.location.href.split("#")[0]}#authorize` }), { status: 200 });
  }) as typeof fetch;
  return { bodies, restore: () => { globalThis.fetch = saved; } };
}

test("Reconnect on a disconnected stream.place link starts the link from its stored handle", async () => {
  const s = stubInitiate();
  const m = mount("viewer.example.test");
  try {
    assert.ok(m.host.textContent?.includes("Disconnected"));
    const reconnect = button(m.host, "Reconnect Streamplace");
    assert.ok(reconnect, "no Reconnect button");
    await act(async () => { reconnect.click(); });
    assert.deepEqual(s.bodies, [{ handle: "viewer.example.test" }]);
  } finally { m.unmount(); s.restore(); }
});

test("with no stored handle, Reconnect asks for one in the row, and Continue starts the link", async () => {
  const s = stubInitiate();
  const m = mount("did:plc:testviewerabcdefghijklmn");
  try {
    await act(async () => { button(m.host, "Reconnect Streamplace")!.click(); });
    assert.equal(s.bodies.length, 0, "a DID was sent as a handle");
    const input = m.host.querySelector("input");
    assert.ok(input, "the handle box is not shown on a linked row");
    const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")!.set!;
    act(() => { setValue.call(input, "viewer.example.test"); input.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
    await act(async () => { button(m.host, "Continue")!.click(); });
    assert.deepEqual(s.bodies, [{ handle: "viewer.example.test" }]);
  } finally { m.unmount(); s.restore(); }
});
