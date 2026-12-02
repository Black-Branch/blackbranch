#!/usr/bin/env node
// check-spelling — product text is written in American spelling (round 8, k's list item 9:
// "American spelling as the default"). A British spelling in a sentence a person reads fails.
//
// WHAT "A SENTENCE A PERSON READS" MEANS HERE. Text reaches a person by a few roads, and this gate
// reads each one the way that road carries it, never a raw grep (a raw grep would flag every
// `colour` identifier, CSS variable, stored key and comment — none of which a person reads):
//
//   · TypeScript / JavaScript (web pages and components, the settings registry, the e-mail and push
//     builders, the APIs' error sentences, the bot's fixed lines, config/'s shared labels): parsed
//     with the TypeScript compiler. What counts is JSX text, the string value of a JSX attribute
//     (except the attributes that are never text: className, href, key …), and every other string
//     or template literal. COMMENTS ARE NOT TEXT (the parser drops them). A string that is a whole
//     identifier (`colours`, `chat_colour`, `--bg-colour`, `cancelled`) is a key, a route or a
//     stored value, never a sentence, and is skipped; so is a module specifier.
//   · Markdown (docs/public, the repository's front pages): prose only — fenced and inline code,
//     link targets and HTML attributes are left out.
//   · The two host scripts and their helpers (install/install.sh, install/blackbranch, …): every
//     line that is not a comment. Shell has no identifiers in British spelling, so the word boundary
//     below is enough.
//   · The sign-in service's templates (install/matrix/mas-templates): ONLY the lines Black Branch
//     wrote, the ones ending in `{#bb#}`. Every other line is upstream's and stays as upstream
//     wrote it.
//
// A WORD IS A MATCH only as a whole word: a letter, digit, `_`, `-`, `.`, `/`, `$`, `#`, `@`, `:`,
// `=`, `&` or `?` touching it on the left, or a letter, digit, `_`, `-`, `/`, `=`, `&` or a `.`
// that starts a file extension on the right, makes it part of a name (`chat-colour`, `colourKey`,
// `/settings/colours`, `licences.md`, `?error=cancelled`), not a word.
//
// A CODE TURNED INTO WORDS (task 113c): a stored code shown with its underscores replaced by spaces
// (`code.replace(/_/g, " ")`, `replaceAll("_", " ")`) is a sentence no road above can read — the code
// is a name, so it is skipped ("Could not link account: cancelled." came this way). Every such call in a
// script fails, unless spelling.json `codeWords` names that one call — `<file>#<its line, trimmed>` — with
// the reason its codes can never hold a British word (a whole file is never exempt, so a new call in an
// exempt file still fails); the cure is a map from each code to its written sentence, which the gate reads.
//
// WHAT THE GATE CANNOT SEE (say it, do not pretend): a sentence built at run time from pieces that
// are each innocent; text that comes from the database or another system (a stored setting value,
// an upstream service's message, what the model writes); text inside an image; a British word it
// does not list (the list is SCOWL's en_GB-only forms of the words this product uses, see
// spelling.json); and a string that is a whole identifier but IS shown raw (a status printed as
// it is stored) — that one is a display bug to fix where it is shown.
//
// THE ALLOW-LIST (spelling.json `allow`, plus an owner folder's own spelling-allow.json) names a
// file and a word, each with a reason: code carried in a string, a model prompt, a log marker.
// An entry that matches nothing fails too — a stale exemption is slack.
//
// VACUITY ANCHOR: each area must yield files AND text segments, the TypeScript extractor must find
// JSX text and attributes, and the Markdown and shell extractors must find prose: a walk that reads
// nothing proves nothing.
//
// Run: node scripts/check-spelling.mjs        (a build gate via check:all)
//      node scripts/check-spelling.mjs --list (every finding with its line, for a sweep)

import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const WEB = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const REPO = join(WEB, "..");
const require = createRequire(join(WEB, "package.json"));
const ts = require("typescript");

export const CONFIG = JSON.parse(readFileSync(join(WEB, "scripts", "spelling.json"), "utf8"));

