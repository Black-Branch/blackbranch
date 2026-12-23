// Community density and rhythm, slice 1 (ROADMAP 24a, task 41; yardstick: the owner's Discord
// side-by-side at 390 px, kept with the design baseline).
//
// Discord's rhythm: a person's lines pack under the name with no paragraph gap, ONE clear gap
// before the next person, the name and time a step smaller than the text. Here that is one small
// scale of tokens in globals.css — three text sizes (body / name / meta) and three gaps (between a
// person's lines / before the next person / between list rows) — which the Community row reads and
// nothing else sizes. Later slices hand the same tokens to the channel list, the DM list and the
// live chat.
//
// The phone composer: its controls are the 44 px tap target itself, and the bar is those controls
// plus 2 px a side, so the space under the controls — "the padding from the bottom of the page" —
// is brought to Discord's (its pill sits on the screen's own bottom strip).
//
// jsdom has no layout and applies no rule inside @media: this mounts the real row with the real
// Community block of globals.css and asserts the TERMS the boxes are built from; the phone-only
// rules are pinned from the source. The pixels are the Look (look/41-rhythm.mjs on the pair), and
// the before/after numbers are in the baseline README.
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/components/communityRhythm.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dom, React, act } from "../lib/testDom.ts";
import { stripCssComments, stripComments } from "../lib/testSource.ts";
import "../lib/testTsx.ts";
const { MatrixMessageRow } = await import("./MatrixMessageRow.tsx");
const { createRoot } = await import("react-dom/client");

const rawCss = readFileSync(new URL("../globals.css", import.meta.url), "utf8");
const css = stripCssComments(rawCss);
const rowSrc = readFileSync(new URL("./MatrixMessageRow.tsx", import.meta.url), "utf8");
const fieldSrc = readFileSync(new URL("./ChatComposerField.tsx", import.meta.url), "utf8");

// The theme's :root block that holds the chat scale, and the community's phone scope.
const scope = /@media \(max-width: 607px\) \{\s*\.mx-scope \{([^}]*)\}/.exec(css)?.[1] ?? "";
// The Community block, injected unchanged (as matrixMessageRow.render.test.ts does).
const cStart = css.indexOf(".mx-row {");
const cEnd = css.indexOf(".mx-bubbles .mx-row[data-gend]");
const community = css.slice(cStart, css.indexOf("}", cEnd) + 1);
const style = dom.window.document.createElement("style");
style.textContent = community;
dom.window.document.head.appendChild(style);
const html = dom.window.document.documentElement;
const cs = (n: Element) => dom.window.getComputedStyle(n);
function layout(name: "cozy" | "compact" | "bubbles") {
  html.classList.toggle("mx-compact", name === "compact");
  html.classList.toggle("mx-bubbles", name === "bubbles");
}

function ev(id: string, body = "hello world") {
  const content = { msgtype: "m.text", body };
  return {
    getId: () => id, getSender: () => "@casey:site.test", getType: () => "m.room.message",
    getTs: () => Date.UTC(2026, 10, 9, 15, 4, 27), isRedacted: () => false,
    getContent: () => content, getOriginalContent: () => content,
    isEncrypted: () => false, isDecryptionFailure: () => false, status: null,
  };
}
const room = {
  roomId: "!r:site.test",
  client: { fetchRoomEvent: () => new Promise(() => {}), decryptEventIfNeeded: () => Promise.resolve(), getUser: () => null, getUserId: () => "@me:site.test", on: () => {}, off: () => {}, removeListener: () => {} },
  getMember: (id: string) => ({ userId: id, name: "casey", rawDisplayName: "casey", getMxcAvatarUrl: () => null, events: {} }),
  findEventById: () => undefined,
  currentState: { maySendRedactionForEvent: () => true },
  getLiveTimeline: () => ({ getEvents: () => [] }),
  getThreads: () => [],
  on: () => {}, off: () => {}, removeListener: () => {},
};
async function mount(props: Record<string, unknown>) {
  const el = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => {
    root.render(React.createElement(MatrixMessageRow as never, { room, myUserId: "@me:site.test", onReply: () => {}, onReact: () => {}, tsFormat: "12", ...props }));
  });
  const q = (sel: string) => el.querySelector(sel) as HTMLElement | null;
  return { q, unmount: () => act(async () => { root.unmount(); el.remove(); }) };
}

// ── one shared scale ─────────────────────────────────────────────────────────
const SCALE = /^\s*(--(?:text-row-(?:body|name|meta)|gap-(?:message|person)): [^;]+;)/gm;

// Where the chat size is re-pointed (the community on a phone, a page at its own factor, #256) the
// scale is declared again — once, in one rule for both scopes.
const shared = /\.mx-scope,\s*\.page-text-scope \{([^}]*)\}/.exec(css)?.[1] ?? "";

