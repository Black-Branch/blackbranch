#!/usr/bin/env node
// check-helper-text — a RATCHET over explainer text in the product (task 101; k, 2026-11-20: "I wish
// we didn't have to go back every time we add a feature to say we don't need to have a paragraph of
// text everywhere on the site. no website does this, ever.").
//
// The rule it keeps (round8/COMMON.md "No explainer text in the product"): a control gets a short
// label and nothing else — no hint line, no helper paragraph, no "?" icon, no note on how a value is
// stored or synced, which device it applies to or what a server file does. Text beyond the label
// only where a person would otherwise lose something: a destructive or paid action's one-line
// consequence, an error that says what to do. Those are the allow-list's cases.
//
// WHAT IT COUNTS, per product file of web/app (parsed with the TypeScript compiler through
// check-spelling's extractor, so comments, imports, class names, keys, logs and SQL are never text):
//   · a SENTENCE: a piece of JSX text, a text attribute (placeholder, title, aria-description …) or a
//     string literal of at least four words that ends like a sentence (. ! ? …), or of six words or
//     more however it ends. A template literal is read WHOLE, each expression standing as one word,
//     so a sentence split by `${…}` every few words is still one sentence. Counted by what it SAYS,
//     never by the prop that carries it: renaming `hint` to `note` moves nothing.
//   · a "?" HELP MARK: JSX text that is a lone "?".
//   · a RENDERED DESCRIPTION, in a .tsx file: a read of `.description`, `.blurb` or `.hint` (or
//     `["description"]`) inside a JSX expression, however it is dotted on (`.trim()`, `?.slice(…)`;
//     only `.length` is a number), and a name bound to one (`const d = k.description`, a
//     destructured `{ hint }` prop) used inside a JSX expression — the ways a sentence written
//     elsewhere (the instance schema, a data table, a caller) reaches the page.
//
// THE RATCHET (in the style of tools/check-owner-literals.mjs) is kept PIECE BY PIECE: the baseline
// holds, per file, a short hash of each counted piece (its kind and its words). A piece whose hash
// the file's baseline does not hold is NEW and fails — so a sentence swapped for another in the same
// file fails though the count is equal. A file not in the baseline must have none. A piece GONE fails
// too until `--update` locks it in (a baseline above reality is slack the next change grows back
// into), and `--update` only removes hashes, never adds one. Rewording a piece that stays (an error)
// is a new piece: it goes in the allow-list with its reason.
//
// THE ALLOW-LIST (scripts/helper-text.json `allow`) is for the "stays" cases only. A key is a file
// (`app/legal/LegalDocument.tsx`: the whole file is reading text) or `<file>#<the sentence's first
// words>` (one sentence); each carries its reason. An entry that matches nothing fails.
//
// WHAT IT CANNOT SEE (said, not pretended): text that arrives from somewhere else under another
// name it cannot follow (a description passed through a function's return value or a second
// variable, a database value, a server's error message); a sentence of three words or fewer, or of
// four or five that ends without a stop; text joined at run time from separate short strings
// (`[a, b].join(" ")`); text in CSS `content`, an image or an SVG; the API routes' error sentences
// and the owner folder (out of scope); a long `aria-label` (a label a screen reader reads is a
// label); a hash it holds that is spent elsewhere in the same file (moving a sentence within a
// file); and whether a counted sentence is a "stays" — that judgment is the allow-list's reason.
//
// Run: node scripts/check-helper-text.mjs           (a build gate via check:all)
//      node scripts/check-helper-text.mjs --list    (every counted piece, by file, for a sweep)
//      node scripts/check-helper-text.mjs --update  (lower the baseline to what is there; never raises)

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { extractScript } from "./check-spelling.mjs";

const WEB = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const require = createRequire(join(WEB, "package.json"));
const ts = require("typescript");

const CONFIG_PATH = join(WEB, "scripts", "helper-text.json");
const BASELINE_PATH = join(WEB, "scripts", "helper-text.baseline.json");
export const CONFIG = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
/** The baseline file, read: `{ baseline }`, or `{ baseline: null, error }` when it does not parse
 *  (a merge left conflict marks in it). One file per line, so branches that touch different files
 *  change different lines (second review, item 6). */
