// check-helper-text — the ratchet over explainer text in the product (task 101).
// Run: node --test scripts/check-helper-text.test.mjs
//
// Every test BREAKS THE TEXT, never a symbol: it adds a sentence, a "?" or a rendered description
// to a file's source and shows the count rise, renames the prop it rides on and shows the count
// unchanged, and shows what is NOT helper text (labels, class names, keys, logs) counts nothing.
// At the END: the real run over web/app, with its vacuity anchor.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { countFile, judge, inScope, isSentence, CONFIG, listFiles, BASELINE, pieceHash, verdictLines, formatBaseline, parseBaseline } from "./check-helper-text.mjs";

const WEB = join(fileURLToPath(new URL(".", import.meta.url)), "..");

const tsx = (body) => `export function X() { return (${body}); }\n`;
const n = (src, path = "app/features/x/X.tsx") => countFile(src, path).count;

test("a hint line in JSX counts; the same line as a prop, under any prop name, counts the same", () => {
  const base = n(tsx(`<div><span>Name</span></div>`));
  assert.equal(base, 0);
  assert.equal(n(tsx(`<div><span>Name</span><p>Kept on this device only, never on the server.</p></div>`)), 1);
  // Renaming the prop that carries it walks past nothing: the sentence is what is counted.
  for (const prop of ["hint", "help", "note", "caption", "subtitle", "whatever"]) {
    assert.equal(n(tsx(`<Row name="Size" ${prop}="Only on screens narrower than 608 px." />`)), 1, prop);
    assert.equal(n(`export const S = [{ title: "Tabs", ${prop}: "Drag a tab to move it, or right-click it for more." }];\n`, "app/lib/menu.ts"), 1, prop);
  }
});

test("SQL is never text: a statement a database reads, LOCK TABLE among them (task 113a)", () => {
  assert.equal(n(`export const L = \`LOCK TABLE site.forum_mirror_jobs IN ROW EXCLUSIVE MODE\`;\n`, "app/lib/x.ts"), 0);
  assert.equal(n(`export const U = \`UPDATE site.forum_mirror_jobs SET state = state WHERE false\`;\n`, "app/lib/x.ts"), 0);
  // Vacuity: the same words as a plain string are a sentence.
  assert.equal(n(`export const T = "Lock the table in row exclusive mode now.";\n`, "app/lib/x.ts"), 1);
});

test("a sentence: four words ending like one, or six words whatever the end", () => {
  assert.equal(isSentence("Kept on this device."), true);
  assert.equal(isSentence("These links are for chat"), false); // five words, no end
  assert.equal(isSentence("These links are for chat, not for sign-in"), true); // six+ words
  assert.equal(isSentence("Show income"), false);
  assert.equal(isSentence("Dim the chat behind"), false);
  assert.equal(isSentence("Couldn't load the stream."), true);
});

test("a \"?\" help mark counts, and so does rendering a description field", () => {
  assert.equal(n(tsx(`<button aria-label="About it">?</button>`)), 1);
  assert.equal(n(tsx(`<span aria-hidden="true" className="rounded-full border">?</span>`)), 1);
  assert.equal(n(tsx(`<p>Match on {peer}?</p>`)), 0, "a question ending after an expression is not a mark");
  assert.equal(n(tsx(`<p>{k.description}</p>`)), 1);
  assert.equal(n(tsx(`<p>{group.blurb}</p>`)), 1);
  assert.equal(n(tsx(`<p>{section.hint}</p>`)), 1);
});

test("what is not helper text counts nothing: labels, class names, keys, imports, logs, comments, aria labels", () => {
  const src = `import { a } from "./some/long/module/path/name/here";
// A comment that reads like a sentence and is long enough to be one.
export function X() {
  console.log("a log line that a person never reads on the page at all.");
  const key = "settings.some.stored.key.value";
  return (<div className="flex min-w-0 items-center gap-2 text-xs text-secondary hover:text-body" aria-label="Copy the link to the card here">
    <span>Show income</span><label>Name color</label>
  </div>);
}
`;
  assert.equal(n(src), 0);
});

test("scope: product files only — no tests, no API routes, no owner folder, no generated files", () => {
  assert.equal(inScope("app/features/instance/KeyCards.tsx"), true);
  assert.equal(inScope("app/lib/settingsMenu.ts"), true);
  assert.equal(inScope("app/features/instance/keyCards.render.test.ts"), false);
  assert.equal(inScope("app/api/admin/instance/route.ts"), false);
  assert.equal(inScope("app/(owner)/_plugin/x.tsx"), false);
  assert.equal(inScope("app/lib/instanceSchema.generated.mjs"), false);
});

