// Forum sizing against Reddit's mobile web (ROADMAP 32, ticket #249, task 52).
//
// The Forums tab sat outside the Community's phone scope, so on a phone every forum text was a step
// of the live chat's size (21.6 px by default): a 23.8 px title, 19 px previews, 17.3 px names. The
// Community runs at 16 px there (Settings › Site & bars › On a phone › Community text) and Reddit's
// feed reads title 16 / preview 14 / meta 12. The fix puts the tab in that scope and sizes the post
// card and the thread from the row scale tasks 41/42 settled — the same tokens the Community row and
// the channel list read — so the forum follows Community text (16 px, or the chat size on "Same as
// chat") and the Text size slider, and has no scale of its own.
//
// jsdom has no layout and evaluates no media query: this asserts the TERMS the text is sized from,
// on the real rendered markup; the pixels are the Look (look/52-forum.mjs on the pair) and the
// before / Reddit / after table in round4/task-52-report.md.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/components/forum/forumSizing.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { dom, React, act } from "../../lib/testDom.ts";
import { stripComments, stripCssComments } from "../../lib/testSource.ts";
import "../../lib/testTsx.ts";
import type { ForumPostView } from "../../lib/forumModel.ts";
const { PostCard } = await import("./PostCard.tsx");
const { ThreadView } = await import("./ThreadView.tsx");
const { ForumVoteControl } = await import("../ForumVoteControl.tsx");
const { ForumsView } = await import("../../features/forums/ForumsView.tsx");
const { ForumsTab } = await import("../../features/forums/ForumsTab.tsx");
const { createRoot } = await import("react-dom/client");

(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };

