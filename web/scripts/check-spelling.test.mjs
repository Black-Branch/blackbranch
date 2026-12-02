// check-spelling — American spelling in every sentence a person reads (task 93).
// Run: node --test scripts/check-spelling.test.mjs
//
// One red run per class of word, one per road text takes to a person, one per thing that is NOT
// text (and must never be flagged), the allow-list's rules, and — at the END — the real run over
// the repository with its vacuity anchor.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG, scan, findWords, american, listAreaFiles, extractorFor } from "./check-spelling.mjs";

const WEB = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const REPO = join(WEB, "..");

test("every class of British spelling is caught, in a sentence", () => {
  const cases = {
    "-our": "Pick a colour", "-our plural": "Your favourite colours", "-ise": "Not recognised yet",
    "-isation": "Capitalisation is kept", "-yse": "We analyse the line", "-re": "The centre of the page",
    "-re 2": "Theatre mode", "-ce": "Read the licence", "-ce 2": "A defence of it", "doubled l": "Payment cancelled",
    "doubled l 2": "Travelling and labelled", "grey": "A grey dot", "-ogue": "The product catalogue",
    "-mme": "The programme", "judgement": "Use your judgement", "learnt": "You learnt it", "spelt": "Spelt out",
    "whilst": "Whilst it loads", "amongst": "Amongst friends", "practise": "Practise it", "enquiry": "An enquiry",
  };
  for (const [cls, sentence] of Object.entries(cases)) {
    const found = findWords(sentence);
    assert.equal(found.length >= 1, true, `${cls}: "${sentence}" was not caught`);
  }
  assert.equal(american("Colours"), "Colors");
  assert.equal(american("CANCELLED"), "CANCELED");
  assert.equal(american("licence"), "license");
  assert.equal(american("grey"), "gray");
  assert.equal(american("catalogue"), "catalog");
  assert.equal(american("whilst"), "while");
});

test("American spelling, and words both countries spell alike, are never caught", () => {
  assert.deepEqual(findWords("Pick a color, the center, canceled, license, gray, catalog, dialogue, dialog, towards, analysis, cancellation"), []);
});

test("a word inside a name is not a word: CSS, keys, routes, file names, query values", () => {
  for (const s of ["chat-colour-x", "colourKey", "/settings/colours", "licences.md", "--bg-colour", "shell_colour", "x.colour", "?error=cancelled&platform=kick", "a=colour"]) {
    assert.deepEqual(findWords(s), [], s);
  }
});

test("TSX: JSX text, a text attribute and a string are caught; names, comments and code are not", () => {
  const tsx = [
    'import x from "./colour-picker";',
    '// a comment about colour is not text',
    '/* nor is this behaviour */',
    'const KEY = "colours";',
    'const ENUM = "CANCELLED";',
    'const label = "Text colour";',
    'const o = { "Colour": 1, tab: "colours" };',
    'if (s === "cancelled") {}',
    'console.warn("the id was not normalised");',
    'log.info(`further failures are summarised`);',
    'q(`SELECT colour FROM site.roles WHERE status = \'cancelled\'`);',
    'q(`LOCK TABLE colour IN ROW EXCLUSIVE MODE`);',
    'export const C = () => <div className="text-colour" data-x="grey" aria-label="Behaviour">Your favourite</div>;',
    'export const D = () => <input placeholder="Pick a colour" title={"Grey dot"} />;',
  ].join("\n");
  const found = scan({ "web/app/x.tsx": tsx }, { ...CONFIG, allow: {} }).findings.map((f) => `${f.line}:${f.word}:${f.kind}`);
  assert.deepEqual(found, ["6:colour:string", "13:Behaviour:attr", "13:favourite:jsx", "14:colour:attr", "14:Grey:string"]);
});