export function parseBaseline(text) {
  try {
    const b = JSON.parse(text);
    if (!b || typeof b !== "object" || Array.isArray(b)) throw new Error("not an object");
    delete b["//"];
    return { baseline: b, error: null };
  } catch {
    return { baseline: null, error: "check-helper-text: scripts/helper-text.baseline.json does not parse (a merge conflict left in it?). Take either side of the conflict, then run, from web/:  node scripts/check-helper-text.mjs --update" };
  }
}
/** The baseline as written: one file per line, files sorted, each file's hashes sorted. */
export function formatBaseline(b) {
  // Code-point order, never the locale's: the file's bytes are the same on every machine.
  const files = Object.keys(b).filter((p) => p !== "//" && b[p].length).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  // A fixed last line: every file's line ends with a comma, so removing one never touches its neighbor.
  return `{\n${files.map((p) => ` ${JSON.stringify(p)}: ${JSON.stringify([...b[p]].sort())},\n`).join("")} "//": ${JSON.stringify(BASELINE_NOTE)}\n}\n`;
}
const BASELINE_NOTE = "one file per line, written by: node scripts/check-helper-text.mjs --update";
const READ = existsSync(BASELINE_PATH) ? parseBaseline(readFileSync(BASELINE_PATH, "utf8")) : { baseline: {}, error: null };
export const BASELINE = READ.baseline ?? {};

/** A word of a sentence: letters (an apostrophe inside), maybe closing punctuation. A class name, a
 *  key, a number or a path is not one. */
