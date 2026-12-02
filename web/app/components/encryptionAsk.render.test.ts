// Task 62 — one ask, one name, at the moment it is needed.
// The encryption ask used to be a card floating over every page from the moment the community
// client was ready ("Secure your account · Secure my account") — over the channel list, and on
// Devices & Security on top of the page's own "Set up encryption". Now it lives INSIDE an
// encrypted conversation (a DM, a private room), the thing it is about, and it can cover nothing:
//   · the first time, the full ask (why, and "Later" · "Set up encryption");
//   · once answered, one line with the same button; the answer is kept (restart) and a failed
//     write never asks again in the same visit (retry);
//   · a set-up device (green, remembered or computed) and an unknown verdict show nothing;
//   · one first-run prompt at a time: an install prompt already on screen keeps it to the line.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/components/encryptionAsk.render.test.ts
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dom, React, act, resetStorage } from "../lib/testDom.ts";
import "../lib/testTsx.ts";
import { stripComments } from "../lib/testSource.ts";

const { EncryptionBanner } = await import("./EncryptionBanner.tsx");
const { ENCRYPTION_ASKED_KEY } = await import("./EncryptionSetupAsk.tsx");
const { SETUP_ENCRYPTION } = await import("../lib/encryptionWords.ts");
const { useNudgeSlot, _resetNudgeSlotForTests } = await import("../lib/nudgeSlot.ts");
const { createRoot } = await import("react-dom/client");
const doc = dom.window.document;
const WEB_APP = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

type Props = { encrypted: boolean; verdict: "green" | "red" | "yellow" | null };
function mount(props: Props, extra?: () => React.ReactNode) {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  const el = () => React.createElement(React.Fragment, null,
    extra?.(), React.createElement(EncryptionBanner, { ...props, onEnable: async () => {} }));
  return {
    host,
    render: () => act(async () => { root.render(el()); for (let i = 0; i < 3; i++) await Promise.resolve(); }),
    button: (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined,
    full: () => !!host.querySelector("[data-encryption-ask=full]"),
    line: () => !!host.querySelector("[data-encryption-ask=line]"),
    unmount: async () => { await act(async () => root.unmount()); host.remove(); },
  };
}

beforeEach(() => { resetStorage(); _resetNudgeSlotForTests(); });

test("the one name is 'Set up encryption'", () => {
  assert.equal(SETUP_ENCRYPTION, "Set up encryption");
});

test("first time in an encrypted conversation on a device that is not set up: the full ask, once", async () => {
  const m = mount({ encrypted: true, verdict: "red" });
  await m.render();
  try {
    assert.ok(m.full(), m.host.textContent ?? "");
    assert.ok(m.button(SETUP_ENCRYPTION), "the button wears the one name");
    assert.ok(m.button("Later"));
    assert.ok(!/Secure (your|my) account|Session unverified/.test(m.host.textContent ?? ""), "no second name");
  } finally { await m.unmount(); }
});

test("a set-up device, a device another one vouches for, and an unknown verdict are never asked", async () => {
  for (const verdict of ["green", "yellow", null] as const) {
    const m = mount({ encrypted: true, verdict });
    await m.render();
    assert.ok(!m.full() && !m.line(), `${verdict}: ${m.host.textContent}`);
    await m.unmount();
  }
});

test("Later: the ask becomes one line with the same button; nothing covers anything (it is in the flow, not fixed)", async () => {
  const m = mount({ encrypted: true, verdict: "red" });
  await m.render();
  try {
    await act(async () => { m.button("Later")!.click(); });
    await m.render();
    assert.ok(!m.full() && m.line());
    assert.ok(m.button(SETUP_ENCRYPTION));
    assert.equal(dom.window.localStorage.getItem(ENCRYPTION_ASKED_KEY), "1");
    for (const el of m.host.querySelectorAll("*")) assert.doesNotMatch((el as HTMLElement).className ?? "", /\bfixed\b/);
  } finally { await m.unmount(); }
});

test("restart: an answered ask stays answered after a reload (the next DM shows the line)", async () => {
  const a = mount({ encrypted: true, verdict: "red" });
  await a.render();
  await act(async () => { a.button("Later")!.click(); });
  await a.unmount();
  _resetNudgeSlotForTests(); // a new page load
  const b = mount({ encrypted: true, verdict: "red" });
  await b.render();
  try {
    assert.ok(!b.full() && b.line(), "asked again after a reload");
  } finally { await b.unmount(); }
});

test("retry: when the answer cannot be stored, this visit still never asks again; a reload asks once more", async () => {
  const proto = Object.getPrototypeOf(dom.window.localStorage) as Storage;
  const set = proto.setItem;
  proto.setItem = () => { throw new Error("QuotaExceededError"); };
  try {
    const a = mount({ encrypted: true, verdict: "red" });
    await a.render();
    await act(async () => { a.button("Later")!.click(); });
    await a.render();
    assert.ok(!a.full() && a.line(), "the press did nothing");
    await a.unmount();
    // Another conversation in the same visit: the slot was the ask's, it is not taken again.
    const b = mount({ encrypted: true, verdict: "red" });
    await b.render();
    assert.ok(!b.full(), "asked twice in one visit");
    await b.unmount();
  } finally { proto.setItem = set; }
});

test("Set up encryption opens Devices & Security (the account card's own event) and counts as the answer", async () => {
  const m = mount({ encrypted: true, verdict: "red" });
  await m.render();
  let opened = 0;
  const on = (e: Event) => { opened++; e.preventDefault(); };
  dom.window.addEventListener("bb:open-account-settings", on);
  try {
    await act(async () => { m.button(SETUP_ENCRYPTION)!.click(); });
    await m.render();
    assert.equal(opened, 1);
    assert.ok(m.line() && !m.full());
  } finally { dom.window.removeEventListener("bb:open-account-settings", on); await m.unmount(); }
});

test("one first-run prompt at a time: with the install prompt already up, the conversation shows the line only", async () => {
  function Install() { return useNudgeSlot("pwa-install", true) ? React.createElement("p", null, "Install") : null; }
  // the install prompt takes the slot first (an earlier load tick), then the person opens a DM
  const pre = doc.createElement("div"); doc.body.appendChild(pre);
  const r = createRoot(pre);
  await act(async () => { r.render(React.createElement(Install)); for (let i = 0; i < 3; i++) await Promise.resolve(); });
  const m = mount({ encrypted: true, verdict: "red" });
  await m.render();
  try {
    assert.ok(pre.textContent?.includes("Install"), "vacuity: the install prompt holds the slot");
    assert.ok(!m.full() && m.line(), m.host.textContent ?? "");
  } finally { await act(async () => r.unmount()); pre.remove(); await m.unmount(); }
});

test("an unencrypted DM keeps its Enable line and asks nothing else", async () => {
  const m = mount({ encrypted: false, verdict: "red" });
  await m.render();
  try {
    assert.ok(m.host.textContent?.includes("Not encrypted"));
    assert.ok(!m.full() && !m.line());
  } finally { await m.unmount(); }
});

// ── wiring (source scans, comments stripped) ─────────────────────────────────

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== "node_modules") walk(p, out); }
    else if (/\.tsx?$/.test(name) && !/\.test\.ts$/.test(name)) out.push(p);
  }
  return out;
}

