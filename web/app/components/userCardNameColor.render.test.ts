// The user card shows a platform name in its own color exactly as far as the admin's choice for that
// platform allows (Admin Panel › Site › Chat › Name colors; chatNameColor.ts is the one place). The
// REAL card is mounted with made-up chatters; the page's choices sit on <html> as the layout writes them.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=6G node --test app/components/userCardNameColor.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { dom, React, act } from "../lib/testDom.ts";
import "../lib/testTsx.ts";
import { NAME_COLOR_ATTRIBUTE } from "../lib/nameColorPolicy.ts";

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const REAL_CTX = pathToFileURL(path.join(WEB, "app", "lib", "MatrixClientContext.tsx")).href;
const SHIM = "data:text/javascript," + encodeURIComponent(
  `export * from ${JSON.stringify(REAL_CTX)};\nexport function useMatrixIdentity() { return { matrixId: "@me:site.test", identityKnown: true }; }\n`,
);
type Hooks = { resolve(s: string, c: unknown, next: (s: string, c: unknown) => unknown): unknown };
(nodeModule as unknown as { registerHooks: (h: Hooks) => void }).registerHooks({
  resolve(specifier, context, next) {
    if (!specifier.startsWith("file:") && /(^|\/)MatrixClientContext(\.tsx)?$/.test(specifier)) return { url: SHIM, shortCircuit: true };
    return next(specifier, context);
  },
});
(globalThis as unknown as { getComputedStyle: unknown }).getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} unobserve() {} };
(globalThis as unknown as { fetch: () => Promise<never> }).fetch = () => new Promise<never>(() => {});

const { default: UserCard } = await import("./UserCard.tsx");
const { createRoot } = await import("react-dom/client");

const OWN = "rgb(255, 92, 92)"; // #ff5c5c, readable on the dark card as it is
const line = (username: string, isMember: boolean) => ({
  id: 7, platform: "twitch", username, message: "hi", isMod: false, isVip: false, isMember,
  usernameColor: "#ff5c5c", ts: Date.UTC(2026, 11, 1, 12, 0, 0), matrixId: null, publicId: "pub-1",
});

/** The color the card paints the name in: the nearest style color above the name's text. */
async function nameColor(msg: ReturnType<typeof line>): Promise<string> {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(React.createElement(UserCard as never, { msg, isMod: false, onClose: () => {}, onStartDM: () => {}, inPanel: true }));
  });
  try {
    const text = [...host.querySelectorAll("span")].find((s) => s.textContent === msg.username && s.children.length === 0);
    assert.ok(text, "the card shows the name");
    for (let el: HTMLElement | null = text as HTMLElement; el && el !== host; el = el.parentElement) {
      if (el.style.color) return el.style.color;
    }
    return "";
  } finally {
    await act(async () => { root.unmount(); host.remove(); });
  }
}

const setChoices = (json: string | null) => {
  const html = dom.window.document.documentElement;
  if (json === null) html.removeAttribute(NAME_COLOR_ATTRIBUTE); else html.setAttribute(NAME_COLOR_ATTRIBUTE, json);
};

test("unset: a Twitch name wears its own color on the card", async () => {
  setChoices(null);
  assert.equal(await nameColor(line("tw_viewer", false)), OWN);
});

test("Subs and members: a sub keeps the own color, a non-sub does not", async () => {
  setChoices(JSON.stringify({ twitch: "subs" }));
  try {
    assert.equal(await nameColor(line("tw_subscriber", true)), OWN);
    const other = await nameColor(line("tw_viewer", false));
    assert.ok(other && other !== OWN, `a non-sub's card name is not the own color (got ${other})`);
  } finally { setChoices(null); }
});

test("Nobody: no Twitch name wears its own color on the card", async () => {
  setChoices(JSON.stringify({ twitch: "nobody" }));
  try {
    assert.notEqual(await nameColor(line("tw_subscriber", true)), OWN);
  } finally { setChoices(null); }
});