test("Markdown: prose is caught; code, inline code and link targets are not", () => {
  const md = "# Licence\n\nSee [the page](licences.md) and `colour` here.\n\n```\ncolour=1\n```\nThe colour is grey.\n";
  const found = scan({ "docs/public/x.md": md }, { ...CONFIG, allow: {} }).findings.map((f) => `${f.line}:${f.word}`);
  assert.deepEqual(found, ["1:Licence", "8:colour", "8:grey"]);
});

test("shell: a sentence is caught; comments and variables are not", () => {
  const sh = '#!/bin/bash\n# the licence\nlicence=()\nlicence+=("x")\necho "${licence[@]}" $licence\ninfo "The licence is in the image"\n';
  const found = scan({ "install/x.sh": sh }, { ...CONFIG, allow: {} }).findings.map((f) => `${f.line}:${f.word}`);
  assert.deepEqual(found, ["6:licence"]);
  assert.equal(extractorFor("install/blackbranch") !== null, true, "the blackbranch command has no .sh name and must still be read");
});

test("the sign-in service's templates: only Black Branch's own lines ({#bb#}) are read", () => {
  const html = '<p>Your colour</p>\n<p>Pick a colour</p>{#bb#}\n{# a colour comment #}{#bb#}\n';
  const found = scan({ "install/matrix/mas-templates/pages/x.html": html }, { ...CONFIG, allow: {} }).findings.map((f) => `${f.line}:${f.word}`);
  assert.deepEqual(found, ["2:colour"]);
});

test("an overlay page: its text and its scripts' strings are caught, a stored value is not", () => {
  const html = "<html><body><h1>Colour</h1>\n<script>\nel.textContent = s === 'cancelled' ? 'Cancelled' : 'Final';\n</script></body></html>\n";
  const found = scan({ "stream-api/overlay-x.html": html }, { ...CONFIG, allow: {} }).findings.map((f) => `${f.line}:${f.word}`);
  assert.deepEqual(found, ["1:Colour", "3:Cancelled"]);
});

test("a Dockerfile: only the image description the registry shows", () => {
  const df = '# the licence\nRUN echo licence\nLABEL org.opencontainers.image.description="each under its own licence"\n';
  assert.deepEqual(scan({ "install/Dockerfile": df }, { ...CONFIG, allow: {} }).findings.map((f) => `${f.line}:${f.word}`), ["3:licence"]);
});

test("tests and fixtures are not product text", () => {
  assert.equal(extractorFor("web/app/lib/x.test.ts"), null);
  assert.equal(extractorFor("install/fixtures/community/feed.json"), null);
  assert.equal(extractorFor("stream-ingest/platforms/fixtures/youtube/a.html"), null);
});

test("the allow-list: an entry clears its file's word, and an entry that matches nothing is reported", () => {
  const files = { "web/app/a.ts": 'const a = "Pick a colour";', "web/app/b.ts": 'const b = "Pick a colour";' };
  const r = scan(files, { ...CONFIG, allow: { "web/app/a.ts#colour": "a reason", "web/app/b.ts#grey": "stale", "web/app/c.ts#grey": "a file this tree lacks" } });
  assert.deepEqual(r.findings.map((f) => f.path), ["web/app/b.ts"]);
  assert.deepEqual(r.staleAllow, ["web/app/b.ts#grey"], "a stale entry for a present file fails; one for an absent file (the cut has no owner folders) does not");
});