const WORD = /^[\p{L}][\p{L}’'-]*[.,;:!?…)”"]*$/u;
const STOP = /[.!?…][”")]*$/u;

/** Whether a piece of text reads as a sentence (see the header). */
export function isSentence(text) {
  const toks = text.trim().split(/\s+/).filter(Boolean);
  if (!toks.length) return false;
  const words = toks.filter((t) => WORD.test(t.replace(/^[(“"‘]+/u, "")) && !/^[a-z]+(-[a-z0-9]+)+$/.test(t));
  if (words.length / toks.length < 0.6) return false;
  return words.length >= 6 || (words.length >= 4 && STOP.test(text.trim()));
}

/** A product file of web/app: not a test, not an API route, not the owner's folder, not generated. */
export function inScope(path) {
  return /^app\/.*\.(ts|tsx)$/.test(path)
    && !/\.test\.|\.d\.ts$|\.generated\.|\/test-fixtures?\//.test(path)
    && !path.startsWith("app/api/") && !path.startsWith("app/(owner)/")
    && !/^app\/lib\/test[A-Z]/.test(path);
}

const DESC_FIELDS = new Set(["description", "blurb", "hint"]);
/** Attributes whose value is never text a person reads. */
const NOT_TEXT_ATTR = new Set(["className", "class", "style", "key", "id", "href", "src", "srcSet", "type", "name", "role", "rel", "target", "htmlFor", "method", "action", "as", "lang", "dir", "inputMode", "autoComplete", "pattern", "accept", "form", "slot", "media", "sizes", "fill", "stroke", "viewBox", "d", "xmlns", "transform", "variant", "tone", "size", "icon", "kind", "mode", "side", "align", "testId", "value", "defaultValue"]);
const norm = (s) => s.replace(/\s+/g, " ").trim();

/** A piece's hash: its kind and its words (spacing aside). Short: a baseline holds thousands. */
export const pieceHash = (kind, text) => createHash("sha256").update(`${kind}\0${norm(text)}`).digest("hex").slice(0, 12);

/** A read of a description field: `x.description` / `x["hint"]` (optional chains too). */
function descRead(node) {
  if (ts.isPropertyAccessExpression(node)) return DESC_FIELDS.has(node.name.text);
  if (ts.isElementAccessExpression(node)) return ts.isStringLiteral(node.argumentExpression) && DESC_FIELDS.has(node.argumentExpression.text);
  return false;
}
/** An expression that is (or wraps) a description read: `a.hint`, `a.hint ?? ""`, `a.hint.trim()`. */
function holdsDescRead(e) {
  for (let n = e; n;) {
    if (ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n) || ts.isAsExpression(n)) { n = n.expression; continue; }
    if (descRead(n)) return true;
    if (ts.isBinaryExpression(n)) return holdsDescRead(n.left) || holdsDescRead(n.right);
    if (ts.isConditionalExpression(n)) return holdsDescRead(n.whenTrue) || holdsDescRead(n.whenFalse);
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) { n = n.expression.expression; continue; }
    return false;
  }
  return false;
}
const inJsxExpression = (node) => {
  for (let p = node.parent; p && !ts.isSourceFile(p); p = p.parent) if (ts.isJsxExpression(p)) return true;
  return false;
};

/** One file's count: { count, items: [{ line, text, kind, hash }], used: Set<allow key> }. */
export function countFile(src, path, allow = {}) {
  const used = new Set();
  for (const [k, why] of Object.entries(allow)) {
    if (k !== "//" && (k === path || k.startsWith(`${path}#`)) && !(typeof why === "string" && why.trim())) throw new Error(`helper-text.json: ${k} has no reason`);
  }
  if (Object.hasOwn(allow, path)) { used.add(path); return { count: 0, items: [], used }; }
  const mine = Object.keys(allow).filter((k) => k.startsWith(`${path}#`)).map((k) => ({ k, start: norm(k.slice(path.length + 1)) }));
  const items = [];
  const add = (line, text, kind) => items.push({ line, text, kind, hash: pieceHash(kind, text) });
  const take = (line, raw, kind) => {
    const text = norm(raw);
    if (!isSentence(text)) return;
    const hit = mine.find((m) => text.startsWith(m.start));
    if (hit) { used.add(hit.k); return; }
    add(line, text, kind);
  };
  // JSX text and string literals through check-spelling's extractor; attributes below, by name. A
  // template's pieces are put back together, each expression standing as one word ("X").
  const templates = new Map();
  for (const s of extractScript(src, path)) {
    if (s.kind === "attr") continue;
    if (s.tpl === undefined) { take(s.line, s.text, "sentence"); continue; }
    const t = templates.get(s.tpl) ?? { line: s.line, parts: [] };
    t.parts.push(s.text);
    templates.set(s.tpl, t);
  }
  for (const t of templates.values()) take(t.line, t.parts.join(" X "), "sentence");
  const sf = ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  // Names bound to a description (a .tsx file): `const d = k.description`, `{ hint }`, `{ blurb: b }`.
  const aliases = new Set();
  if (path.endsWith(".tsx")) {
    const bind = (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && holdsDescRead(node.initializer)) aliases.add(node.name.text);
      else if (ts.isBindingElement(node) && ts.isIdentifier(node.name) && DESC_FIELDS.has((node.propertyName && ts.isIdentifier(node.propertyName) ? node.propertyName : node.name).text)) aliases.add(node.name.text);
      ts.forEachChild(node, bind);
    };
    bind(sf);
  }
  const visit = (node) => {
    // A "?" mark: an element whose only content is "?" (not the end of a question after an expression).
    if (ts.isJsxText(node) && norm(node.text) === "?" && ts.isJsxElement(node.parent)
      && node.parent.children.every((c) => c === node || (ts.isJsxText(c) && !c.text.trim()))) add(lineOf(node), "?", "help-mark");
    else if (ts.isJsxAttribute(node) && node.initializer && ts.isStringLiteral(node.initializer)) {
      const name = node.name.getText(sf);
      // A label a screen reader reads (aria-label …) is a label; aria-description is text read out
      // after it. data-*, class names and the rest are not text.
      if ((name === "aria-description" || !/^(aria-|data-)/.test(name)) && !NOT_TEXT_ATTR.has(name)) take(lineOf(node), node.initializer.text, "sentence");
    } else if (path.endsWith(".tsx") && descRead(node) && inJsxExpression(node)
      && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === "length")) {
      add(lineOf(node), node.getText(sf), "rendered-description");
    } else if (aliases.size && ts.isIdentifier(node) && aliases.has(node.text) && inJsxExpression(node)
      && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
      && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === "length")
      && !ts.isJsxAttribute(node.parent) && !ts.isPropertyAssignment(node.parent)) {
      add(lineOf(node), node.getText(sf), "rendered-description");
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { count: items.length, items, used };
}

/** Every product file, as git lists it (tracked + untracked-not-ignored). */
export function listFiles(root = WEB) {
  const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "app"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return [...new Set(out.split("\0").filter(Boolean))].filter((p) => inScope(p) && existsSync(join(root, p)));
}

/** Multiset difference: the hashes of `a` that `b` does not hold (as many times as `a` has more). */
function minus(a, b) {
  const left = new Map();
  for (const h of b) left.set(h, (left.get(h) ?? 0) + 1);
  const out = [];
  for (const h of a) { const n = left.get(h) ?? 0; if (n > 0) left.set(h, n - 1); else out.push(h); }
  return out;
}

/** The ratchet's verdict for `pieces` ({ file: hashes[] }) against `baseline` (the same shape).
 *  → { added: { file: hashes[] } (fails), gone: { file: count } (fails until --update), baseline }.
 *  With `update`, the baseline loses every hash no longer there and gains none. */
export function judge(pieces, baseline, { update = false, present = null } = {}) {
  const added = {};
  const gone = {};
  const next = {};
  /** Files of two or more baseline pieces, every one gone, with new ones: the shape a merge leaves. */
  const allChanged = new Set();
  for (const [p, hs] of Object.entries(pieces)) {
    const extra = minus(hs, baseline[p] ?? []);
    if (extra.length) added[p] = extra;
  }
  for (const [p, b] of Object.entries(baseline)) {
    // A file this tree does not have (the public cut leaves some out) is neither lower nor stale.
    if (present && !present.has(p)) { if (update) next[p] = b; continue; }
    const hs = pieces[p] ?? [];
    const lost = minus(b, hs);
    if (lost.length && !update) gone[p] = lost.length;
    // Two or more pieces, all changed: the shape a merge leaves when the wrong side of the baseline
    // was taken. A file of one piece that was edited is an ordinary edit, said as new text only.
    if (b.length >= 2 && lost.length === b.length && added[p]?.length) allChanged.add(p);
    if (update) { const kept = minus(b, lost); if (kept.length) next[p] = [...kept].sort(); }
  }
  return { added, gone, allChanged, baseline: next };
}

/** What a failed run says: new text (with the rule and the allow-list), and, apart, text gone (with
 *  the one command that locks it in — and nothing about the allow-list, which is not its fix). */
export function verdictLines({ added, gone, allChanged = new Set() }, textOf) {
  const out = [];
  for (const p of allChanged) {
    out.push(`check-helper-text: every counted piece of ${p} changed. After a merge, take either side of scripts/helper-text.baseline.json, then run, from web/:  node scripts/check-helper-text.mjs --update  (what is still listed after that is new text)`);
  }
  if (Object.keys(added).length) {
    out.push("check-helper-text: new explainer text in the product:");
    for (const [p, hs] of Object.entries(added)) for (const h of hs) out.push(`  ${textOf(p, h)}`);
    out.push("A control gets a short label and nothing else. If this text keeps a person from losing something",
      "(a destructive or paid action's one-line consequence, an error that says what to do), add it to",
      "web/scripts/helper-text.json `allow` with the reason. Otherwise fix the design, or put the sentence",
      "in the wiki. List every counted piece: node scripts/check-helper-text.mjs --list");
  }
  if (Object.keys(gone).length) {
    out.push("check-helper-text: explainer text was removed, and the baseline still holds it:");
    for (const [p, n] of Object.entries(gone)) out.push(`  ${p}: ${n} gone`);
    out.push("Lock it in, from web/:  node scripts/check-helper-text.mjs --update   (then commit scripts/helper-text.baseline.json)");
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const list = process.argv.includes("--list");
  const update = process.argv.includes("--update");
  const files = listFiles();
  const pieces = {};
  const textOf = new Map();
  const used = new Set();
  let total = 0, marks = 0, chars = 0;
  for (const p of files) {
    const r = countFile(readFileSync(join(WEB, p), "utf8"), p, CONFIG.allow);
    for (const u of r.used) used.add(u);
    if (r.count) { pieces[p] = r.items.map((i) => i.hash); total += r.count; }
    for (const i of r.items) { textOf.set(`${p}#${i.hash}`, `${p}:${i.line}  ${i.text.slice(0, 120)}`); chars += i.text.length; }
    marks += r.items.filter((i) => i.kind === "help-mark").length;
    if (list) for (const i of r.items) console.log(`${p}:${i.line}\t${i.kind}\t${i.text.slice(0, 160)}`);
  }
  if (list) process.exit(0);
  let failed = false;
  if (files.length < 500 || total < 100) { console.error(`check-helper-text: read ${files.length} files, ${total} counted — the walk is blind`); failed = true; }
  // An entry for a file this tree does not have (the public cut) is not stale.
  const present = new Set(files);
  const stale = Object.keys(CONFIG.allow).filter((k) => k !== "//" && !used.has(k) && present.has(k.split("#")[0]));
  if (stale.length) { failed = true; console.error("check-helper-text: allow-list entries that match nothing (remove them):"); for (const k of stale) console.error(`  ${k}`); }
  if (READ.error) { console.error(READ.error); process.exit(1); }
  const { added, gone, allChanged, baseline } = judge(pieces, BASELINE, { update, present });
  if (update) {
    writeFileSync(BASELINE_PATH, formatBaseline(baseline));
    console.log(`check-helper-text: baseline lowered to what is there (${Object.values(baseline).reduce((a, b) => a + b.length, 0)} in ${Object.keys(baseline).length} files)`);
  }
  const lines = verdictLines({ added, gone, allChanged }, (p, h) => textOf.get(`${p}#${h}`) ?? p);
  if (lines.length) { failed = true; for (const l of lines) console.error(l); }
  if (failed) process.exit(1);
  console.log(`check-helper-text: ok — ${total} counted, ${chars} characters (${marks} "?" marks) in ${Object.keys(pieces).length} of ${files.length} files, none new`);
}
