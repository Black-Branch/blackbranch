// Task 84, item 3 (k, 2026-11-17: the Discord icon beside mirrored messages "could be a tad smaller and
// raised (similar to how gender icons look in size and spacing)"). One rule for a mark in a name's
// upper-right corner (nameCornerMark.ts): the pronoun symbol reads it, the Fund-the-Night clock reads
// its lift and gap, and a message's Discord mark (NameMark `corner`) reads it — never a constant of its
// own. Rendered: the marks' boxes are compared as the browser gets them (sizes in the name's em).
// Run: env -u DATABASE_URL systemd-run --user --scope -p MemoryMax=8G node --test app/components/nameCornerMark.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stripComments } from "../lib/testSource.ts";
import "../lib/testTsx.ts";

const { NameMark } = await import("./PlatformIcon.tsx");
const { PronounMark } = await import("./PronounMark.tsx");
const { NAME_CORNER } = await import("./nameCornerMark.ts");
const read = (p: string) => stripComments(readFileSync(new URL(p, import.meta.url), "utf8"));

/** The first svg's width/height, and the span around it. */
function marks(html: string) {
  const svg = /<svg[^>]*\bwidth="([^"]+)"[^>]*\bheight="([^"]+)"/.exec(html);
  const span = /^<span[^>]*style="([^"]*)"/.exec(html)?.[1] ?? "";
  return { w: svg?.[1], h: svg?.[2], style: span };
}

test("the message's Discord mark takes the pronoun symbol's size: the same em of the name, not 0.85em", () => {
  const discord = marks(renderToStaticMarkup(createElement(NameMark, { platform: "discord", corner: true })));
  const pronoun = marks(renderToStaticMarkup(createElement(PronounMark, { pronouns: "she/her" })));
  assert.equal(pronoun.w, NAME_CORNER.size, "vacuity: the pronoun reads the rule");
  assert.equal(discord.w, pronoun.w, "the Discord mark is not the pronoun's size");
  assert.equal(discord.h, pronoun.h);
});

test("raised and spaced as the pronoun is: the same lift above the baseline and the same gap from the name", () => {
  const discord = marks(renderToStaticMarkup(createElement(NameMark, { platform: "discord", corner: true }))).style;
  const pronoun = marks(renderToStaticMarkup(createElement(PronounMark, { pronouns: "he/him" }))).style;
  assert.match(pronoun, new RegExp(`vertical-align:${NAME_CORNER.lift}`), "vacuity: the pronoun's lift");
  // The Discord mark lifts by the same amount with relative positioning, so it is raised the same way
  // inline AND as a baseline item of a flex row (where vertical-align is ignored).
  assert.match(discord, new RegExp(`top:calc\\(-1 \\* ${NAME_CORNER.lift}\\)`), "not raised by the rule's lift");
  assert.match(discord, /position:relative/);
  assert.match(discord, /vertical-align:baseline/, "a vertical-align lift too would raise it twice inline");
  assert.match(discord, /align-self:baseline/, "in a flex row its baseline (the icon's bottom) must sit on the name's");
  for (const s of [discord, pronoun]) {
    assert.match(s, new RegExp(`margin-left:${NAME_CORNER.gap}`), "not the rule's gap");
    assert.match(s, /line-height:0/);
    assert.match(s, /filter:drop-shadow\(0 1px 1px rgba\(0,0,0,0\.55\)\)/, "not the rule's shadow");
  }
});

test("everywhere else the mark keeps its list form (member list, card, channel list, quotes)", () => {
  const plain = marks(renderToStaticMarkup(createElement(NameMark, { platform: "discord" })));
  assert.equal(plain.w, "0.85em");
});

test("the message surfaces use the corner form, with nothing between the name and the mark", () => {
  const row = read("./MatrixMessageRow.tsx");
  assert.match(row, /<span className="inline-flex min-w-0 items-baseline">\s*\{member \? \(/, "the row's name and mark are not one gapless group");
  assert.match(row, /\{fromDiscord && <NameMark platform="discord" fontSize="var\(--text-row-name\)" corner \/>\}\s*<\/span>/, "the row's mark is not the corner form");
  assert.match(read("./messageRowParts.tsx"), /\{a\.fromDiscord && <NameMark platform="discord" corner \/>\}/, "an emote line's mark");
  const forum = read("./forum/ForumMessage.tsx");
  assert.match(forum, /<span className="flex min-w-0 items-baseline">[\s\S]{0,400}<NickName name=\{label\} matrixId=\{personId\} \/>\s*<\/span>\s*\{fromDiscord && <NameMark platform="discord" corner \/>\}\s*<\/span>/, "a forum post's mark");
  // No surface states its own corner numbers: the clock and the pronoun read the one rule.
  for (const f of ["./PronounMark.tsx", "./SponsorClockBadge.tsx", "./PlatformIcon.tsx"]) {
    assert.doesNotMatch(read(f), /"0\.45em"|"0\.12em"/, `${f} restates the corner rule`);
  }
  assert.match(read("./SponsorClockBadge.tsx"), /verticalAlign: NAME_CORNER\.lift,\s*marginLeft: NAME_CORNER\.gap,/);
  assert.match(forum, /\}\s*$/, "vacuity anchor: ForumMessage.tsx read to its end");
});
