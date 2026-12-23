#!/usr/bin/env node
// check-chrome — the chrome module is the ONLY place tab / bar / window chrome
// is rendered. Without a rule, tab strips multiply in as many spellings.
//
// Rules 1–5, each a fixed token — never a heuristic, so it cannot false-positive
// (rule 6 is the one judged shape, and carries its allow-list for that reason):
//   1. role="tab" / role="tablist" outside app/components/chrome/.
//   2. an import of a FILE inside app/components/chrome/ (the index is the
//      door) — including the explicit `/index` path; only the bare
//      "@/app/components/chrome" specifier is allowed.
//   3. a FLOOR, in EXACTLY two places: `min-h-*` / `minHeight` / `min-height`
//      inside app/components/chrome/, and `min-height` inside any `[data-bar…]`
//      rule in app/globals.css. A bar is EXACTLY one of the two height tokens
//      tall, because a floor is not a height: a bar that asks for `min-h-9` can
//      be beaten by an unlayered `.collapse-row > * { min-height: 0 }` and
//      render 22px (see chrome.css's own header).
//      Rule 3 is the only rule that fires INSIDE the module — and, through the
//      globals.css half, the only one that reaches a CONSUMER's stylesheet.
//      `[data-bar…]` is that half's whole scope because `Bar` has no className
//      door: the hook is the only way a consumer can reach the bar's own box.
//      A consumer's own WRAPPER around a Bar is out of scope by design — a
//      wrapper's floor is the wrapper's box, never the bar's.
//      globals.css is admitted for rule 3 ONLY. Roles and imports are not CSS
//      shapes, and the retired-class guard for globals.css lives in
//      app/lib/chromeSkins.test.ts, per-class and with its own reasons; a
//      second owner here is how one copy goes stale while the other is fixed.
//   4. the underline-tab idiom (`border-b-2`) outside app/components/chrome/.
//   5. a RETIRED chrome class reappearing anywhere: chat-tabbar, chat-tab-btn,
//      composer-shell, meta-bar, mx-panel-header, collapse-row,
//      chat-folded-ctl, modal-overlay.
//   6. a HAND-WRITTEN BOX outside app/components/chrome/: a class string with a
//      corner and an edge or a fill that draws a card, a row, a box in a card or
//      a notice by hand (Card / Tile / Inset / Notice draw them). Not a fixed
//      token like 1–5, so it has an allow-list with a reason per entry
//      (scripts/card-shells.json) and, while the places move, a per-file count
//      that only goes down (scripts/card-shells.baseline.json). See "Rule 6".
//
// Comments are stripped before scanning (a symbol named in prose is not a call
// site), but NOT with one stripper: chrome.css goes through `stripCssComments`
// and everything else through `stripComments`.
// They are not interchangeable. stripComments ends with a pass that deletes
// any line starting with `--` — SQL comments living inside template literals —
// and in a stylesheet that is the shape of every custom-property declaration,
// so `--ind-x: 0px;` would vanish from this gate's view of chrome.css (and rule
// 5 would then hunt retired classes through the mutilated text). sourceText.mjs
// carries the same warning at the definition.
// globals.css goes through NEITHER: rule 3's `[data-bar…]` half is a brace
// matcher, so it tokenises comments itself and keeps the raw line numbers (see
// findBarHookFloors — `stripCssComments` collapses a multi-line comment to one
// space, which would shift every line under it by hundreds).
//
// Test files and node_modules are out of scope. The walk starts at app/ only —
// lib/ holds no UI, so it cannot render a tab, a bar or a window.
//
// Run: node scripts/check-chrome.mjs   (also runs as a build gate via check:all)

import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripComments, stripCssComments } from "../app/lib/sourceText.mjs";

const WEB = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const CHROME_DIR = "app/components/chrome/";
const OWNER_DIR = "app/(owner)/";
const GLOBALS_CSS = "app/globals.css";
const RETIRED = ["chat-tabbar", "chat-tab-btn", "composer-shell", "meta-bar", "mx-panel-header", "collapse-row", "chat-folded-ctl", "modal-overlay"];