/** The owner folders (tools/literals.json is their one list). An owner keeps its own exemptions —
 *  its model prompts — in `<owner folder>/spelling-allow.json`, so the product's list names none of
 *  its files; a tree without owner folders (the public cut) has none. */
const OWNER_ROOTS = JSON.parse(readFileSync(join(REPO, "tools", "literals.json"), "utf8")).ownerRoots.paths;
for (const root of OWNER_ROOTS) {
  const f = join(REPO, root, "spelling-allow.json");
  if (!existsSync(f)) continue;
  for (const [k, why] of Object.entries(JSON.parse(readFileSync(f, "utf8")).allow ?? {})) {
    if (!k.startsWith(root)) throw new Error(`${root}spelling-allow.json may only exempt its own folder's files: ${k}`);
    CONFIG.allow[k] = why;
  }
}

/** JSX attributes whose value is never text a person reads. */
const NOT_TEXT_ATTR = new Set([
  "className", "class", "style", "key", "id", "href", "src", "srcSet", "type", "name", "role", "rel", "target",
  "htmlFor", "method", "action", "as", "lang", "dir", "inputMode", "autoComplete", "pattern", "accept",
  "form", "slot", "ref", "media", "sizes", "crossOrigin", "referrerPolicy", "sandbox", "allow", "fill",
  "stroke", "viewBox", "d", "xmlns", "transform", "variant", "tone", "size", "icon", "kind", "mode", "side",
  "align", "testId",
]);

/** A whole string that is a name, not a sentence: a key, a route, a stored value, a CSS var — one
 *  token that starts lower-case or carries a name's punctuation. A capitalised single word
 *  ("Colours") is a label, and is text. */