test("the configuration: every allow-list entry and every not-text path has a reason", () => {
  for (const [k, why] of Object.entries(CONFIG.allow)) {
    if (k === "//") continue;
    assert.match(k, /^[^#]+#[a-z]+$/i, `allow key "${k}" is file#word`);
    assert.ok(typeof why === "string" && why.length >= 12, `allow entry "${k}" has no reason`);
  }
  for (const re of CONFIG.notText) assert.ok((CONFIG.notTextWhy[re] ?? "").length >= 12, `notText "${re}" has no reason`);
  for (const [w, us] of Object.entries(CONFIG.words)) assert.ok(/^[a-z]+$/.test(w) && /^[a-z]+$/.test(us) && w !== us, `word ${w} → ${us}`);
});

test("a code turned into words at run time is caught: the gate cannot read a sentence a replace() makes", () => {
  // Task 113c: "Could not link account: cancelled." was `${code.replace(/_/g, " ")}`, invisible to every road above.
  const ts = [
    'const a = `Could not link account: ${code.replace(/_/g, " ")}.`;',
    'const b = reason.replaceAll("_", " ");',
    'const c = id.replace(/-/g, "+").replace(/_/g, "/");',
    'const d = s.replace(/_/g, "");',
    '// x.replace(/_/g, " ") in a comment is not code',
  ].join("\n");
  const r = scan({ "web/app/x.ts": ts }, { ...CONFIG, allow: {}, codeWords: {} });
  assert.deepEqual(r.findings.map((f) => `${f.line}:${f.kind}`), ["1:code", "2:code"]);
  // An exemption names its file AND the call's line (its text, trimmed): it clears that call only.
  const line1 = 'const a = `Could not link account: ${code.replace(/_/g, " ")}.`;';
  const ok = scan({ "web/app/x.ts": ts, "web/app/y.ts": "const n = 1;" }, { ...CONFIG, allow: {}, codeWords: { [`web/app/x.ts#${line1}`]: "a reason", "web/app/y.ts#const n = 1;": "stale" } });
  assert.deepEqual(ok.findings.map((f) => `${f.line}:${f.kind}`), ["2:code"], "a second call in an exempt file still fails");
  assert.deepEqual(ok.staleAllow, ["web/app/y.ts#const n = 1;"], "a codeWords entry that matches nothing is stale");
  const whole = scan({ "web/app/x.ts": ts }, { ...CONFIG, allow: {}, codeWords: { "web/app/x.ts": "a whole file" } });
  assert.deepEqual(whole.findings.map((f) => f.line), [1, 2], "a whole-file key exempts nothing");
  for (const [k, why] of Object.entries(CONFIG.codeWords ?? {})) {
    if (k === "//") continue;
    assert.match(k, /^[^#]+#.+$/, `codeWords key "${k}" is file#line`);
    assert.ok(typeof why === "string" && why.length >= 12, `codeWords "${k}" has no reason`);
  }
});

// ─── The real run, with its vacuity anchor (keep at the END of the file) ──────────────────────
test("ANCHOR: the real repository is clean, and the walk read every area and every road", () => {
  const files = Object.fromEntries(listAreaFiles(REPO).map((p) => [p, readFileSync(join(REPO, p), "utf8")]));
  const r = scan(files);
  assert.deepEqual(r.findings.map((f) => `${f.path}:${f.line} ${f.word}`), [], "British spelling in product text");
  assert.deepEqual(r.staleAllow, [], "allow-list entries that match nothing");
  // Every area this tree has is read (the public cut has no public-root/ and no .github/ of the
  // private repo's shape; the private repo has no .github/ISSUE_TEMPLATE of its own).
  for (const [area, n] of Object.entries(r.areas)) {
    if (!existsSync(join(REPO, area))) continue;
    assert.ok(n.files > 0 && n.segments > 0, `${area}: read ${n.files} files, ${n.segments} segments`);
  }
  for (const area of ["web/app", "stream-api", "stream-ingest", "install", "config", "docs/public"]) assert.ok(r.areas[area].files > 0, `${area} was not read`);
  assert.ok(r.areas["web/app"].files > 1000, `web/app: only ${r.areas["web/app"].files} files read`);
  for (const k of ["jsx", "attr", "string", "prose", "shell", "template", "label"]) assert.ok((r.kinds[k] ?? 0) > 0, `no "${k}" text read`);
  assert.ok(r.kinds.jsx > 1000 && r.kinds.string > 10000, `too little text read: ${JSON.stringify(r.kinds)}`);
  assert.ok(Object.keys(CONFIG.words).length > 2000, "the word list shrank");
  assert.ok(files["web/app/lib/settingsRegistry.ts"]?.includes("Text color"), "premise: the registry's labels are read");
});
