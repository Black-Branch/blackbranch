// The four boxes (chrome Card, Tile, Inset, Notice), mounted for real in jsdom: what element each
// one is, what it is named, what a press and a submit reach, which hooks pass through, and that
// nothing about appearance can be handed in. How they LOOK (corners, fill, padding, the press dip)
// is measured in a real browser, beside the old class strings (the brief's look run); jsdom
// applies no stylesheet.
// Run: systemd-run --user --scope -p MemoryMax=8G env -u DATABASE_URL node --test app/components/chrome/cards.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../../lib/testDom.ts";
import "../../lib/testTsx.ts";

// next/link's prefetch observer schedules through `self`.
(globalThis as unknown as { self: unknown }).self = globalThis;

const { Card, Tile, Inset, Notice } = await import("./index.ts");
type CardProps = import("./index.ts").CardProps;
type TileProps = import("./index.ts").TileProps;
const { createRoot } = await import("react-dom/client");
const h = React.createElement;

async function mount(el: React.ReactElement) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(el); });
  return { host, done: () => act(async () => { root.unmount(); host.remove(); }) };
}
const only = (host: Element) => host.firstElementChild as HTMLElement;

test("Card: a section named by its title, the action on the title line, the Card colour's hook on it", async () => {
  const m = await mount(h(Card, { title: "Webhooks", action: h("span", { id: "act" }, "Off"), "data-webhooks-panel": "off" } as CardProps, h("p", { id: "body" }, "words")));
  try {
    const box = only(m.host);
    assert.equal(box.tagName, "SECTION");
    assert.ok(box.classList.contains("chrome-card") && box.classList.contains("bb-card"), "every card carries what the Card colour setting acts on");
    assert.equal(box.getAttribute("data-webhooks-panel"), "off", "a data hook passes through");
    const title = box.querySelector("h2")!;
    assert.equal(title.textContent, "Webhooks");
    assert.equal(box.getAttribute("aria-labelledby"), title.id, "named by its title");
    const head = box.querySelector(".chrome-card-head")!;
    assert.ok(head.contains(title) && head.contains(m.host.querySelector("#act")), "the action sits on the title line");
    assert.equal(head.querySelector(".chrome-card-name")!.contains(m.host.querySelector("#act")), false, "beside the title and its state, not with them");
    assert.ok(head.nextElementSibling === m.host.querySelector("#body"), "the content follows the title line");
    assert.equal(box.hasAttribute("data-size"), false);
  } finally { await m.done(); }
});

test("Card: the state sits beside the title, in one item with it, ahead of the action; still named by the title alone", async () => {
  const m = await mount(h(Card, { title: "Memory", state: h("span", { id: "st" }, "Paused"), action: h("button", { id: "act" }, "Resume") } as CardProps, h("p", null, "x")));
  try {
    const box = only(m.host);
    const head = box.querySelector(".chrome-card-head")!;
    const name = head.firstElementChild!;
    assert.ok(name.classList.contains("chrome-card-name"));
    assert.equal(name.tagName, "DIV", "a heading sits in a div, never in a span");
    assert.ok(name.firstElementChild === box.querySelector("h2") && name.lastElementChild!.contains(m.host.querySelector("#st")), "title, then its state");
    assert.ok(head.lastElementChild!.contains(m.host.querySelector("#act")), "the action last");
    assert.equal(box.getAttribute("aria-labelledby"), box.querySelector("h2")!.id);
    assert.equal(box.querySelector("h2")!.textContent, "Memory", "the state is not part of the name");
  } finally { await m.done(); }
  // A state alone still makes a title line; in a summary every piece is a span.
  const d = await mount(h(Card, { as: "details", title: "Install values", state: "Off" } as CardProps, "x"));
  try {
    const summary = only(d.host).querySelector("summary")!;
    assert.ok(summary.classList.contains("chrome-card-head"));
    assert.deepEqual([...summary.querySelectorAll("*")].map((e) => e.tagName), ["SPAN", "SPAN", "SPAN"]);
    assert.equal(summary.textContent, "Install valuesOff");
  } finally { await d.done(); }
});