test("the scale: three text sizes and two row gaps, declared in the theme AND again for the re-pointed scopes, identically", () => {
  const all = [...css.matchAll(SCALE)].map((m) => m[1]!);
  assert.equal(all.length, 10, "five tokens in the theme and five in the scopes' shared rule");
  // A custom property resolves where it is DECLARED: the scope re-declares the chat size, so a
  // token computed at :root would keep the chat's 21.6 px inside a 16 px community.
  assert.deepEqual(all.slice(5), all.slice(0, 5), "the scope's scale differs from the theme's");
  for (const line of all.slice(0, 5)) assert.ok(shared.includes(line), `the shared scope rule lacks ${line}`);
  assert.match(scope, /--chat-font-size: var\(--mx-font-size\);/, "the phone scope re-points the size the shared rule reads");
  // Each size is a step of the community's own reading size; the gaps ride it too, so the rhythm
  // holds at any Text size (the desktop's default 21.6 px gets the same proportions as a phone's 16).
  assert.match(all[0]!, /^--text-row-body: var\(--chat-font-size, 0\.875rem\);$/);
  assert.match(all[1]!, /^--text-row-name: calc\(var\(--chat-font-size, 0\.875rem\) \* 0\.9375\);$/, "the name: a step under the text (15 at 16)");
  // The time: three quarters of the text (12 at 16), × Timestamps › Size, never under 10 px.
  assert.match(all[2]!, /^--text-row-meta: max\(0\.625rem, calc\(var\(--chat-font-size, 0\.875rem\) \* 0\.75 \* var\(--chat-ts-scale, 1\)\)\);$/);
  // Task 84 (k: "the community message gap spacing seems pretty large compared to discord"): Discord's
  // ABSOLUTE distances at the same 16 px text, not its line pitches — our 1.4 line is taller than its.
  // Discord's next line sits 2.6 px past its line pitch; its next person's name 36.0 px below the last
  // line's top, where ours measured 41.4 with a 20 px gap (look/41-rhythm.mjs, look/84-look.mjs).
  assert.match(all[3]!, /^--gap-message: calc\(var\(--chat-font-size, 0\.875rem\) \* 0\.1625\);$/, "a person's lines: Discord's 2.6 px at 16");
  assert.match(all[4]!, /^--gap-person: calc\(var\(--chat-font-size, 0\.875rem\) \* 0\.9125\);$/, "the next person: 20 − (41.4 − 36.0) = 14.6 px at 16");
  assert.equal(0.1625 * 16, 2.6);
  assert.equal(Math.round(0.9125 * 16 * 10) / 10, Math.round((20 - (41.4 - 36.0)) * 10) / 10);
});

test("the list rows' gap is on the scale for the next slices, fixed like the lists' own text", () => {
  assert.match(css, /^\s*--gap-row: 0\.75rem;$/m);
  assert.equal(css.match(/--gap-row:/g)?.length, 1, "declared once: a list's text does not ride the chat size");
});

test("the row reads its name, text and times from the scale and nowhere else", async () => {
  layout("cozy");
  const head = await mount({ ev: ev("$h") });
  const name = head.q(".mx-head .mx-text")!;
  const body = head.q(".mx-main > .mx-text")!;
  const time = head.q(".mx-head .mx-time")!;
  assert.ok(name && body && time, "name, text and time rendered");
  assert.equal(name.style.fontSize, "var(--text-row-name)");
  assert.equal(body.style.fontSize, "var(--text-row-body)");
  assert.equal(time.style.fontSize, "var(--text-row-meta)");
  await head.unmount();
  const grouped = await mount({ ev: ev("$g"), grouped: true });
  assert.equal(grouped.q(".mx-gutter-time")!.style.fontSize, "var(--text-row-meta)", "the gutter's hover time");
  assert.equal(grouped.q(".mx-main > .mx-text")!.style.fontSize, "var(--text-row-body)");
  await grouped.unmount();
  // The old sources are gone from the three: the raw chat size and the shared timestamp size.
  const src = stripComments(rowSrc);
  const nameAndText = src.slice(src.indexOf('<div className="mx-head'), src.indexOf("{isEdited && !redacted && showEdited && ("));
  assert.ok(nameAndText.length > 500, "the name line and text were found");
  assert.doesNotMatch(nameAndText, /fontSize: CHAT_FONT\b/);
  assert.doesNotMatch(nameAndText, /--chat-ts-size/);
});

// ── the packed-lines rule ────────────────────────────────────────────────────
test("Cozy: a person's lines pack (half the line gap a side), ONE gap before the next person", async () => {
  layout("cozy");
  const g = await mount({ ev: ev("$p1"), grouped: true });
  const row = g.q(".mx-row")!;
  assert.doesNotMatch(row.className, /\b(py|pt|pb)-/, "no padding utility on the row: the scale is the one source");
  assert.equal(cs(row).paddingTop, "calc(var(--gap-message) / 2)");
  assert.equal(cs(row).paddingBottom, "calc(var(--gap-message) / 2)");
  assert.doesNotMatch(cs(row).marginTop, /chat-msg-gap/, "Text › Message gap no longer opens a gap between one person's lines");
  await g.unmount();
  const h = await mount({ ev: ev("$p2") });
  const head = h.q(".mx-row")!;
  assert.equal(cs(head).paddingTop, "var(--mx-head-pad)");
  assert.equal(cs(head).getPropertyValue("--mx-head-pad").replace(/\s+/g, ""), "calc(var(--gap-person)-var(--gap-message)/2)",
    "the previous row's half line gap plus the head's pad is exactly one person gap");
  assert.equal(cs(head).marginTop, "max(0px, calc(var(--chat-msg-gap, 1px) - 1px))", "Message gap spaces people apart");
  await h.unmount();
});