const ROLE_RE = /role=["'](tablist|tab)["']/g;
const BORDER_B2_RE = /(?:^|[\s"'`])border-b-2(?:[\s"'`]|$)/;
const DIRECT_IMPORT_RE = /from\s+["'](?:@\/app\/components\/chrome\/|(?:\.\.?\/)+(?:app\/)?components\/chrome\/)([A-Za-z][\w-]*)["']/g;

function inScope(rel) {
  if (!rel.startsWith("app/")) return false;
  if (rel.includes("node_modules/")) return false;
  if (/\.test\.(ts|tsx|mjs)$/.test(rel)) return false;
  // Two stylesheets are in scope, both for rule 3 and for different halves of
  // it: chrome.css because the module's own heights are half CSS, and
  // globals.css because `[data-bar…]` is the only door a consumer has onto a
  // bar's box (see rule 3 — globals.css gets rule 3 and nothing else).
  return /\.(ts|tsx)$/.test(rel) || rel === `${CHROME_DIR}chrome.css` || rel === GLOBALS_CSS;
}

// Rules 1–5 and rule 6 read the same stripped text: strip each source once.
const strippedCache = new Map();
function stripped(raw) {
  let s = strippedCache.get(raw);
  if (s === undefined) strippedCache.set(raw, (s = stripComments(raw)));
  return s;
}

// A retired name may itself carry regex-special characters someday (it's a
// free-text list, not a fixed pattern) — escape it before it becomes one.
function escapeToken(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const BAR_HOOK = "[data-bar";
const FLOOR_DECL = "min-height";

/**
 * Rule 3's globals.css half: `min-height` inside any `[data-bar…]` rule.
 *
 * Brace-matched, not line-matched, and that is the whole point. A selector list
 * can sit lines above its declarations (`[data-bar="mx-header"],\n.pin-row {`),
 * and a consumer reaching for a mobile floor writes it inside a `@media` block,
 * where the enclosing prelude carries no hook at all. Both shapes are invisible
 * to a per-line regex.
 *
 * The walk keeps a STACK of preludes — everything since the last `{`, `}` or
 * `;` — and reports each `min-height` whose enclosing rules include one whose
 * selector carries `[data-bar`. Reporting per declaration rather than per rule
 * is what makes the finding land on the offending LINE, and it is also what
 * keeps a hook nested inside a hook from reporting the same line twice.
 *
 * It takes the RAW stylesheet and skips comments and strings ITSELF, rather
 * than being handed `stripCssComments` output like every line-based rule here.
 * Two reasons, and both bite:
 *   · LINE NUMBERS. `stripCssComments` replaces a comment with ONE SPACE, so a
 *     multi-line comment collapses and every line after it shifts. Pointed at
 *     globals.css — 1400 lines, comments in most of them — it would report a
 *     rule at line 708 that lives at 1383. A finding that names the wrong line
 *     sends a reader hunting through a file the gate has already read.
 *   · BRACE DEPTH. This is a brace matcher, so a `{` or `}` inside prose — or
 *     inside `content: "}"` — would corrupt the stack and silently move the
 *     scope of every rule after it. A parser that matches braces has to
 *     tokenise comments and strings whether or not anything stripped them.
 * Prose still cannot count as a rule: the comment is skipped, so its text
 * reaches neither a prelude nor a declaration.
 *
 * @param {string} rel  path, for the finding
 * @param {string} raw  the stylesheet as written — NOT comment-stripped
 */
function findBarHookFloors(rel, raw) {
  const out = [];
  // The enclosing rules' preludes, outermost first. ACCUMULATED rather than
  // sliced out of `raw`, so a comment can be dropped from the middle of a
  // selector without cutting the selector in two.
  const stack = [];
  let prelude = "";
  let line = 1;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "/" && raw[i + 1] === "*") {
      const end = raw.indexOf("*/", i + 2);
      const stop = end === -1 ? raw.length : end + 2;
      for (let j = i; j < stop; j++) if (raw[j] === "\n") line += 1;
      // A comment contributes NOTHING to the prelude — a selector quoted in a
      // note is prose, not a rule — but it must not TRUNCATE one either:
      // `[data-bar="x"] /* why */ { … }` is one rule, and dropping the text
      // before the comment would lose the hook and let the floor through.
      i = stop - 1;
      continue;
    }
    if (ch === "\n") { line += 1; prelude += " "; continue; }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < raw.length && raw[j] !== ch) {
        if (raw[j] === "\\") { if (raw[j + 1] === "\n") line += 1; j += 1; }
        else if (raw[j] === "\n") line += 1;
        j += 1;
      }
      prelude += raw.slice(i, j + 1);
      i = j;
      continue;
    }
    if (ch === "{") { stack.push(prelude); prelude = ""; continue; }
    if (ch === "}") { stack.pop(); prelude = ""; continue; }
    if (ch === ";") { prelude = ""; continue; }
    if (raw.startsWith(FLOOR_DECL, i)) {
      if (stack.some((p) => p.includes(BAR_HOOK))) {
        out.push({
          path: rel,
          line,
          message: `a floor (\`${FLOOR_DECL}\`) on a Bar consumer hook \`${BAR_HOOK}…]\` in globals.css — a Bar is exactly its token tall`,
        });
      }
      prelude += FLOOR_DECL;
      i += FLOOR_DECL.length - 1;
      continue;
    }
    prelude += ch;
  }
  return out;
}

/** files: { "<rel path>": "<source>" } → sorted findings "<path>:<line>: <reason>" */
export function findChromeViolations(files, { retired = RETIRED } = {}) {
  const found = [];
  for (const [rel, raw] of Object.entries(files)) {
    if (!inScope(rel)) continue;
    // globals.css is a CONSUMER's stylesheet: rule 3's `[data-bar…]` half, and
    // nothing else. Rules 1 and 2 have no CSS shape, and rule 5's guard for
    // this file already lives — per class, with its reasons — in
    // app/lib/chromeSkins.test.ts. It is handed the RAW text on purpose: the
    // brace matcher tokenises comments itself, which is the only way the line
    // it reports is the line a reader will find (see findBarHookFloors).
    if (rel === GLOBALS_CSS) {
      found.push(...findBarHookFloors(rel, raw));
      continue;
    }
    // CSS is stripped AS CSS. stripComments' final pass deletes any line
    // starting with `--`, which in a stylesheet is every custom-property
    // declaration (sourceText.mjs says so too) — pointed at chrome.css it
    // would silently delete `--ind-x: 0px;` and anything sharing that line.
    const src = /\.css$/.test(rel) ? stripCssComments(raw) : stripped(raw);
    const lines = src.split("\n");
    const inside = rel.startsWith(CHROME_DIR);
    lines.forEach((line, i) => {
      const n = i + 1;
      if (!inside) {
        for (const m of line.matchAll(ROLE_RE)) {
          found.push({
            path: rel,
            line: n,
            message: `role="${m[1]}" outside ${CHROME_DIR} — render Sections / Segmented / Chips / Rail from "@/app/components/chrome"`,
          });
        }
        if (BORDER_B2_RE.test(line)) {
          found.push({
            path: rel,
            line: n,
            message: 'the underline-tab idiom (`border-b-2`) — render Sections from "@/app/components/chrome"',
          });
        }
      }
      if (inside) {
        const isCss = /\.css$/.test(rel);
        if (isCss ? /min-height/.test(line) : /(?:^|[\s"'`])min-h-|minHeight/.test(line)) {
          found.push({
            path: rel,
            line: n,
            message: `a floor (\`${isCss ? "min-height" : "min-h-* / minHeight"}\`) inside ${CHROME_DIR} — a Bar is exactly its token tall`,
          });
        }
      }
      for (const m of line.matchAll(DIRECT_IMPORT_RE)) {
        if (inside) continue;
        found.push({
          path: rel,
          line: n,
          message: `imports ${CHROME_DIR}${m[1]} directly — import "@/app/components/chrome" (the index) instead`,
        });
      }
      for (const cls of retired) {
        const token = escapeToken(cls);
        if (new RegExp(`(?:^|[\\s"'\`])${token}(?:[\\s"'\`]|$)`).test(line)) {
          found.push({
            path: rel,
            line: n,
            message: `retired chrome class \`${cls}\` — its surface is a Bar / Window now`,
          });
        }
      }
    });
  }
  // Numeric by line within each file — a string sort would put line 10 before
  // line 2 (lexicographic: "1" < "2").
  found.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  return found.map((f) => `${f.path}:${f.line}: ${f.message}`);
}

// ── Rule 6: a hand-written box ─────────────────────────────────────────────
// A card, a row in a list, a box inside a card and a notice are drawn by Card, Tile, Inset and
// Notice (app/components/chrome). A class string that draws one by hand is a SHELL: a corner
// (`rounded`, `rounded-sm … -3xl`) with an edge (`border`, `border-<colour>`) or a fill
// (`bg-surface-N`, `bg-panel`, `bg-<colour>-N` …) in the same literal. Controls carry shells too
// (buttons, fields, chips, media); they are told apart by what only a control has:
//   · the element: a field, a chip or media (<input>, <textarea>, <select>, <label>, <span>,
//     <kbd>, <code>, <pre>, <img>, <video>, <svg>) is never a box; a <button>, <a> or <Link> is a
//     clickable box only when it is laid out as a block (`block`, `flex`, `grid`, `w-full`) and
//     sets no text size or weight of its own (a button sizes its words; a clickable card's words
//     are its content's);
//   · a control's own token: `rounded-full`, `inline-flex`/`inline-block`, a size (`h-N` with a
//     width, `size-N`), a field's state (`focus:`, `focus-visible:`, `focus-within:`,
//     `placeholder:`, `disabled:`), `select-all`.
// What is still caught and is not a box of the four kinds is on the allow-list
// (scripts/card-shells.json: "file#shell" → reason). A use of a class CONSTANT holding a shell
// (`className={card}`, `${card} space-y-2`, `frame.card`) is a place too, counted where it is used;
// a constant used only on controls (`btn`, `input`) is a control's, and so is its definition.
// While the places move, the count per file may only go down (scripts/card-shells.baseline.json,
// `--update` lowers it and never raises it; a file not listed holds none); once every place has
// moved the baseline is empty and the rule allows none.
const ROUND_RE = /^rounded(?:-(?:sm|md|lg|xl|2xl|3xl|\[[^\]]+\]))?$/;
const EDGE_RE = /^border(?:-(?:edge(?:-strong|-bright)?|raised|control|strong|accent|[a-z]+-\d{2,3}))?(?:\/\S+)?$/;
const FILL_RE = /^bg-(?:surface-\d|panel|raised|scrim|canvas|control|[a-z]+-\d{2,3}|\[[^\]]+\])(?:\/\S+)?$/;
const FIELD_TAG_RE = /^(?:input|textarea|select|label|span|kbd|code|pre|img|video|svg)$/;
const CLICK_TAG_RE = /^(?:button|a|Link)$/;
const BLOCK_RE = /^(?:block|flex|grid|w-full)$/;
const WORDS_RE = /^(?:text-(?:3xs|2xs|xs|sm|base|lg|xl)|font-(?:medium|semibold|bold))$/;
const CONTROL_TOKEN_RE = /^(?:rounded-full|inline-flex|inline-block|select-all|size-\S+|(?:focus|focus-visible|focus-within|placeholder|disabled):\S+)$/;

/** The base tokens of a class literal (variants such as `hover:` are not the resting box). */
const baseTokens = (s) => s.split(/\s+/).filter((t) => t && !t.includes(":"));

/** A literal's shell — its corner, edge and fill tokens in order — or null when it draws none. */
export function shellOf(literal) {
  const base = baseTokens(literal);
  const round = base.filter((t) => ROUND_RE.test(t));
  const paint = base.filter((t) => EDGE_RE.test(t) || FILL_RE.test(t));
  return round.length && paint.length ? [...round, ...paint].join(" ") : null;
}

function isControl(literal, tag) {
  const all = literal.split(/\s+/).filter(Boolean);
  if (all.some((t) => CONTROL_TOKEN_RE.test(t))) return true;
  const base = baseTokens(literal);
  if (base.some((t) => /^h-\d/.test(t)) && base.some((t) => /^w-(?:\d|full)/.test(t))) return true;
  if (!tag) return false;
  if (FIELD_TAG_RE.test(tag)) return true;
  return CLICK_TAG_RE.test(tag) && !(base.some((t) => BLOCK_RE.test(t)) && !base.some((t) => WORDS_RE.test(t)));
}
const isControlTag = (tag) => !!tag && (FIELD_TAG_RE.test(tag) || CLICK_TAG_RE.test(tag));

/** The string literals of a (comment-stripped) source: { text, at }. In a template each `${…}`
 *  part is replaced by the strings written inside it, so a shell split between the template and
 *  its branches (`rounded-lg ${ok ? "border-emerald-…" : "border-red-…"}`) reads as one, and
 *  `${card} space-y-2` reads as its own tokens. */
function literals(src) {
  const out = [];
  const re = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
  const inner = (part) => [...part.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'/g)].map((x) => x[1] ?? x[2]).join(" ");
  for (const m of src.matchAll(re)) out.push({ text: m[0].slice(1, -1).replace(/\$\{([^}]*)\}/g, (_, part) => ` ${inner(part)} `), at: m.index });
  return out;
}

/** The element a literal sits on: the last `<tag` before it with no `>` between (an arrow's `=>`
 *  is not a `>`). */
function tagBefore(src, at) {
  const before = src.slice(Math.max(0, at - 600), at).replace(/=>/g, "=~");
  const m = /<([A-Za-z][\w.]*)\b[^<>]*$/.exec(before);
  return m ? m[1] : null;
}

const lineAt = (src, at) => src.slice(0, at).split("\n").length;

/** The names a source defines as a shell: `const card = "<shell>"` or `card: "<shell>"`. */
function shellDefs(src) {
  const names = new Set();
  for (const m of src.matchAll(/(?:\bconst\s+(\w+)\s*=\s*|[{,]\s*(\w+)\s*:\s*)(["'`])((?:(?!\3)[^\\]|\\.)*)\3/g)) {
    const lit = m[4].replace(/\$\{[^}]*\}/g, " ");
    if (shellOf(lit) && !isControl(lit, null)) names.add(m[1] ?? m[2]);
  }
  return names;
}

/** files: { "<rel path>": "<source>" } → every hand-written box: { path, line, shell, how }.
 *  `how` is "literal" (the class string itself) or "use of <name>" (a shell constant in a className).
 *  The owner's folder is outside this rule, as it is outside the helper-text ratchet: it is not
 *  scanned, so neither list names it and a tree without it (the public cut) reads the same. */
export function findCardShells(files) {
  const scoped = Object.entries(files).filter(([rel]) => inScope(rel) && /\.(ts|tsx)$/.test(rel) && !rel.startsWith(CHROME_DIR) && !rel.startsWith(OWNER_DIR));
  const sources = scoped.map(([rel, raw]) => [rel, stripped(raw)]);
  const defined = new Map(sources.map(([rel, src]) => [rel, shellDefs(src)]));
  const names = new Set([...defined.values()].flatMap((s) => [...s]));
  const found = [];
  const uses = [];
  const defs = [];
  for (const [rel, src] of sources) {
    for (const { text, at } of literals(src)) {
      const shell = shellOf(text);
      if (!shell || isControl(text, tagBefore(src, at))) continue;
      const hit = { path: rel, line: lineAt(src, at), shell, how: "literal" };
      const def = /(?:\bconst\s+(\w+)\s*=\s*|[{,]\s*(\w+)\s*:\s*)$/.exec(src.slice(Math.max(0, at - 80), at));
      const name = def ? def[1] ?? def[2] : undefined;
      if (name && names.has(name)) defs.push({ name, hit });
      else found.push(hit);
    }
    // The constants this file can mean: the shells it defines and the ones it imports by that
    // name. Another file's `card` is not this file's `card` unless imported (a file's own
    // `const box = "…"` that draws no shell is its own); a member (`frame.card`, a prop object
    // passed down) is matched by its name.
    const own = new Set([...defined.get(rel), ...[...names].filter((n) =>
      !new RegExp(`\\bconst\\s+${n}\\s*=`).test(src) && new RegExp(`\\bimport\\s*\\{[^}]*\\b${n}\\b[^}]*\\}\\s*from`).test(src))]);
    const all = [...names].join("|"), mine = [...own].join("|");
    if (!all) continue;
    const used = new RegExp(`(?:^|[^\\w.-])(?:\\w+\\.(${all})${mine ? `|(${mine})` : ""})(?![\\w-])`, "g");
    for (const m of src.matchAll(/className=\{/g)) {
      // The className expression: from its `{` to the matching `}`.
      let depth = 0, end = m.index + m[0].length - 1;
      for (; end < src.length; end++) {
        if (src[end] === "{") depth++;
        else if (src[end] === "}" && --depth === 0) break;
      }
      // Names only: a template keeps its `${…}` parts, a plain string keeps nothing.
      const expr = src.slice(m.index + m[0].length, end)
        .replace(/`((?:[^`\\]|\\.)*)`/g, (_, body) => ` ${[...body.matchAll(/\$\{([^}]*)\}/g)].map((x) => x[1]).join(" ")} `)
        .replace(/(["'])(?:(?!\1)[^\\]|\\.)*\1/g, '""');
      for (const u of expr.matchAll(used)) {
        const name = u[1] ?? u[2];
        uses.push({ path: rel, line: lineAt(src, m.index), shell: name, how: `use of ${name}`, tag: tagBefore(src, m.index) });
      }
    }
  }
  // A constant is a box's when one of its uses is on a box element: a button-only or field-only
  // constant (`btn`, `input`) is a control's. Then every use counts, a clickable card's
  // <button className={card}> included.
  const boxNames = new Set(uses.filter((u) => !isControlTag(u.tag)).map((u) => u.shell));
  for (const u of uses) if (boxNames.has(u.shell)) found.push({ path: u.path, line: u.line, shell: u.shell, how: u.how });
  for (const { name, hit } of defs) if (boxNames.has(name)) found.push(hit);
  found.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  return found;
}

function* walk(dir) {
  for (const e of readdirSync(dir)) {
    if (e === "node_modules" || e === ".next" || e.startsWith(".")) continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

/**
 * Rule 6's verdict. hits: findCardShells' output; allow: { "file#shell": reason }; baseline:
 * { file: count } (a file not listed holds none).
 * → { findings: string[], next: the baseline `--update` writes (it only ever lowers) }.
 * A file over its count lists each of its boxes; a file under it fails until `--update` locks the
 * lower count in (slack in a baseline is room for the next hand-written box); an allow-list entry
 * that matches nothing fails too, so the list never outlives its places.
 */
export function judgeCardShells(hits, { allow = {}, baseline = {}, update = false } = {}) {
  const counted = {};
  const matched = new Set();
  for (const h of hits) {
    const key = `${h.path}#${h.shell}`;
    if (Object.hasOwn(allow, key)) { matched.add(key); continue; }
    (counted[h.path] ??= []).push(h);
  }
  const findings = [];
  const next = {};
  for (const file of [...new Set([...Object.keys(counted), ...Object.keys(baseline)])].sort()) {
    const n = counted[file]?.length ?? 0, b = baseline[file] ?? 0;
    if (n > b) {
      for (const h of counted[file]) {
        findings.push(`${h.path}:${h.line}: a hand-written box (\`${h.shell}\`) — draw it with Card / Tile / Inset / Notice from "@/app/components/chrome"${b ? ` (this file may hold ${b} while the moves run, it holds ${n})` : ""}`);
      }
    } else if (n < b && !update) {
      findings.push(`${file}: ${n} hand-written box(es), the baseline still allows ${b} — lock the lower count in: node scripts/check-chrome.mjs --update`);
    }
    if (b && Math.min(n, b)) next[file] = Math.min(n, b);
  }
  for (const key of Object.keys(allow)) {
    if (!matched.has(key)) findings.push(`scripts/card-shells.json: the allow-list entry "${key}" matches nothing — remove it`);
  }
  return { findings, next };
}

const CARD_ALLOW = "scripts/card-shells.json";
const CARD_BASELINE = "scripts/card-shells.baseline.json";
const BASELINE_NOTE = "check-chrome rule 6: hand-written boxes per file while they move to Card / Tile / Inset / Notice. Only goes down: node scripts/check-chrome.mjs --update";

function main() {
  const update = process.argv.includes("--update");
  const files = {};
  for (const p of walk(join(WEB, "app"))) {
    const rel = relative(WEB, p);
    if (inScope(rel)) files[rel] = readFileSync(p, "utf8");
  }
  const findings = findChromeViolations(files);
  const allow = JSON.parse(readFileSync(join(WEB, CARD_ALLOW), "utf8")).allow;
  let baseline;
  try {
    baseline = JSON.parse(readFileSync(join(WEB, CARD_BASELINE), "utf8")).counts;
  } catch {
    console.error(`check-chrome: ${CARD_BASELINE} is missing or does not parse (a merge conflict left in it?). Take either side, then run, from web/: node scripts/check-chrome.mjs --update`);
    process.exit(1);
  }
  const boxes = judgeCardShells(findCardShells(files), { allow, baseline, update });
  if (update) {
    writeFileSync(join(WEB, CARD_BASELINE), JSON.stringify({ _: BASELINE_NOTE, counts: boxes.next }, null, 2) + "\n");
    console.log(`check-chrome: ${CARD_BASELINE} — ${Object.values(boxes.next).reduce((a, b) => a + b, 0)} hand-written box(es) in ${Object.keys(boxes.next).length} file(s)`);
  }
  findings.push(...boxes.findings);
  if (findings.length) {
    console.error(`check-chrome: ${findings.length} violation(s)\n`);
    for (const f of findings) console.error("  " + f);
    console.error("\n  → tab chrome is rendered by app/components/chrome only; consumers pass { items, value, onChange, label }; a card, a row, a box in a card and a notice are Card, Tile, Inset and Notice.");
    process.exit(1);
  }
  console.log(`check-chrome: OK — ${Object.keys(files).length} files, chrome rendered only inside ${CHROME_DIR}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