test("the floating card is gone, and no other name for the action is left in the app", () => {
  assert.equal(existsSync(path.join(WEB_APP, "components", "SecureAccountPrompt.tsx")), false);
  assert.equal(existsSync(path.join(WEB_APP, "components", "SecureAccountPromptInner.tsx")), false);
  const layout = stripComments(readFileSync(path.join(WEB_APP, "(main)", "layout.tsx"), "utf8"));
  assert.match(layout, /<\/MatrixClientProvider>\s*\);\s*\}\s*$/, "END of (main)/layout.tsx not read");
  assert.doesNotMatch(layout, /SecureAccountPrompt/);
  const files = walk(WEB_APP);
  assert.ok(files.length > 500, `vacuity: the scan read ${files.length} files`);
  for (const f of files) {
    const src = stripComments(readFileSync(f, "utf8"));
    assert.doesNotMatch(src, /Secure (your|my) account|Encryption needs setup|encryption needs setup|Session unverified/, path.relative(WEB_APP, f));
  }
});

test("the ask sits in every encrypted conversation of the Community timeline — DMs and private rooms", () => {
  const src = stripComments(readFileSync(path.join(WEB_APP, "features", "community", "Timeline.tsx"), "utf8"));
  assert.match(src, /\{\(isDM \|\| encrypted\) && client && \(\s*<EncryptionBanner /);
  assert.match(src.trimEnd(), /\n\}$/, "END anchor");
  // …and at the start of a first DM (no room yet: the member card's Message), whose first line
  // makes an encrypted room.
  const draft = stripComments(readFileSync(path.join(WEB_APP, "features", "community", "DmDraftPane.tsx"), "utf8"));
  assert.match(draft, /\{verdict === "red" && <EncryptionSetupAsk \/>\}/);
  assert.match(draft, /const \{ verdict \} = useEncryptionStatus\(\);/);
});