const h = (t) => pieceHash("sentence", t);
test("the ratchet, piece by piece: new fails, a new file with any fails, gone fails until locked in, the same passes", () => {
  const base = { "app/a.tsx": [h("One sentence here, kept."), h("Another sentence here, kept.")] };
  assert.deepEqual(judge({ "app/a.tsx": [...base["app/a.tsx"]].reverse() }, base).added, {}, "order is not a change");
  assert.deepEqual(judge({ "app/a.tsx": [...base["app/a.tsx"]] }, base).gone, {});
  const up = judge({ "app/a.tsx": [...base["app/a.tsx"], h("A third sentence, new here.")] }, base);
  assert.deepEqual(up.added, { "app/a.tsx": [h("A third sentence, new here.")] });
  assert.deepEqual(judge({ "app/a.tsx": base["app/a.tsx"], "app/new.tsx": [h("Anything at all, new.")] }, base).added, { "app/new.tsx": [h("Anything at all, new.")] });
  assert.deepEqual(judge({ "app/a.tsx": [base["app/a.tsx"][0]] }, base).gone, { "app/a.tsx": 1 });
  // --update only ever removes: what is gone leaves, what is new never enters.
  assert.deepEqual(judge({ "app/a.tsx": [base["app/a.tsx"][0], h("Sneaked in on update.")] }, base, { update: true }).baseline, { "app/a.tsx": [base["app/a.tsx"][0]] });
  assert.deepEqual(judge({}, base, { update: true }).baseline, {});
  // The same sentence twice is two pieces.
  assert.deepEqual(judge({ "app/a.tsx": [...base["app/a.tsx"], base["app/a.tsx"][0]] }, base).added, { "app/a.tsx": [base["app/a.tsx"][0]] });
  // A tree without the file (the public cut): neither gone nor stale, and kept on --update.
  assert.deepEqual(judge({}, base, { present: new Set() }).gone, {});
  assert.deepEqual(judge({}, base, { present: new Set(), update: true }).baseline, base);
  assert.deepEqual(judge({}, base, { present: new Set(["app/a.tsx"]) }).gone, { "app/a.tsx": 2 });
});

test("a sentence swapped for another in the same file fails, though the count is the same (review F)", () => {
  const path = "app/features/x/X.tsx";
  const before = countFile(tsx(`<div><p>Deleting it removes every message you sent.</p></div>`), path);
  const after = countFile(tsx(`<div><p>Kept on this device only, never on the server.</p></div>`), path);
  assert.equal(before.count, after.count, "premise: one piece each");
  const r = judge({ [path]: after.items.map((i) => i.hash) }, { [path]: before.items.map((i) => i.hash) });
  assert.equal(r.added[path]?.length, 1, "the new sentence is new");
  assert.equal(r.gone[path], 1, "and the old one is gone");
});