test("Card: a label of the caller's own names it instead; compact and attention are data attributes; no title, no title line", async () => {
  const m = await mount(h(Card, { "aria-label": "Forum mirror", size: "compact", tone: "attention" } as CardProps, "x"));
  try {
    const box = only(m.host);
    assert.equal(box.getAttribute("aria-label"), "Forum mirror");
    assert.equal(box.hasAttribute("aria-labelledby"), false);
    assert.equal(box.getAttribute("data-size"), "compact");
    assert.equal(box.getAttribute("data-tone"), "attention");
    assert.equal(box.querySelector(".chrome-card-head"), null);
  } finally { await m.done(); }
});

test("Card: fill and flush are data attributes; a flush card's header and body are the caller's own children, in order", async () => {
  const m = await mount(h(Card, { fill: true, size: "flush", "aria-label": "Search what was said" } as CardProps,
    h("div", { id: "head" }, "Search"), h("ol", { id: "list" })));
  try {
    const box = only(m.host);
    assert.equal(box.getAttribute("data-fill"), "");
    assert.equal(box.getAttribute("data-size"), "flush");
    assert.equal(box.getAttribute("aria-label"), "Search what was said");
    assert.equal(box.querySelector(".chrome-card-head"), null, "no title line of the card's own");
    assert.ok(box.firstElementChild === m.host.querySelector("#head") && box.lastElementChild === m.host.querySelector("#list"));
  } finally { await m.done(); }
  const plain = await mount(h(Card, { title: "x" } as CardProps));
  try { assert.equal(only(plain.host).hasAttribute("data-fill"), false); } finally { await plain.done(); }
});

test("Card: clickable through onClick is a real button with the one press; its title is no heading", async () => {
  let pressed = 0;
  const m = await mount(h(Card, { title: "Last stream", action: "Open →", size: "compact", onClick: () => { pressed++; } } as CardProps, "summary"));
  try {
    const box = only(m.host) as HTMLButtonElement;
    assert.equal(box.tagName, "BUTTON");
    assert.equal(box.type, "button", "never submits a form it sits in");
    assert.ok(box.classList.contains("press"), "the site's one press rule");
    assert.equal(box.getAttribute("data-click"), "");
    assert.equal(box.querySelector("h2"), null, "a button holds no heading");
    assert.equal(box.querySelector(".chrome-card-title")!.textContent, "Last stream");
    await act(async () => { box.click(); });
    assert.equal(pressed, 1);
  } finally { await m.done(); }
});

test("Card: clickable through href is a link", async () => {
  const m = await mount(h(Card, { title: "Replay", href: "/vods/abc" } as CardProps));
  try {
    const box = only(m.host) as HTMLAnchorElement;
    assert.equal(box.tagName, "A");
    assert.equal(box.getAttribute("href"), "/vods/abc");
    assert.ok(box.classList.contains("press") && box.classList.contains("bb-card"));
  } finally { await m.done(); }
});

test("Card: as a form it submits to the caller; as details its title line is the summary", async () => {
  let submitted = 0;
  const f = await mount(h(Card, { as: "form", title: "GIFs", onSubmit: (e: Event) => { e.preventDefault(); submitted++; } } as unknown as CardProps, h("button", { type: "submit", id: "save" }, "Save")));
  try {
    assert.equal(only(f.host).tagName, "FORM");
    await act(async () => { (f.host.querySelector("#save") as HTMLButtonElement).click(); });
    assert.equal(submitted, 1);
  } finally { await f.done(); }
  const d = await mount(h(Card, { as: "details", title: "Advanced" } as CardProps, h("p", null, "more")));
  try {
    const box = only(d.host);
    assert.equal(box.tagName, "DETAILS");
    assert.equal(box.firstElementChild!.tagName, "SUMMARY");
    assert.equal(box.firstElementChild!.textContent, "Advanced");
  } finally { await d.done(); }
});

