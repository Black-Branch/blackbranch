import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "../../lib/testTsx.ts";
const { ForumsView } = await import("./ForumsView.tsx");
import type { ForumsViewProps } from "./ForumsView.tsx";
import type { ForumPostView } from "../../lib/forumModel.ts";

const post = (id: string, o: Partial<ForumPostView> = {}): ForumPostView => ({ roomId: "!c", roomName: "Content", id, sender: "@a:site.test", senderName: "alice", senderAvatar: null, title: `T ${id}`, preview: "", body: "", formatted: null, tags: [], thumbnail: null, replyCount: 0, lastTs: 2, postedTs: 1, score: 0, myVote: null, pinned: false, removed: false, ...o });
const noop = () => {};
const asThread = (p: ForumPostView) => ({ root: { ...p, content: {}, edited: false, reactions: [], attachments: [], description: "" }, replies: [], canModerate: false });
const base: ForumsViewProps = {
  rooms: [{ roomId: "!c", name: "Content" }, { roomId: "!m", name: "Memes" }], posts: [post("a"), post("b", { pinned: true })], loading: false, error: false, unavailable: false,
  room: "all", onRoom: noop, sort: "active", onSort: noop, query: "", onQuery: noop,
  thread: null, threadOpen: false, threadLoading: false, threadError: false, onCloseThread: noop,
  wide: true, tight: false, signedIn: false, myUserId: null, isAdmin: false, userColors: {},
  hint: null, composer: null, onOpen: noop, onTogglePin: noop, onVote: noop, onNewPost: noop, onRetry: noop,
};
const html = (p: Partial<ForumsViewProps>) => renderToStaticMarkup(createElement(ForumsView, { ...base, ...p }));

test("chips: All plus one per room, the chosen one pressed; pinned first; New Post present even signed out", () => {
  const out = html({ room: "!m" });
  assert.match(out, /aria-pressed="false"[^>]*>All</);
  assert.match(out, /aria-pressed="true"[^>]*>Memes</);
  assert.match(out, /Content</);
  assert.ok(out.indexOf("T b") < out.indexOf("T a"));
  assert.match(out, /New Post/);
  assert.doesNotMatch(out, /role="tab"/);
});

test("signed out: the hint line renders and no reply composer; the thread slot says Sign in to reply", () => {
  const out = html({ hint: "Sign in to vote", threadOpen: true, thread: asThread(post("a")), composer: createElement("a", { href: "/auth/signin" }, "Sign in to reply") });
  assert.match(out, /Sign in to vote/);
  assert.match(out, /Sign in to reply/);
});

test("wide: list and thread side by side; narrow: the thread replaces the list with Back", () => {
  const wide = html({ threadOpen: true, thread: asThread(post("a")) });
  assert.match(wide, /T b/); assert.match(wide, /Close thread/);
  const narrow = html({ wide: false, threadOpen: true, thread: asThread(post("a")) });
  assert.doesNotMatch(narrow, /T b/); assert.match(narrow, /aria-label="Back"/);
});

test("states: first frame loads; failure says so with Try again; unavailable has its own line", () => {
  assert.match(html({ posts: null, rooms: null, loading: true }), /Loading/);
  assert.match(html({ posts: null, rooms: null, error: true }), /Try again/);
  // The apostrophe renders as &#x27; in static markup.
  assert.match(html({ posts: null, rooms: null, unavailable: true }), /Forums aren(&#x27;|')t available right now/);
  assert.match(html({ posts: [], rooms: [] }), /No posts yet/);
});

// ── The selector's two shapes (task 101): pills while every forum fits the toolbar row, else one
// control naming the chosen forum that opens the list. jsdom has no layout, so the row's widths are
// set here: the hidden copy of the pills is 70 px a forum, the toolbar row as wide as `rowWidth`.
import { dom, React, act } from "../../lib/testDom.ts";
const { createRoot } = await import("react-dom/client");

let rowWidth = 1000;
/** The row's other controls (sort, search, New Post) are this wide; the sort one can be set apart. */
let otherWidth = 40;
let sortWidth = 40;
let observers: (() => void)[] = [];
/** What the selector watches: every element it asked to be told about. */
let observed = new Set<Element>();
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
  cb: () => void;
  constructor(cb: () => void) { this.cb = cb; observers.push(cb); }
  observe(el: Element) { observed.add(el); } disconnect() { observers = observers.filter((o) => o !== this.cb); observed = new Set(); } unobserve() {}
};
// A browser's MutationObserver (jsdom has one; the shared test document does not put it on the global).
(globalThis as unknown as { MutationObserver: unknown }).MutationObserver = dom.window.MutationObserver;
// ContextMenu asks whether the opener is an HTMLElement.
(globalThis as unknown as { HTMLElement: unknown }).HTMLElement = dom.window.HTMLElement;
const HE = dom.window.HTMLElement.prototype;
Object.defineProperty(HE, "offsetWidth", { configurable: true, get(this: HTMLElement) {
  if (this.hasAttribute("data-forum-pills-measure")) return this.children.length * 70;
  if (this.querySelector(':scope > button[title="Sort posts"]')) return sortWidth;
  if (this.hasAttribute("data-toolbar-fill")) return 0;
  return otherWidth;
} });
Object.defineProperty(HE, "clientWidth", { configurable: true, get(this: HTMLElement) {
  return this.hasAttribute("data-forum-toolbar") ? rowWidth : 0;
} });

const rooms = (n: number) => Array.from({ length: n }, (_, i) => ({ roomId: `!r${i}`, name: `Forum ${i}` }));

async function mount(p: Partial<ForumsViewProps>) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(React.createElement(ForumsView, { ...base, ...p })); });
  return { el, done: async () => { await act(async () => { root.unmount(); }); el.remove(); } };
}
const pills = (el: Element) => el.querySelectorAll("[data-forum-pills] button[aria-pressed]").length;
const picker = (el: Element) => el.querySelector("[data-forum-picker]") as HTMLButtonElement | null;