const IDENTIFIER = /^(?:[a-z0-9$][\w$.:/#@-]*|[A-Z][A-Z0-9_]*|[\w$.:/#@-]*[_.:/#@$][\w$.:/#@-]*|--[\w-]+)$/;

/** SQL is the database's language, not a sentence: its quoted values are stored values. */
const SQL = /\b(?:SELECT|INSERT INTO|UPDATE|DELETE FROM|ON CONFLICT|CREATE TABLE|ALTER TABLE|LOCK TABLE)\b/;

/** A call that writes to the log, not to a person: console.*, log.*, logger.*, or a log(…) helper.
 *  A log line is read in the journal by whoever runs the server, and some are grepped by tools;
 *  they are left as they are (see the header). */
const LOG_CALLEE = /^(?:console|log|logger|rlog|slog)\.\w+$|^(?:log|logOnce|warnOnce|rateLog|debugLog)$/;

/** Every finding of `words` in one text segment, as whole words (see the header). A word is a run
 *  of letters; it is looked up lower-cased, so "Colour", "COLOUR" and "colour" are one entry. */
export function findWords(text, words = CONFIG.words) {
  const out = [];
  for (const m of text.matchAll(/\p{L}+/gu)) {
    const at = m.index ?? 0;
    if (!Object.hasOwn(words, m[0].toLowerCase())) continue;
    const before = text[at - 1] ?? "", after = text[at + m[0].length] ?? "";
    if (/[\p{N}_\-./$#@:=&?]/u.test(before) || /[\p{N}_\-/=&]/u.test(after)) continue;
    if (after === "." && /[\p{L}\p{N}]/u.test(text[at + m[0].length + 1] ?? "")) continue; // licences.md
    out.push({ word: m[0], index: at });
  }
  return out;
}

/** True when this literal's position makes it a name rather than text. */
function isNameSlot(node) {
  const p = node.parent;
  if (!p) return false;
  if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isExternalModuleReference(p)) return true;
  if (ts.isImportTypeNode?.(p.parent) || ts.isLiteralTypeNode(p)) return true;
  if ((ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p)) && p.name === node) return true;
  if (ts.isElementAccessExpression(p) && p.argumentExpression === node) return true;
  if (ts.isCallExpression(p) && (p.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(p.expression) && p.expression.text === "require"))) return true;
  if (ts.isJsxAttribute(p)) return NOT_TEXT_ATTR.has(p.name.getText()) || p.name.getText().startsWith("data-");
  return false;
}

/** The literal is an argument (at any depth) of a log call in the same expression. */
function inLogCall(node) {
  for (let n = node.parent; n && !ts.isBlock(n) && !ts.isSourceFile(n) && !ts.isFunctionLike(n); n = n.parent) {
    if (ts.isCallExpression(n) && LOG_CALLEE.test(n.expression.getText())) return true;
  }
  return false;
}

/** The whole text of the template or string this literal belongs to (for the SQL test). */
function wholeLiteral(node) {
  const t = ts.isTemplateSpan(node.parent) ? node.parent.parent : ts.isTemplateExpression(node.parent) ? node.parent : node;
  return t.getText();
}

/**
 * The text segments of one TypeScript/JavaScript source: [{ line, text, kind }].
 * @param {string} text @param {string} path
 */
export function extractScript(text, path) {
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : path.endsWith(".jsx") ? ts.ScriptKind.JSX
    : /\.(m|c)?js$/.test(path) ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const out = [];
  const push = (node, value, k) => {
    if (!value || !/\p{L}/u.test(value)) return;
    if (k !== "jsx" && (inLogCall(node) || SQL.test(wholeLiteral(node)))) return;
    // `tpl`: a template's pieces share the start of their whole template, so a reader can put a
    // sentence split by expressions back together (check-helper-text does).
    const tpl = ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
      ? (ts.isTemplateSpan(node.parent) ? node.parent.parent : node.parent).getStart(sf) : undefined;
    out.push({ line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: value, kind: k, ...(tpl === undefined ? {} : { tpl }) });
  };
  const visit = (node) => {
    if (ts.isJsxText(node)) push(node, node.text, "jsx");
    else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      if (!isNameSlot(node) && !IDENTIFIER.test(node.text)) push(node, node.text, ts.isJsxAttribute(node.parent) ? "attr" : "string");
    } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      push(node, node.text, "string");
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Where a script turns a code into words by replacing its underscores with spaces: [{ line, text }],
 *  `text` the whole source line, trimmed (what a codeWords key names). */
export function findCodeAsWords(text, path) {
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : /\.(m|c)?jsx?$/.test(path) ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, kind);
  const out = [];
  const isUnderscore = (a) => (a && ts.isRegularExpressionLiteral(a) && /^\/_\+?\/g?$/.test(a.text))
    || (a && (ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) && a.text === "_");
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ["replace", "replaceAll"].includes(node.expression.name.text) && node.arguments.length === 2
      && isUnderscore(node.arguments[0]) && ts.isStringLiteralLike(node.arguments[1]) && /^\s+$/.test(node.arguments[1].text)) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
      out.push({ line: line + 1, text: (text.split("\n")[line] ?? "").trim() });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** Markdown prose: no fenced code, no inline code, no link targets, no HTML tags. */
export function extractMarkdown(text) {
  const out = [];
  let fence = false;
  text.split("\n").forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) { fence = !fence; return; }
    if (fence) return;
    const prose = raw
      .replace(/`[^`]*`/g, " ")
      .replace(/\]\([^)]*\)/g, "] ")
      .replace(/<[^>]+>/g, " ")
      .replace(/https?:\/\/\S+/g, " ");
    if (/\p{L}/u.test(prose)) out.push({ line: i + 1, text: prose, kind: "prose" });
  });
  return out;
}

/** Shell: every line that is not a comment (a `#` line, or the shebang), with the variables taken
 *  out (`$name`, `${name…}`, `name=`, `name+=`, `name[`): a variable is a name, not text. */
export function extractShell(text) {
  const out = [];
  text.split("\n").forEach((raw, i) => {
    if (/^\s*#/.test(raw)) return;
    const line = raw.replace(/\s#\s.*$/, "").replace(/\$\{?[A-Za-z_]\w*/g, " ").replace(/\b[A-Za-z_]\w*(?=\+?=|\[)/g, " ");
    if (/\p{L}/u.test(line)) out.push({ line: i + 1, text: line, kind: "shell" });
  });
  return out;
}

/** An HTML page (the stream overlays): its inline scripts read as scripts, the rest as tag-free text. */
export function extractHtml(text, path) {
  const out = [];
  const lineAt = (i) => text.slice(0, i).split("\n").length;
  let rest = text;
  for (const m of text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const base = lineAt((m.index ?? 0) + m[0].indexOf(m[1]));
    for (const s of extractScript(m[1], `${path}.js`)) out.push({ ...s, line: s.line + base - 1 });
    rest = rest.replace(m[0], m[0].replace(/[^\n]/g, " "));
  }
  rest.replace(/<style\b[\s\S]*?<\/style>/gi, (b) => b.replace(/[^\n]/g, " ")).split("\n").forEach((raw, i) => {
    const line = raw.replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " ");
    if (/\p{L}/u.test(line)) out.push({ line: i + 1, text: line, kind: "prose" });
  });
  return out;
}

/** A Dockerfile: only the image's description label, which the registry shows. */
export function extractDockerfile(text) {
  const out = [];
  text.split("\n").forEach((raw, i) => {
    const m = /image\.description="([^"]*)"/.exec(raw);
    if (m && m[1]) out.push({ line: i + 1, text: m[1], kind: "label" });
  });
  return out;
}