const post = (o: Partial<ForumPostView> = {}): ForumPostView => ({
  roomId: "!r", roomName: "Suggestions", id: "$p", sender: "@a:site.test", senderName: "alice", senderAvatar: null,
  title: "Ideas for a community game night", preview: "A board-game style night with chat voting.", body: "", formatted: null,
  tags: ["events"], thumbnail: null, replyCount: 5, lastTs: 2, postedTs: 1, score: 1, myVote: null, pinned: true, removed: false, ...o,
});
const PARTS = { content: {}, edited: false, reactions: [], attachments: [] };
const reply = (id: string) => ({ id, sender: "@b:site.test", senderName: "bram", senderAvatar: null, body: `reply ${id}`, formatted: null, ts: 2, ...PARTS, content: { msgtype: "m.text", body: `reply ${id}` }, replyTo: null, score: 0, myVote: null });
const threadRoot = (o: Partial<ForumPostView> = {}) => ({ ...post(o), ...PARTS, description: "" });
const noop = () => {};
const card = (o: Partial<ForumPostView> = {}) => renderToStaticMarkup(createElement(PostCard, {
  post: post(o), showRoom: true, myUserId: null, isAdmin: false, votesLoaded: true, userColors: {}, onOpen: noop, onTogglePin: noop, onVote: noop,
}));
const thread = (extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(ThreadView, {
  thread: { root: { ...threadRoot(), body: "The whole post.", description: "The whole post." }, replies: [reply("$r1"), reply("$r2")], canModerate: false }, loading: false, error: false,
  composer: null, userColors: {}, onBack: noop, ...extra,
}));
/** The style attribute of the first element whose markup opens with `open` and holds `text`. */
function styleOf(html: string, open: RegExp, text: string): string {
  const re = new RegExp(open.source + `[^>]*style="([^"]*)"[^>]*>(?:(?!</).)*?${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "s");
  return re.exec(html)?.[1] ?? "";
}
/** Every chat-scale or raw chat-size read in rendered markup (the forum's old scale). */
const CHAT_SCALE = /--text-chat-|--chat-font-size/;

test("the post card sizes its text from the row scale: title = body, preview a step under, author line and tags the label", () => {
  const out = card();
  assert.match(out, /Ideas for a community game night/);
  const title = styleOf(out, /<h3/, "Ideas for a community");
  assert.match(title, /font-size:var\(--text-row-body\)/, title);
  assert.match(title, /line-height:1\.25/, "the title's line is the channel row's (Reddit's 20 px at 16)");
  assert.match(styleOf(out, /<p/, "A board-game"), /font-size:var\(--text-row-name\)/);
  assert.match(out, /<div class="flex items-center gap-1\.5 min-w-0" style="font-size:var\(--text-row-label\)">[\s\S]*?alice/, "the author line");
  assert.match(styleOf(out, /<span/, "#events"), /font-size:var\(--text-row-label\)/);
  assert.match(out, /<div class="flex items-center gap-1 mb-1 text-accent" style="font-size:var\(--text-row-label\)">[\s\S]*?Pinned/, "the pinned mark");
  assert.doesNotMatch(out, CHAT_SCALE, "no forum text rides the chat scale");
});

test("the post card's action row: the vote arrows and the comment count are never under a 24 px tap box", () => {
  const out = card();
  // 1.5rem = 24 px at the root's 16 px: the design standard's control height (h-6).
  const arrows = [...out.matchAll(/<button[^>]*title="(?:Upvote|Downvote)"[^>]*style="([^"]*)"/g)].map((m) => m[1] ?? "");
  assert.equal(arrows.length, 2);
  for (const s of arrows) assert.match(s, /width:max\(1\.5em, 1\.5rem\);height:max\(1\.5em, 1\.5rem\)/, s);
  assert.match(out, /<span class="[^"]*min-h-6[^"]*"[^>]*><svg[\s\S]*?<\/svg>5<\/span>/, "the comment chip is one 24 px pill");
  assert.match(out, /<div class="flex items-center gap-2 mt-2 text-muted" style="font-size:var\(--text-row-label\)"/, "the action row reads the label size");
});

test("the vote control keeps its 24 px floor wherever it is used (the Community's forum rows too)", () => {
  const out = renderToStaticMarkup(createElement(ForumVoteControl, { score: 3, myVote: null, onVote: noop, size: "sm" }));
  assert.equal((out.match(/width:max\(1\.5em, 1\.5rem\);height:max\(1\.5em, 1\.5rem\)/g) ?? []).length, 2);
});

test("the thread sizes from the row scale: header title = body, post and replies a step under, authors the label, people one person-gap apart", () => {
  const out = thread();
  assert.match(out, /reply \$r2/);
  assert.match(styleOf(out, /<span/, "Ideas for a community"), /font-size:var\(--text-row-body\)/);
  assert.match(out, /The whole post/);
  assert.match(out, /style="font-size:var\(--text-row-name\);gap:var\(--gap-person\)"/, "the thread's text a step under the body, people one Community person-gap apart");
  const authors = [...out.matchAll(/<div class="flex items-center gap-1\.5 min-w-0" style="([^"]*)"/g)].map((m) => m[1] ?? "");
  assert.equal(authors.length, 3, "the root's author line and both replies'");
  for (const s of authors) assert.match(s, /font-size:var\(--text-row-label\)/);
  assert.doesNotMatch(out, CHAT_SCALE);
});

test("the thread's back and close buttons are 24 px tap boxes", () => {
  assert.match(thread(), /<button[^>]*aria-label="Back"[^>]*class="[^"]*min-w-6 min-h-6/);
  assert.match(thread({ onBack: undefined, onClose: noop }), /<button[^>]*aria-label="Close thread"[^>]*class="[^"]*min-w-6 min-h-6/);
});

test("the Forums tab carries the Community's phone scope, so Community text sizes it on a phone", () => {
  const out = renderToStaticMarkup(createElement(ForumsTab, { active: false, signedIn: false, openThread: null, onThreadConsumed: noop }));
  assert.match(out, /^<div class="[^"]*\bmx-scope\b/, "the tab's root is in the scope");
  // The scope is the Community's: under 608 px the chat size becomes Community text, and the row
  // scale is declared again inside it (a custom property resolves where it is declared).
  const css = stripCssComments(readFileSync(new URL("../../globals.css", import.meta.url), "utf8"));
  const scope = /@media \(max-width: 607px\) \{\s*\.mx-scope \{([^}]*)\}/.exec(css)?.[1] ?? "";
  // Community text, as the rooms take it (task 84: never × the page factor — see the test below).
  assert.match(scope, /--chat-font-size: var\(--mx-font-size\);/);
  // The row scale is declared again in the rule the community and the pages share.
  const shared = /\.mx-scope,\s*\.page-text-scope \{([^}]*)\}/.exec(css)?.[1] ?? "";
  for (const t of ["--text-row-body", "--text-row-name", "--text-row-label", "--gap-person"]) assert.match(shared, new RegExp(`${t}:`));
});

test("task 84: the forum's posts are the Community's size, never × Text › Pages (k: 'larger in comparison to the rest of the site text')", () => {
  // Before: the Forums root is a page, so its chat size was the chat size × the page factor: at
  // Pages 110 % a post title read 26.4 px and its text 24.8 px beside 24 px rooms and live chat.
  const css = stripCssComments(readFileSync(new URL("../../globals.css", import.meta.url), "utf8"));
  // A computer: the root (both classes) takes the site's chat size itself — the rooms' size.
  assert.match(css, /\n\.mx-scope\.page-text-scope \{ --chat-font-size: var\(--site-chat-size\); \}/, "the forum's chat size is still × the page factor");
  assert.ok(css.indexOf(".mx-scope.page-text-scope {") > css.indexOf(".page-text-scope {\n"), "the forum rule must follow the page rule");
  // A phone: Community text, held on the root (both classes) by a rule after the computer's.
  const phone = [...css.matchAll(/@media \(max-width: 607px\) \{\s*\.mx-scope\.page-text-scope \{ --chat-font-size: var\(--mx-font-size\); \}\s*\}/g)];
  assert.equal(phone.length, 1, "on a phone the computer's forum rule would win over Community text");
  assert.ok(phone[0]!.index! > css.indexOf("\n.mx-scope.page-text-scope {"), "rule order");
  // Nowhere does the page factor reach a forum's chat size any more.
  assert.doesNotMatch(css, /var\(--mx-font-size\) \* var\(--page-k/);
  // The tab's own controls still follow Text › Pages (its UI steps).
  assert.match(css, /\.mx-scope \{ --ui-k: var\(--page-scale, 1\); \}/);
});

test("the 'Sign in to reply' line is a 24 px tap box", () => {
  const src = stripComments(readFileSync(new URL("../../features/forums/ForumsTab.tsx", import.meta.url), "utf8"));
  assert.match(src, /<a href="\/auth\/signin" className="[^"]*min-h-6[^"]*">\{hint\?\.startsWith\("Sign in"\) \? hint : "Sign in to reply"\}<\/a>/);
  // Vacuity: the scan reached the END of the file (the action host is its last element).
  assert.match(src.slice(-400), /<ForumActionHost action=\{action\}/);
});

test("no forum component reads the chat scale in its source", () => {
  for (const f of ["./PostCard.tsx", "./ThreadView.tsx"]) {
    const src = stripComments(readFileSync(new URL(f, import.meta.url), "utf8"));
    assert.doesNotMatch(src, /--text-chat-|CHAT_FONT|chatFontCalc/, f);
    // Vacuity: the scan reached the END of the file (each one's last element).
    assert.match(src.slice(-600), f === "./PostCard.tsx" ? /onTogglePin\(\); \}\}/ : /\{composer && <div/, `${f} was read to its end`);
  }
});

test("RESTART: the server-rendered first frame is already in the scope and a second render is identical", () => {
  const a = renderToStaticMarkup(createElement(ForumsTab, { active: false, signedIn: false, openThread: null, onThreadConsumed: noop }));
  const b = renderToStaticMarkup(createElement(ForumsTab, { active: false, signedIn: false, openThread: null, onThreadConsumed: noop }));
  assert.match(a, /\bmx-scope\b/);
  assert.equal(a, b);
  // The pre-paint script sets the Community size before the first paint (task 41), which the scope reads.
  const layout = stripComments(readFileSync(new URL("../../layout.tsx", import.meta.url), "utf8"));
  assert.match(layout, /setProperty\('--mx-font-size', '1rem'\)/);
});

test("RETRY: opening a thread, going back and opening it again keeps the row scale and the 24 px back button each time", async () => {
  function Harness() {
    const [open, setOpen] = React.useState(false);
    return React.createElement(ForumsView, {
      rooms: [{ roomId: "!r", name: "Suggestions" }], posts: [post({ pinned: false })], loading: false, error: false, unavailable: false,
      room: "all", onRoom: noop, sort: "active", onSort: noop, query: "", onQuery: noop,
      thread: open ? { root: threadRoot(), replies: [reply("$r1")], canModerate: false } : null, threadOpen: open, threadLoading: false, threadError: false,
      onCloseThread: () => setOpen(false), wide: false, tight: true, signedIn: false, myUserId: null, isAdmin: false, userColors: {},
      hint: null, composer: null, onOpen: () => setOpen(true), onTogglePin: noop, onVote: noop, onNewPost: noop, onRetry: noop,
    });
  }
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  try {
    await act(async () => { root.render(React.createElement(Harness)); });
    for (const round of [1, 2]) {
      const cardEl = el.querySelector('[role="button"]') as HTMLElement;
      assert.ok(cardEl, `round ${round}: the card is listed`);
      assert.equal((cardEl.querySelector("h3") as HTMLElement).style.fontSize, "var(--text-row-body)");
      await act(async () => { cardEl.click(); });
      const back = el.querySelector('button[aria-label="Back"]') as HTMLElement;
      assert.ok(back, `round ${round}: the thread opened`);
      assert.ok(back.classList.contains("min-w-6") && back.classList.contains("min-h-6"));
      assert.doesNotMatch(el.innerHTML, CHAT_SCALE);
      await act(async () => { back.click(); });
      assert.equal(el.querySelector('button[aria-label="Back"]'), null, `round ${round}: back to the list`);
    }
  } finally {
    await act(async () => { root.unmount(); });
    el.remove();
  }
});