for (const [n, width, shape] of [[2, 390, "pills"], [6, 390, "one control"], [20, 390, "one control"],
  [2, 1000, "pills"], [6, 1000, "pills"], [20, 1000, "one control"]] as const) {
  test(`${n} forums on a ${width} px row: ${shape}`, async () => {
    rowWidth = width;
    const m = await mount({ rooms: rooms(n), room: "!r1" });
    try {
      if (shape === "pills") {
        assert.equal(pills(m.el), n + 1, "All plus one pill per forum");
        assert.ok(picker(m.el) === null, "no compact control");
      } else {
        assert.equal(pills(m.el), 0, "no pills");
        const b = picker(m.el);
        assert.ok(b, "the compact control");
        assert.match(b.textContent ?? "", /Forum 1/, "it names the chosen forum");
      }
    } finally { await m.done(); }
  });
}

const doc = dom.window.document;
const menu = () => doc.querySelector('[role="menu"]');
const menuItems = () => [...doc.querySelectorAll('[role="menu"] [role="menuitemradio"]')] as HTMLButtonElement[];
const key = (el: Element, k: string) => act(async () => { el.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });

test("the compact control is a real menu: named Forum: <name>, menuitemradio rows, the chosen one checked; a pick closes it", async () => {
  rowWidth = 390;
  const picked: string[] = [];
  const m = await mount({ rooms: rooms(20), room: "!r3", onRoom: (r) => picked.push(r) });
  try {
    const b = picker(m.el)!;
    assert.ok(b);
    assert.equal(b.getAttribute("aria-label"), "Forum: Forum 3", "the control says what it is");
    assert.equal(b.getAttribute("aria-haspopup"), "menu");
    assert.equal(b.getAttribute("aria-expanded"), "false");
    await act(async () => { b.click(); });
    assert.equal(b.getAttribute("aria-expanded"), "true");
    assert.ok(menu(), "the chrome's menu (ContextMenu)");
    const items = menuItems();
    assert.equal(items.length, 21, "All plus every forum");
    assert.deepEqual(items.filter((i) => i.getAttribute("aria-checked") === "true").map((i) => i.textContent?.trim()), ["✓Forum 3"]);
    assert.ok(items.every((i) => i.tabIndex === -1), "one tab stop: arrows inside");
    await act(async () => { items[7]!.click(); });
    assert.deepEqual(picked, ["!r6"]);
    assert.ok(menu() === null, "closed after the pick");
    assert.ok(doc.activeElement === picker(m.el), "focus is back on the control after a pick");
  } finally { await m.done(); }
});

