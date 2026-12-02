// Task 84, part 2, item B (k: "inconsistent shadow being used for names in the member list").
//
// What it was: every member name already carried the same shadow (.text-shadow-chat), but the
// colours were raw. A very dark chosen colour (a deep red) sat in that dark shadow on the dark panel
// and read as a heavy dark glow, while a light name read clean — in k's shot the darkest name is the
// one that "has" a shadow. The live chat has lifted dark names to a readable contrast since
// 2026-07-06 (readableColor, 4.5:1, hue kept); the member list now does the same. The colour stays
// the person's; the shadow stays the same for everyone; nothing is removed.
//
// Rendered: the real MemberList over a fake room whose members carry their own username colour.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/lib/memberNameColor.render.test.ts
import "./testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act, serveJson, resetStorage } from "./testDom.ts";
import { installResizeObserverStub } from "./testTsx.ts";
import { USERNAME_COLOR } from "./matrixNamespace.ts";

installResizeObserverStub();
const { MemberList } = await import("@/app/features/community/MemberList");
const { createRoot } = await import("react-dom/client");

const field = USERNAME_COLOR.read[0]!;
const DARK_RED = "#5c0a0a", BRIGHT = "#7fe3f0", PINK = "#e0559c";
function member(userId: string, name: string, colour: string) {
  return { userId, rawDisplayName: name, name, powerLevel: 0, getMxcAvatarUrl: () => null, events: { member: { getContent: () => ({ [field]: colour }) } } };
}
const room = {
  roomId: "!r:example.tv",
  getJoinedMembers: () => [member("@dark:example.tv", "dark", DARK_RED), member("@light:example.tv", "light", BRIGHT), member("@pink:example.tv", "pink", PINK)],
  loadMembersIfNeeded: () => Promise.resolve(),
  on: () => {}, off: () => {},
  client: { getUser: () => null },
};

/** WCAG contrast of a CSS rgb()/hex colour on the panel reference #0c0c10. */
function contrast(css: string): number {
  const m = /rgb\((\d+), (\d+), (\d+)\)/.exec(css) ?? /^#(..)(..)(..)$/.exec(css);
  assert.ok(m, `a colour: ${css}`);
  const ch = css.startsWith("#") ? [m[1], m[2], m[3]].map((h) => parseInt(h!, 16)) : [m[1], m[2], m[3]].map(Number);
  const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const luma = ([r, g, b]: number[]) => 0.2126 * lin(r!) + 0.7152 * lin(g!) + 0.0722 * lin(b!);
  const l = luma(ch), bg = luma([0x0c, 0x0c, 0x10]);
  return (Math.max(l, bg) + 0.05) / (Math.min(l, bg) + 0.05);
}

test("every name gets the same treatment: the same shadow and font, and a colour lifted until it reads", async () => {
  resetStorage();
  serveJson({ counts: { onSite: 0, inCommunity: 0 }, users: {} });
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(MemberList, { room: room as never, myUserId: "@me:example.tv" })));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  try {
    const nameOf = (id: string) => host.querySelector(`[data-member="${id}"] span.block.truncate`) as HTMLElement;
    const names = ["@dark:example.tv", "@light:example.tv", "@pink:example.tv"].map(nameOf);
    assert.ok(names.every(Boolean), "three names rendered");
    // One base treatment.
    const base = (el: HTMLElement) => ({ cls: el.className, font: el.style.fontFamily, weight: el.style.fontWeight, filter: el.style.filter });
    for (const el of names) assert.deepEqual(base(el), base(names[0]!), "a name with a treatment of its own");
    assert.match(names[0]!.className, /\btext-shadow-chat\b/, "the shadow every name shares is still there (nothing removed)");
    // The dark red is lifted until it reads, keeping its hue; the others were readable and are untouched.
    const dark = names[0]!.style.color;
    assert.ok(contrast(dark) >= 4.5, `the deep red still drowns in the shadow (contrast ${contrast(dark).toFixed(2)}): ${dark}`);
    assert.ok(contrast(DARK_RED) < 4.5, "vacuity: the chosen colour itself is below the bar");
    const [r, g, b] = /rgb\((\d+), (\d+), (\d+)\)/.exec(dark)!.slice(1).map(Number) as [number, number, number];
    assert.ok(r > g && r > b, `still red: ${dark}`);
    assert.equal(contrast(names[1]!.style.color).toFixed(3), contrast(BRIGHT).toFixed(3), "a readable colour is not changed");
    assert.equal(contrast(names[2]!.style.color).toFixed(3), contrast(PINK).toFixed(3));
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