/** A MAS template: only Black Branch's own lines (ending in {#bb#}), minus template comments. */
export function extractBbTemplate(text) {
  const out = [];
  text.split("\n").forEach((raw, i) => {
    if (!raw.trimEnd().endsWith("{#bb#}")) return;
    const line = raw.replace(/\{#[\s\S]*?#\}/g, " ").replace(/\{%[\s\S]*?%\}/g, " ").replace(/\{\{[\s\S]*?\}\}/g, " ").replace(/<[^>]+>/g, " ");
    if (/\p{L}/u.test(line)) out.push({ line: i + 1, text: line, kind: "template" });
  });
  return out;
}

/** Which extractor reads `path`, or null when the file is not product text. */
export function extractorFor(path) {
  if (/\.test\.|\/test-fixtures?\/|\/fixtures\/|\/__tests__\//.test(path)) return null;
  if (path.startsWith("install/matrix/mas-templates/")) return /\.(html|txt)$/.test(path) ? extractBbTemplate : null;
  if (/\.(tsx?|jsx?|mjs|cjs)$/.test(path) && !path.endsWith(".d.ts")) return extractScript;
  if (/\.md$/.test(path)) return extractMarkdown;
  if (/\.html$/.test(path)) return extractHtml;
  if (/(^|\/)Dockerfile$/.test(path)) return extractDockerfile;
  if (/^(public-root\/)?\.github\/ISSUE_TEMPLATE\/.*\.ya?ml$/.test(path)) return extractShell;
  if (/\.sh$/.test(path) || CONFIG.shellFiles.includes(path)) return extractShell;
  return null;
}

/** Every file of the areas, as git lists them (tracked + untracked-not-ignored). */
export function listAreaFiles(root = REPO) {
  const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...Object.keys(CONFIG.areas)],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return [...new Set(out.split("\0").filter(Boolean))].filter((p) => existsSync(join(root, p)) && !CONFIG.notText.some((re) => new RegExp(re).test(p)));
}

/**
 * Scan `files` ({ path: text }). Returns findings, per-area counts and per-kind counts.
 * @param {Record<string,string>} files
 */
export function scan(files, cfg = CONFIG) {
  const findings = [];
  const areas = Object.fromEntries(Object.keys(cfg.areas).map((a) => [a, { files: 0, segments: 0 }]));
  const kinds = {};
  const allowUsed = new Set();
  const codeWordsUsed = new Set();
  for (const [path, text] of Object.entries(files)) {
    const ex = extractorFor(path);
    if (!ex) continue;
    const area = Object.keys(cfg.areas).find((a) => path === a || path.startsWith(a.endsWith("/") ? a : `${a}/`));
    const segs = ex(text, path).sort((a, b) => a.line - b.line);
    if (area) { areas[area].files++; areas[area].segments += segs.length; }
    for (const s of segs) {
      kinds[s.kind] = (kinds[s.kind] ?? 0) + 1;
      for (const f of findWords(s.text, cfg.words)) {
        const allowed = Object.keys(cfg.allow).find((k) => {
          const [file, word] = k.split("#");
          return (file === path || (file.endsWith("/") && path.startsWith(file))) && word.toLowerCase() === f.word.toLowerCase();
        });
        if (allowed) { allowUsed.add(allowed); continue; }
        findings.push({ path, line: s.line, word: f.word, kind: s.kind, text: s.text.trim().slice(0, 160) });
      }
    }
    if (ex === extractScript) {
      for (const c of findCodeAsWords(text, path)) {
        const key = `${path}#${c.text}`;
        if (Object.hasOwn(cfg.codeWords ?? {}, key)) codeWordsUsed.add(key);
        else findings.push({ path, line: c.line, word: "code-as-words", kind: "code", text: c.text.slice(0, 160) });
      }
    }
  }
  // An entry for a file this tree does not have (the public cut has no owner folders) is not stale.
  const staleAllow = Object.keys(cfg.allow).filter((k) => k !== "//" && !allowUsed.has(k)
    && Object.keys(files).some((p) => { const f = k.split("#")[0]; return p === f || (f.endsWith("/") && p.startsWith(f)); }));
  for (const k of Object.keys(cfg.codeWords ?? {})) if (k !== "//" && !codeWordsUsed.has(k) && Object.hasOwn(files, k.split("#")[0])) staleAllow.push(k);
  return { findings, areas, kinds, staleAllow };
}

/** The American word for a finding, keeping its capitals. */
export function american(word, words = CONFIG.words) {
  const us = words[word.toLowerCase()];
  if (!us) return undefined;
  if (word === word.toUpperCase()) return us.toUpperCase();
  if (word[0] === word[0].toUpperCase()) return us[0].toUpperCase() + us.slice(1);
  return us;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const list = process.argv.includes("--list");
  const files = Object.fromEntries(listAreaFiles().map((p) => [p, readFileSync(join(REPO, p), "utf8")]));
  const { findings, areas, kinds, staleAllow } = scan(files);
  if (list) {
    for (const f of findings) console.log(`${f.path}:${f.line}\t${f.word}\t${f.kind}\t${f.text}`);
    process.exit(0);
  }
  let failed = false;
  for (const [a, n] of Object.entries(areas)) {
    // An area this tree does not have is skipped, said (the public cut has public-root's files at its
    // root); web/app always exists, since this gate lives in web.
    if (!existsSync(join(REPO, a))) { console.log(`check-spelling: ${a} is not in this tree — nothing to read there`); continue; }
    if (!n.files || !n.segments) { console.error(`check-spelling: read ${n.files} file(s), ${n.segments} text segment(s) in ${a} — the walk is blind`); failed = true; }
  }
  for (const k of ["jsx", "attr", "string", "prose", "shell", "template", "label"]) {
    if (!kinds[k]) { console.error(`check-spelling: found no "${k}" text at all — that extractor is blind`); failed = true; }
  }
  if (staleAllow.length) {
    failed = true;
    console.error("check-spelling: allow-list entries that match nothing (remove them):");
    for (const k of staleAllow) console.error(`  ${k}`);
  }
  if (findings.length) {
    failed = true;
    console.error(`check-spelling: ${findings.length} finding(s) in text a person reads — product text is American:`);
    for (const f of findings) {
      console.error(f.kind === "code"
        ? `  ${f.path}:${f.line}  a code turned into words: give each code its written sentence in a map (or name the call, file#line, in spelling.json codeWords, with why its codes hold no British word)`
        : `  ${f.path}:${f.line}  ${f.word} → ${american(f.word)}`);
    }
    console.error("A key, a stored value or a file name is not text: if this IS one, it should not reach this gate —");
    console.error("say so in web/scripts/spelling.json `allow` (file#word) with the reason.");
  }
  if (failed) process.exit(1);
  const total = Object.values(areas).reduce((a, n) => a + n.files, 0);
  const segs = Object.values(areas).reduce((a, n) => a + n.segments, 0);
  console.log(`check-spelling: ok — 0 British spellings in ${segs} text segments of ${total} files (${Object.keys(CONFIG.words).length} words)`);
}