test("keys: ArrowDown opens on the chosen forum, arrows move, Escape closes and gives focus back to the control", async () => {
  rowWidth = 390;
  const picked: string[] = [];
  const m = await mount({ rooms: rooms(6), room: "!r1", onRoom: (r) => picked.push(r) });
  try {
    const b = picker(m.el)!;
    b.focus();
    await key(b, "ArrowDown");
    assert.ok(menu(), "open");
    assert.equal(doc.activeElement?.textContent?.trim(), "✓Forum 1", "focus lands on the chosen forum");
    await key(doc.activeElement!, "ArrowDown");
    assert.equal(doc.activeElement?.textContent?.trim(), "Forum 2", "ArrowDown moves");
    await key(doc.activeElement!, "ArrowUp");
    await key(doc.activeElement!, "ArrowUp");
    assert.equal(doc.activeElement?.textContent?.trim(), "Forum 0", "ArrowUp moves");
    await key(doc.activeElement!, "Home");
    assert.equal(doc.activeElement?.textContent?.trim(), "All", "Home");
    await key(doc.activeElement!, "End");
    assert.equal(doc.activeElement?.textContent?.trim(), "Forum 5", "End");
    await key(doc.activeElement!, "Escape");
    assert.ok(menu() === null, "Escape closes");
    assert.ok(doc.activeElement === picker(m.el), "focus is back on the control after Escape");
    assert.deepEqual(picked, [], "Escape picks nothing");
    // Enter opens too; a pick from the keyboard gives focus back as well.
    await key(picker(m.el)!, "Enter");
    await key(doc.activeElement!, "ArrowDown");
    await act(async () => { (doc.activeElement as HTMLButtonElement).click(); });
    assert.deepEqual(picked, ["!r2"]);
    assert.ok(doc.activeElement === picker(m.el));
    // Tab closes (a menu is one stop).
    await key(picker(m.el)!, " ");
    await key(doc.activeElement!, "Tab");
    assert.ok(menu() === null, "Tab closes");
  } finally { await m.done(); }
});

test("a press on the control while the list is open closes it, and does not open it again", async () => {
  rowWidth = 390;
  const m = await mount({ rooms: rooms(20), room: "all" });
  try {
    const b = picker(m.el)!;
    await act(async () => { b.click(); });
    assert.ok(menu());
    await act(async () => {
      b.dispatchEvent(new dom.window.MouseEvent("mousedown", { bubbles: true }));
      b.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
    });
    assert.ok(menu() === null, "closed, and still closed after the click");
    assert.equal(b.getAttribute("aria-expanded"), "false");
  } finally { await m.done(); }
});

// Review E: the shape is re-decided when anything in the row changes width, not only the row.
test("the row's other controls are watched: a wider sort label collapses the pills without the row resizing", async () => {
  rowWidth = 1000; otherWidth = 40; sortWidth = 40;
  const m = await mount({ rooms: rooms(6), room: "all" });
  try {
    assert.equal(pills(m.el), 7, "pills at first");
    const row = m.el.querySelector("[data-forum-toolbar]")!;
    const others = [...row.children].filter((c) => !c.hasAttribute("data-forum-pills"));
    assert.ok(others.length >= 3, "premise: sort, search and New Post");
    for (const c of others) assert.ok(observed.has(c), `watched: ${c.outerHTML.slice(0, 60)}`);
    assert.ok(observed.has(row), "and the row");
    sortWidth = 600; // the sort label grew; the row did not
    await act(async () => { for (const o of observers) o(); });
    assert.ok(picker(m.el), "collapsed: the pills no longer fit beside the wider label");
  } finally { await m.done(); sortWidth = 40; }
});

test("the search opening in place of its icon re-decides the shape by itself (a control that comes or goes)", async () => {
  // Tight: sort, a spacer, the search icon and New Post: 3 x 40 beside 7 pills of 70 on a 600 px row.
  rowWidth = 600; otherWidth = 40; sortWidth = 40;
  const m = await mount({ rooms: rooms(6), room: "all", tight: true });
  try {
    assert.ok(picker(m.el), "collapsed while the search icon takes its 40 px");
    const icon = m.el.querySelector('button[title="Search posts"]') as HTMLButtonElement;
    assert.ok(icon, "premise: the search is an icon");
    const calls = observers.length;
    await act(async () => { icon.click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    assert.equal(observers.length, calls, "no resize was reported");
    assert.equal(pills(m.el), 7, "the field stretches from nothing: the pills fit again");
  } finally { await m.done(); }
});

test("the row grows: the control turns back into pills (restart of the measurement on resize)", async () => {
  rowWidth = 390;
  const m = await mount({ rooms: rooms(6), room: "all" });
  try {
    assert.ok(picker(m.el), "collapsed at 390");
    rowWidth = 1000;
    await act(async () => { for (const o of observers) o(); });
    assert.equal(pills(m.el), 7, "pills again at 1000");
    rowWidth = 390;
    await act(async () => { for (const o of observers) o(); });
    assert.ok(picker(m.el), "collapsed again (retry)");
  } finally { await m.done(); }
});

test("no hint text: neither shape adds a sentence", async () => {
  rowWidth = 390;
  const m = await mount({ rooms: rooms(20), room: "all" });
  try {
    assert.ok(m.el.querySelector("[data-forum-pills] p, [data-forum-pills] [role=note]") === null);
  } finally { await m.done(); }
});
