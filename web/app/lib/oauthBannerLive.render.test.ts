// Linked accounts › the OAuth return's banner: the redirect lands the person back here, and the
// banner is the one thing they came back to learn. A screen reader hears it: a link that worked is
// a status (read when the reader is free), a link that failed is an alert (read at once). Dismiss
// takes it away.
// Run: node --test app/lib/oauthBannerLive.render.test.ts
import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "./testDom.ts";
import "./testTsx.ts";

const { createRoot } = await import("react-dom/client");
const { default: AccountLinkPanel } = await import("../components/AccountLinkPanel.tsx");
const { SearchParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
const doc = () => dom.window.document;

function mount(query: string) {
  const host = doc().createElement("div");
  doc().body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams(query) as never },
    React.createElement(AccountLinkPanel, { linked: [], configuredPlatforms: ["twitch"] }))));
  return { host, unmount: () => { act(() => root.unmount()); host.remove(); } };
}

const bannerOf = (host: Element) => host.querySelector("button[aria-label=Dismiss]")?.closest("[role]") ?? null;

test("a link that worked is announced politely: the banner is a status", () => {
  const m = mount("linked=twitch");
  try {
    const banner = bannerOf(m.host);
    assert.ok(banner, "no banner after a link");
    assert.equal(banner.getAttribute("role"), "status");
    assert.match(banner.textContent ?? "", /Twitch/);
  } finally { m.unmount(); }
});

test("a link that failed interrupts: the banner is an alert, and Dismiss takes it away", () => {
  const m = mount("error=denied&platform=twitch");
  try {
    const banner = bannerOf(m.host);
    assert.ok(banner, "no banner after a failed link");
    assert.equal(banner.getAttribute("role"), "alert");
    act(() => { (m.host.querySelector("button[aria-label=Dismiss]") as HTMLButtonElement).click(); });
    assert.equal(bannerOf(m.host), null, "Dismiss left the banner");
  } finally { m.unmount(); }
});