test("Compact and Bubbles keep their spacing; Message gap spaces people there too", async () => {
  layout("compact");
  const g = await mount({ ev: ev("$c1"), grouped: true });
  assert.equal(cs(g.q(".mx-row")!).paddingTop, "0px");
  assert.equal(cs(g.q(".mx-row")!).paddingBottom, "0px");
  await g.unmount();
  const h = await mount({ ev: ev("$c2") });
  assert.equal(cs(h.q(".mx-row")!).getPropertyValue("--mx-head-pad").trim(), "0.25rem");
  assert.equal(cs(h.q(".mx-row")!).paddingBottom, "2px", "a Compact head keeps its 2 px under the line"); // 0.125rem; jsdom 30 computes in px
  await h.unmount();
  layout("bubbles");
  const b = await mount({ ev: ev("$b1"), grouped: true });
  assert.equal(cs(b.q(".mx-row")!).paddingTop, "2px", "a bubble's grouped line keeps its 2 px a side");
  assert.doesNotMatch(cs(b.q(".mx-row")!).marginTop, /chat-msg-gap/, "no transparent seam inside a bubble");
  await b.unmount();
  layout("cozy");
});

// ── the phone composer ───────────────────────────────────────────────────────
test("the phone composer: controls are the 44 px tap target, the bar is them plus 2 px a side", () => {
  // In the community's phone scope only — the live chat's composer and every desktop bar keep the
  // root's terms, so the two panels' bottom edges still line up off a phone.
  assert.match(scope, /--composer-line: calc\(var\(--chat-font-size, 0\.875rem\) \* 1\.25\);/);
  const ctl = /--composer-ctl: max\(([\d.]+)rem, calc\(var\(--composer-line\) \+ 0\.5rem \+ 2px\)\);/.exec(scope);
  assert.ok(ctl, "the scope's control diameter: the tap target, or the text's own line when that is taller");
  assert.equal(parseFloat(ctl![1]!) * 16, 44, "44 px");
  // The line it centres is the FIELD's own (the chat size, never under the phone's 16 px floor — task 89).
  assert.match(scope, /--composer-field-font: max\(var\(--field-text-min, 0px\), var\(--chat-font-size, 0\.875rem\)\);\s*--composer-field-line: calc\(var\(--composer-field-font\) \* 1\.25\);\s*--composer-field-pad: max\(0px, calc\(\(var\(--composer-ctl\) - var\(--composer-field-line\) - 2px\) \/ 2\)\);/,
    "the field's padding centres one line in the control: border-box = line + 2 × pad + 2 × 1px border");
  assert.match(scope, /--chrome-bottom-h: calc\(var\(--composer-ctl\) \+ 4px\);/);
  // The root keeps the live chat's derived terms, untouched.
  assert.match(css, /--composer-ctl: {2}calc\(var\(--composer-line\) \+ 0\.5rem \+ 2px\);/);
  assert.match(css, /--chrome-bottom-h: max\(48px, calc\(var\(--title-size\) \* 1\.25 \+ 30px\), calc\(var\(--composer-ctl\) \+ 6px\)\);/);
});

test("the field and its placeholder take their vertical padding from the one term (py-1 where nothing sets it)", () => {
  const src = stripComments(fieldSrc);
  const uses = src.match(/paddingBlock: "var\(--composer-field-pad, 0\.25rem\)"/g) ?? [];
  assert.equal(uses.length, 2, "the textarea and the placeholder");
  assert.doesNotMatch(src, /chat-input-field\$\{[^`]*\bpy-1\b/, "the field keeps no py-1 of its own to disagree with");
  assert.doesNotMatch(src, /chat-input-placeholder [^"]*\bpy-1\b/, "nor the placeholder");
});

// ── vacuity anchors: each scanned source was read to its end ─────────────────
test("vacuity anchors", () => {
  assert.ok(cStart > 0 && cEnd > cStart && community.length > 2000, "the Community block was found");
  assert.ok(scope.length > 200, "the phone scope was found");
  assert.match(rawCss, /@keyframes timer-delta-fade \{ 0%, 80% \{ opacity: 1; \} 100% \{ opacity: 0; \} \}\s*\}\s*$/, "globals.css read to its end");
  assert.match(rowSrc, /export const MatrixMessageRow = memo\(MatrixMessageRowImpl, rowPropsEqual\);\s*$/, "MatrixMessageRow.tsx read to its end");
  assert.match(fieldSrc, /\n {4}<\/div>\n {2}\);\n\}\s*$/, "ChatComposerField.tsx read to its end");
});
