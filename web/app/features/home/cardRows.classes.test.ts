// Third review F5: every number Home counts for its own card (cardRows.ts ME_PARTS, ROW_FIXED /
// ROW_TEXT) is tied here to the classes that produce it. An edit to one of these classes fails this
// file first; then re-measure on the pair (look/102-parts-probe.mjs, and 102-look.mjs "scales",
// which fails loudly when a part's measured height differs from its count by more than 1 px) and
// write the new number in cardRows.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const card = read("app/components/ProfileCardBody.tsx");
const picker = read("app/components/PresenceStatusPicker.tsx");
const parts = read("app/components/profileCardParts.tsx");
const css = read("app/globals.css");
const rows = read("app/features/home/cardRows.ts");

test("the row unit: 26 px that never scale (p-3 twice + the border) + 20 px of text-sm line that scale (ROW_FIXED, ROW_TEXT)", () => {
  assert.match(css, /--home-row: calc\(1\.5rem \+ 2px \+ var\(--text-sm\) \* 1\.25 \/ 0\.875\);/);
  assert.match(rows, /export const ROW_FIXED = 26;/);
  assert.match(rows, /export const ROW_TEXT = 20;/);
});

test("each counted part, from its classes (cardRows.ts ME_PARTS)", () => {
  assert.match(rows, /head: \{ f: 105\.9, t: 49 \}, bio: \{ f: 4, t: 16 \},/);
  assert.match(rows, /stats: \{ f: 22, t: 33 \}, statsNoRead: \{ f: 14, t: 16\.5 \}, statsFolded: \{ f: 10, t: 17 \},/);
  assert.match(rows, /status: \{ f: 58, t: 47 \}, statusFolded: \{ f: 12, t: 15 \},/);
  assert.match(rows, /half: \{ f: 28, t: 16 \}, row: \{ f: 16, t: 16 \}, foot: \{ f: 16, t: 16\.5 \},/);
  // head: the banner's base on Home (min-h-18, it grows from there) + the name block on one line.
  assert.match(parts, /grow \? "min-h-18 flex-1" : "h-20"/);
  assert.match(card, /<div className="px-4 pt-2">/);
  assert.match(card, /home \? "flex-nowrap" : "flex-wrap"/, "the name and Edit profile on one line");
  assert.match(card, /<div ref=\{nameOver\} className="min-w-0 h-\[calc\(var\(--text-sm\)\*2\.3143\)\] flex items-center overflow-hidden whitespace-nowrap data-over:\[mask-image:linear-gradient\(to_right,#000_calc\(100%-1\.5rem\),transparent\)\]"><StyledName name=\{displayName\} color=\{nameColor\} style=\{style\} badges=\{ownBadges\} fit=\{1\} fitHeight \/><\/div>/, "the name line held at 32.4 px × the page size (text-sm × 2.3143), whatever the chat text size: the name zooms to fit it, and a long name with badges fades out");
  assert.match(card, /className=\{`text-2xs text-muted mt-0\.5\$\{home \? " truncate" : ""\}`\}/);
  // bio: mt-1 + one text-xs line.
  assert.match(card, /\{me\?\.bio && <p className=\{`text-xs text-body mt-1 break-words\$\{home \? " line-clamp-1" : ""\}`\}>/);
  // stats: pt-2.5 + the pills (one row, fading out) + the read line (pt-2, one text-xs leading-snug line).
  assert.match(card, /<div className="px-4 pt-2\.5 pr-9">\s*<div ref=\{pillsOver\} className="flex flex-nowrap gap-1\.5 overflow-hidden data-over:\[mask-image:linear-gradient\(to_right,#000_calc\(100%-2rem\),transparent\)\]">/, "the pills clip inside pr-9 (before the fold arrow), fading only when they do not all fit");
  assert.match(card, /\{read && <p className="px-4 pt-2 text-xs text-body-dim italic leading-snug line-clamp-1">/);
  assert.match(card, /<p className="px-4 pt-2\.5 text-2xs text-muted">Stats<\/p>/, "stats folded");
  // status: pt-3 + its label (or the save error IN its place) + two by two, one line each + the field.
  assert.match(picker, /<div className="px-2 pt-3">/);
  assert.match(picker, /\{twoByTwo && error\s*\? <p role="alert" className="px-3 pb-1 text-3xs text-red-400 truncate">\{error\}<\/p>\s*: <p className="px-3 pb-1 text-3xs uppercase tracking-wider text-muted">Status<\/p>\}/);
  assert.match(picker, /twoByTwo \? "grid grid-cols-2 gap-1 px-3"/);
  assert.match(picker, /rounded-full px-2\.5 py-1 text-xs transition-colors\$\{twoByTwo \? " min-w-0 whitespace-nowrap" : ""\}/);
  assert.match(picker, /\{twoByTwo \? <span className="min-w-0 truncate">\{o\.label\}<\/span> : o\.label\}/);
  assert.match(picker, /className="mt-2 mx-3 w-\[calc\(100%-1\.5rem\)\] rounded-lg border border-control bg-canvas px-3 py-1\.5 text-xs/);
  assert.match(rows, /export const FIELD_PHONE_LINE = 64 \/ 3;/);
  assert.match(read("app/globals.css"), /@media \(pointer: coarse\) and \(max-width: 1024px\) \{\s*:root \{ --field-text-min: 16px; \}/, "the phone's field floor the status field's line counts");
  assert.match(picker, /\{error && !twoByTwo && <p role="alert"/, "no error line of its own two by two");
  assert.match(card, /<p className="px-5 pt-3 text-3xs uppercase tracking-wider text-muted">Status<\/p>/, "status folded");
  // account: pt-3 + rows of py-2 + text-xs, each one line on Home.
  assert.match(card, /<OneLineRows\.Provider value=\{home\}><div className="px-2 pt-3" data-me-section="account">/);
  assert.match(card, /`w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-surface-1 text-xs text-secondary hover:text-strong transition-colors text-left\$\{oneLine \? " whitespace-nowrap overflow-hidden" : ""\}`/);
  // The Mod panel and Admin panel rows: drawn from the flags Home counts them from.
  assert.match(card, /\{\(sections \? sections\.mod : me\?\.isMod\) && \(/);
  assert.match(card, /\{\(sections \? sections\.admin : badges\.isAdmin\) && \(/);
  // foot: pt-1.5 + one text-2xs line + pb-0.5, and the card's pb-2.
  assert.match(card, /<p className="block px-3 pt-1\.5 pb-0\.5 text-center text-2xs text-muted">/);
  assert.match(card, /<div className=\{home \? "pb-2 flex-1 flex flex-col" : "pb-2"\}>/);
});

test("the sign-in card's parts, from their classes (cardRows.ts SIGN_IN_PARTS)", () => {
  const signIn = read("app/features/home/SignInColumn.tsx");
  assert.match(rows, /export const SIGN_IN_PARTS = \{ base: \{ f: 26 \+ 64 \+ 8 \+ 4 \+ 6 \+ 12, t: 40 \+ 20 \+ 16 \}, marks: \{ f: 6 \+ 4 \+ 16, t: 20 \} \} as const;/);
  assert.match(signIn, /className="block text-center rounded-md bg-surface-3 hover:bg-surface-5 text-strong font-semibold px-3 py-2"/, "the button: py-2 + its line (not page-sized)");
  assert.match(signIn, /<div className="flex-1 flex flex-col gap-3 pt-1">\s*<ul className="text-sm text-secondary flex flex-col gap-1\.5">/);
  assert.match(signIn, /<li className="line-clamp-2">End-to-end encrypted DMs and private channels<\/li>/);
  assert.match(signIn, /<span className="block truncate">Full cross-platform integration<\/span>\s*<span className="mt-1 flex flex-wrap items-center gap-2 text-strong">/);
  assert.match(signIn, /<li className="truncate">Fully customizable<\/li>/);
  assert.match(signIn, /<p className="mt-auto text-xs text-muted">/);
  assert.match(signIn, /\}\s*$/, "end anchor");
});

test("end anchors: each scanned file read to its end", () => {
  for (const [name, src] of [["ProfileCardBody", card], ["PresenceStatusPicker", picker], ["cardRows", rows]] as const) {
    assert.match(src, /\}\s*$/, name);
  }
});