test("Tile: a row whose trailing part sits at its end; a list item when asked; clickable forms", async () => {
  const row = await mount(h("ul", null, h(Tile, { as: "li", trailing: h("button", { id: "rm" }, "Remove"), "data-role": "x" } as TileProps, "A made-up moderator")));
  try {
    const li = row.host.querySelector("li")!;
    assert.ok(li.classList.contains("chrome-tile"));
    assert.equal(li.getAttribute("data-role"), "x");
    assert.equal(li.children.length, 2);
    assert.ok(li.lastElementChild!.contains(row.host.querySelector("#rm")), "trailing is last");
    assert.equal(li.classList.contains("press"), false, "a plain row does not press");
    assert.equal(li.hasAttribute("data-size"), false, "a row is regular unless asked");
  } finally { await row.done(); }
  const small = await mount(h(Tile, { size: "compact", trailing: h("button", null, "×") } as TileProps, "zeppelin"));
  try {
    assert.equal(only(small.host).getAttribute("data-size"), "compact");
  } finally { await small.done(); }
  const link = await mount(h(Tile, { href: "https://example.org/post", external: true } as TileProps, "A made-up post"));
  try {
    const a = only(link.host) as HTMLAnchorElement;
    assert.equal(a.tagName, "A");
    assert.equal(a.getAttribute("target"), "_blank");
    assert.equal(a.getAttribute("rel"), "noopener noreferrer");
    assert.ok(a.classList.contains("press"));
  } finally { await link.done(); }
  let opened = 0;
  const btn = await mount(h(Tile, { onClick: () => { opened++; } } as TileProps, "Open"));
  try {
    const b = only(btn.host) as HTMLButtonElement;
    assert.equal(b.tagName, "BUTTON");
    assert.equal(b.type, "button");
    await act(async () => { b.click(); });
    assert.equal(opened, 1);
  } finally { await btn.done(); }
});

test("Inset: outlined by default, a well with fill; a fieldset or an inline dialog when asked", async () => {
  const m = await mount(h("div", null,
    h(Inset, { as: "fieldset", "aria-label": "YouTube" }, h("legend", null, "YouTube")),
    h(Inset, { fill: true, role: "dialog", "aria-label": "Ban a made-up person?" }, "Sure?")));
  try {
    const [group, confirm] = [...m.host.querySelectorAll(".chrome-inset")] as HTMLElement[];
    assert.equal(group!.tagName, "FIELDSET");
    assert.equal(group!.hasAttribute("data-fill"), false);
    assert.equal(confirm!.getAttribute("data-fill"), "");
    assert.equal(confirm!.getAttribute("role"), "dialog");
    assert.equal(confirm!.getAttribute("aria-label"), "Ban a made-up person?");
  } finally { await m.done(); }
  // A fieldset's own disabled turns off every control in it.
  const off = await mount(h(Inset, { as: "fieldset", disabled: true }, h("legend", null, "Backups"), h("input", { id: "repo" })));
  try {
    const set = only(off.host) as HTMLFieldSetElement;
    assert.equal(set.disabled, true);
    assert.equal((off.host.querySelector("#repo") as HTMLInputElement).matches(":disabled"), true);
  } finally { await off.done(); }
  // Type-level: only a fieldset takes disabled.
  // @ts-expect-error — a div has no disabled
  void h(Inset, { disabled: true });
});

test("Notice: a status for plain, warn and good, an alert for bad; the tone is a data attribute", async () => {
  const m = await mount(h("div", null,
    h(Notice, null, "Saved."),
    h(Notice, { tone: "warn" }, "Payments are in test mode."),
    h(Notice, { tone: "good" }, "Linked."),
    h(Notice, { tone: "bad" }, "Not linked.")));
  try {
    const got = [...m.host.querySelectorAll(".chrome-notice")].map((n) => `${n.getAttribute("data-tone")}:${n.getAttribute("role")}`);
    assert.deepEqual(got, ["plain:status", "warn:status", "good:status", "bad:alert"]);
  } finally { await m.done(); }
});

test("nothing about appearance can be handed in: className and style are not props of any part", () => {
  // Type-level: each line fails to compile if the part ever grows a class or style door
  // (check:types runs over test files).
  // @ts-expect-error — Card takes no className
  void h(Card, { className: "mt-3" });
  // @ts-expect-error — Tile takes no style
  void h(Tile, { style: { padding: 0 } });
  // @ts-expect-error — Inset takes no className
  void h(Inset, { className: "p-4" });
  // @ts-expect-error — Notice takes no className
  void h(Notice, { className: "rounded-xl" });
  assert.ok(true);
});