test("what a failed run says: new text gets the rule; text gone gets the exact command and nothing about the allow-list", () => {
  const lines = verdictLines({ added: {}, gone: { "app/a.tsx": 2 } }, () => "");
  const all = lines.join("\n");
  assert.match(all, /node scripts\/check-helper-text\.mjs --update/);
  assert.match(all, /from web\//);
  assert.doesNotMatch(all, /allow|helper-text\.json|fix the design/i, "removing text is never fixed by allow-listing it");
  const up = verdictLines({ added: { "app/a.tsx": ["abc"] }, gone: {} }, () => "app/a.tsx:3  The new sentence.").join("\n");
  assert.match(up, /app\/a\.tsx:3 {2}The new sentence\./, "the new text is shown");
  assert.match(up, /allow/);
  assert.doesNotMatch(up, /--update/, "a new sentence is never locked in with --update");
});

// Second review, item 6: branches merge in parallel; the baseline must not conflict when they touch
// different files, and a conflict-shaped state must say the one command that resolves it.
test("the baseline is written one file per line, keys sorted, and reads back the same", () => {
  const b = { "app/z.tsx": [h("Zed sentence here, kept."), h("Another zed one, kept.")], "app/a.tsx": [h("One sentence here, kept.")] };
  const text = formatBaseline(b);
  const lines = text.trimEnd().split("\n");
  assert.equal(lines[0], "{");
  assert.equal(lines.at(-1), "}");
  assert.equal(lines.length, 5, "one line per file between the braces, and the fixed last line");
  assert.match(lines[1], /^ "app\/a\.tsx": \["[0-9a-f]{12}"\],$/, "sorted: a before z");
  assert.match(lines[2], /^ "app\/z\.tsx": \["[0-9a-f]{12}","[0-9a-f]{12}"\],$/, "every file's line ends with a comma");
  assert.match(lines[3], /^ "\/\/": /, "the fixed last line");
  assert.deepEqual(parseBaseline(text).baseline, { "app/a.tsx": [...b["app/a.tsx"]].sort(), "app/z.tsx": [...b["app/z.tsx"]].sort() });
  // Two branches that each change a different file change different lines.
  const one = formatBaseline({ ...b, "app/a.tsx": [] }).split("\n");
  const two = formatBaseline({ ...b, "app/z.tsx": [b["app/z.tsx"][0]] }).split("\n");
  const base = text.split("\n");
  // The lines each branch removed or added (a line diff, as git sees it).
  const changed = (x) => [...base.filter((l) => !x.includes(l)), ...x.filter((l) => !base.includes(l))];
  assert.ok(changed(one).length > 0 && changed(two).length > 0, "premise: both changed something");
  assert.equal(changed(one).filter((l) => changed(two).includes(l)).length, 0, "no line changed by both");
  // The real file is in this shape.
  const real = readFileSync(join(WEB, "scripts", "helper-text.baseline.json"), "utf8");
  assert.equal(real, formatBaseline(BASELINE), "the committed baseline is written by formatBaseline");
});

// Third review, nits: the bytes are the same on every machine (code-point order, never the locale's),
// and the merge-shaped message fires only for a file of two or more pieces that all changed.
test("formatBaseline: a fixed input gives exactly this text, sorted by code point", () => {
  const out = formatBaseline({ "app/b.tsx": ["bbbbbbbbbbbb", "aaaaaaaaaaaa"], "app/B.tsx": ["cccccccccccc"], "app/(main)/x.tsx": ["dddddddddddd"], "app/empty.tsx": [] });
  assert.equal(out, '{\n "app/(main)/x.tsx": ["dddddddddddd"],\n "app/B.tsx": ["cccccccccccc"],\n "app/b.tsx": ["aaaaaaaaaaaa","bbbbbbbbbbbb"],\n "//": "one file per line, written by: node scripts/check-helper-text.mjs --update"\n}\n');
});

test("the merge-shaped message: two or more pieces all changed fires it; a one-piece file edited normally does not", () => {
  const one = { "app/a.tsx": [h("The only sentence here, old.")] };
  const v1 = judge({ "app/a.tsx": [h("The only sentence here, new.")] }, one);
  assert.equal(v1.allChanged.size, 0, "1 of 1 changed is an ordinary edit");
  assert.doesNotMatch(verdictLines(v1, () => "x").join("\n"), /After a merge/);
  const two = { "app/a.tsx": [h("Old one here, gone now."), h("Old two here, gone now.")] };
  assert.deepEqual([...judge({ "app/a.tsx": [h("New one here, all new.")] }, two).allChanged], ["app/a.tsx"]);
});

test("a baseline left with a merge conflict, or a file whose every piece changed: the one command to run", () => {
  const broken = parseBaseline('{\n<<<<<<< HEAD\n "app/a.tsx": ["aaaaaaaaaaaa"]\n=======\n "app/a.tsx": []\n>>>>>>> task-102\n}\n');
  assert.equal(broken.baseline, null);
  const msg = broken.error;
  assert.match(msg, /take either side/i);
  assert.match(msg, /node scripts\/check-helper-text\.mjs --update/);
  const base = { "app/a.tsx": [h("Old one here, gone now."), h("Old two here, gone now.")] };
  const v = judge({ "app/a.tsx": [h("New one here, all new.")] }, base);
  assert.deepEqual([...v.allChanged], ["app/a.tsx"]);
  const lines = verdictLines(v, () => "app/a.tsx:1  New one here, all new.").join("\n");
  assert.match(lines, /every counted piece of app\/a\.tsx changed/);
  assert.match(lines, /take either side of scripts\/helper-text\.baseline\.json/);
  assert.equal(judge({ "app/a.tsx": [...base["app/a.tsx"], h("A third, new.")] }, base).allChanged.size, 0, "one new piece is not that state");
});

test("the cheap holes are closed: aria-description, a title in braces, a dotted or renamed description, a split sentence (review F)", () => {
  assert.equal(n(tsx(`<button aria-description="Opens the list of every forum on this site.">Forum</button>`)), 1, "aria-description is read out as text");
  assert.equal(n(tsx(`<button aria-label="Open">Forum</button>`)), 0, "a short aria-label is a label");
  assert.equal(n(tsx(`<span title={"Kept on this device only, never on the server."}>x</span>`)), 1, "a title in braces");
  assert.equal(n(tsx(`<span title="Kept on this device only, never on the server.">x</span>`)), 1, "a title");
  assert.equal(n(tsx(`<p>{k.description.trim()}</p>`)), 1, "dotted on");
  assert.equal(n(tsx(`<p>{k.hint?.slice(0, 80)}</p>`)), 1, "an optional chain");
  assert.equal(n(tsx(`<p>{k["blurb"]}</p>`)), 1, "an element access");
  assert.equal(n(tsx(`<p>{k.description.length}</p>`)), 0, "a length is a number");
  assert.equal(n(`export function X({ k }) { const d = k.description ?? ""; return (<p>{d}</p>); }\n`), 1, "renamed through a const");
  assert.equal(n(`export function X({ hint }) { return (<p>{hint}</p>); }\n`), 1, "a destructured prop");
  assert.equal(n(`export function X({ k }) { const { blurb: b } = k; return (<p>{b}</p>); }\n`), 1, "destructured and renamed");
  assert.equal(n(`export function X({ hint }) { return (<Row hint={hint} />); }\n`), 1, "passed on to the page");
  // A sentence split by expressions every few words is one sentence.
  assert.equal(n("export const S = (a, b) => `Kept on ${a} only, ${b} never on the server.`;\n", "app/lib/x.ts"), 1);
  assert.equal(n("export const C = (a) => `flex ${a} text-xs`;\n", "app/lib/x.ts"), 0, "a class list is not one");
});

test("the allow-list: an entry needs a reason, covers only what it names, and a stale one fails", () => {
  const src = tsx(`<div><p>Deleting it removes every message you sent.</p><p>Kept on this device only, forever.</p></div>`);
  const allow = { "app/features/x/X.tsx#Deleting it removes": "a destructive action's one-line consequence" };
  const r = countFile(src, "app/features/x/X.tsx", allow);
  assert.equal(r.count, 1, "the allowed consequence is not counted; the hint still is");
  assert.deepEqual([...r.used], ["app/features/x/X.tsx#Deleting it removes"]);
  assert.throws(() => countFile(src, "app/features/x/X.tsx", { "app/features/x/X.tsx#Deleting": "" }), /reason/);
  // Every entry in the real list carries a reason.
  for (const [k, why] of Object.entries(CONFIG.allow)) if (k !== "//") assert.ok(typeof why === "string" && why.length > 10, k);
});

test("break the text in a real file: one hint line added to a settings page fails the ratchet; renaming its prop does not help", () => {
  const path = "app/components/SettingRows.tsx";
  const src = readFileSync(join(WEB, path), "utf8");
  const before = countFile(src, path, CONFIG.allow).count;
  const withHint = src.replace("data-state-label=\"\" title={title} aria-description={title}>{children}</span>;", "data-state-label=\"\" title={title} aria-description={title}>{children}<p>Kept on this device only, never on the server.</p></span>;");
  assert.notEqual(withHint, src, "premise: the state label is where it was");
  const after = countFile(withHint, path, CONFIG.allow).count;
  assert.equal(after, before + 1);
  const piecesOf = (src2) => countFile(src2, path, CONFIG.allow).items.map((i) => i.hash);
  assert.equal(judge({ [path]: piecesOf(withHint) }, { [path]: piecesOf(src) }).added[path]?.length, 1);
  const asProp = src.replace("export function StateLabel({", "const NOTE = { whisper: \"Kept on this device only, never on the server.\" };\nexport function StateLabel({");
  assert.equal(countFile(asProp, path, CONFIG.allow).count, before + 1, "the same sentence in a data field under any name");
});

test("the real run: web/app is read, sentences are found, and the baseline matches it exactly (vacuity anchor)", () => {
  const files = listFiles();
  assert.ok(files.length > 500, `only ${files.length} files read — the walk is blind`);
  const pieces = {};
  const used = new Set();
  let total = 0;
  for (const p of files) {
    const r = countFile(readFileSync(join(WEB, p), "utf8"), p, CONFIG.allow);
    for (const u of r.used) used.add(u);
    if (r.count) { pieces[p] = r.items.map((i) => i.hash); total += r.count; }
  }
  assert.ok(total > 100, `only ${total} sentences found — the extractor is blind`);
  const v = judge(pieces, BASELINE, { present: new Set(files) });
  assert.deepEqual(v.added, {});
  assert.deepEqual(v.gone, {});
  const stale = Object.keys(CONFIG.allow).filter((k) => k !== "//" && !used.has(k) && files.includes(k.split("#")[0]));
  assert.deepEqual(stale, [], "allow-list entries that match nothing");
});
