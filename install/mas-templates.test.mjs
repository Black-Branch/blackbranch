// The sign-in service's (MAS) page templates the bundle ships (install/matrix/mas-templates): MAS
// 1.31.1's own folder (TEMPLATES_FROM), with a few lines Black Branch adds, each marked {#bb#}.
//   • the upstream "make a new account" page offers "Already have an account here? Sign in to it" —
//     MAS's own link mode (/login?kind=link_upstream&id=<link>), which signs the person in and links
//     the provider to THAT account (the 2026-11-19 second-account trap);
//   • its taken-name answer says the same;
//   • the sign-in page's link mode names its provider (MAS's own page, unchanged 1.26.0 → 1.31.1, answers 500 there: it reads
//     `provider`, which MAS passes as `next.provider`);
//   • the site's "add a way to sign in" sign-in (marked bb_purpose=add_sign_in by the site) offers a
//     password only, never "Continue with <a provider not linked yet>" nor "Create account".
// What MAS itself does with these pages was run on a private MAS 1.26.0 (task 90:
// round7/task-90-mas/research*.log): link mode signs in and links, the add sign-in hides the buttons.
// On 1.30.0 the throwaway pair ran the bundle's copy (2026-12-02): sign-in, sign-up on the script-drawn
// form, the site's round trip, and `mas-cli templates check` exit 0; the two provider pages were not re-run.
// On 1.31.1 (2026-12-22): the same, and the two provider pages with a stand-in provider (new account, taken
// name, "sign in to it", the link made, the next sign-in landing in the same account).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, mkdtempSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fakeHome } from "./scratch-home.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.join(here, "matrix/mas-templates");
const read = (rel) => readFileSync(path.join(DIR, rel), "utf8");
const sha = (s) => createHash("sha256").update(s).digest("hex");
const files = (d, base = "") => readdirSync(d).flatMap((n) => statSync(path.join(d, n)).isDirectory() ? files(path.join(d, n), `${base}${n}/`) : [`${base}${n}`]);
const MANIFEST = Object.fromEntries(readFileSync(path.join(here, "matrix/mas-templates.sha256"), "utf8").trim().split("\n").map((l) => {
  const [h, f] = l.split(/\s+/); return [f, h];
}));
/** A template with Black Branch's marked lines taken out — what MAS shipped. */
const upstreamOf = (text) => text.split("\n").filter((l) => !l.includes("{#bb#}")).join("\n");
const EDITED = ["base.html", "pages/login.html", "pages/upstream_oauth2/do_register.html"];
const TEMPLATES_FROM = "1.31.1";

test("the folder is MAS's own templates of the image the bundle runs: every file listed, nothing else, unmarked lines untouched", () => {
  assert.match(readFileSync(path.join(here, "compose.yaml"), "utf8"), new RegExp(`matrix-authentication-service:${TEMPLATES_FROM.replaceAll(".", "\\.")}\\n`),
    `the templates were copied from MAS ${TEMPLATES_FROM}: a new image needs its templates copied again (docker cp from the image), the manifest regenerated, and the {#bb#} lines re-applied`);
  // The README is Black Branch's own (where the folder comes from, its licence, how to refresh it); MAS reads only
  // .html/.txt/.subject files, so it is never a template.
  assert.deepEqual(files(DIR).filter((f) => f !== "README.md").sort(), Object.keys(MANIFEST).sort());
  for (const f of Object.keys(MANIFEST)) {
    const text = read(f);
    assert.equal(sha(upstreamOf(text)), MANIFEST[f], `${f}: only lines marked {#bb#} may differ from MAS's own`);
    assert.equal(text.includes("{#bb#}"), EDITED.includes(f), `${f}: ${EDITED.includes(f) ? "carries" : "carries no"} Black Branch lines`);
  }
});

test("licence (AGPL-3.0 section 5a): each changed file opens with Black Branch's dated notice, a marked line; every upstream header is kept; the README says where it comes from", () => {
  for (const f of EDITED) {
    const first = read(f).split("\n")[0];
    assert.equal(first.replace(/\d{4}-\d{2}-\d{2}/, "DATE"), `{# Modified by Black Branch, DATE (AGPL-3.0 section 5a): the lines marked bb are its changes; every other line is MAS ${TEMPLATES_FROM}'s, unchanged. #}{#bb#}`, f);
  }
  for (const f of Object.keys(MANIFEST)) assert.match(read(f), /SPDX-License-Identifier: AGPL-3\.0-only OR LicenseRef-Element-Commercial/, `${f} keeps MAS's licence header`);
  const readme = read("README.md");
  assert.match(readme, new RegExp(`tag \\*\\*\`v${TEMPLATES_FROM.replaceAll(".", "\\.")}\`\\*\\*`), "the README names the version the folder is");
  assert.match(readme, /AGPL-3\.0-only OR LicenseRef-Element-Commercial/);
  assert.match(readme, /install\/mas-templates\.test\.mjs/);
});

test("the make-a-new-account page offers MAS's sign-in-to-link mode for THIS link, before the form and again on a taken name", () => {
  const t = read("pages/upstream_oauth2/do_register.html");
  assert.match(t, /\{% set bb_signin_href = \("\/login\?kind=link_upstream&id=" ~ upstream_oauth_link\.id\) \| prefix_url %\}\{#bb#\}/);
  const plain = t.indexOf("Already have an account here?");
  const form = t.indexOf('<form method="POST"');
  assert.ok(plain > 0 && plain < form, "the plain line sits above the form");
  assert.match(t, /Already have an account here\? <a [^>]*href="\{\{ bb_signin_href \}\}">Sign in to it<\/a> and \{\{ bb_name \}\} is added as a way to sign in to it\./);
  assert.match(t, /f\.errors \| selectattr\("kind", "equalto", "exists"\)[\s\S]{0,200}That name is taken\. If it is yours, <a [^>]*href="\{\{ bb_signin_href \}\}">sign in to it<\/a>/);
});

test("the sign-in page: link mode reads next.provider; the add sign-in hides every provider button and Create account", () => {
  const t = read("pages/login.html");
  const set = t.indexOf('{% set provider = next.provider if (next is defined and next and next.kind is defined and next.kind == "link_upstream" and next.provider is defined) else none %}{#bb#}');
  assert.ok(set > 0 && set < t.indexOf("provider.human_name"), "set before the heading reads it");
  // Defensive all the way down (the review's must-prove): every link of the chain is "is defined" first.
  assert.ok(t.includes('{% set bb_adding = (next is defined and next and next.kind is defined and next.kind == "continue_authorization_grant" and next.grant is defined and next.grant.raw_parameters is defined and next.grant.raw_parameters.bb_purpose is defined and next.grant.raw_parameters.bb_purpose == "add_sign_in") %}{#bb#}'));
  for (const l of t.split("\n").filter((x) => x.includes("{#bb#}") && /\{% set /.test(x))) {
    for (const m of l.matchAll(/\bnext\.([a-z_]+(?:\.[a-z_]+)*)/g)) {
      const chain = m[1].split(".");
      for (let k = 1; k <= chain.length; k++) {
        const ref = `next.${chain.slice(0, k).join(".")}`;
        assert.ok(l.includes(`${ref} is defined`), `${ref} is read without an "is defined" test on that line`);
      }
    }
  }
  // The provider loop and the separator above it, and the Create-account line, each inside `not bb_adding`.
  const lines = t.split("\n");
  const at = (re) => lines.findIndex((l) => re.test(l));
  const open1 = at(/^\s*\{% if not bb_adding %\}\{#bb#\}$/);
  const loop = at(/\{% for provider in providers %\}/);
  const sep = at(/field\.separator\(\)/);
  const reg = at(/action\.create_account/);
  assert.ok(open1 >= 0 && open1 < sep && sep < loop, "the separator and the buttons follow the guard");
  const closes = lines.map((l, i) => (/^\s*\{% endif %\}\{#bb#\}$/.test(l) ? i : -1)).filter((i) => i >= 0);
  assert.ok(closes.some((c) => c > loop && c < reg), "the button guard closes after the loop");
  const open2 = lines.findIndex((l, i) => i > loop && /^\s*\{% if not bb_adding %\}\{#bb#\}$/.test(l));
  assert.ok(open2 > loop && open2 < reg && closes.some((c) => c > reg), "Create account is guarded too");
});

test("on a phone every text field is at least 16 px (an iPhone zooms in on a smaller one and stays zoomed, ticket #264), after MAS's own stylesheets", () => {
  const t = read("base.html");
  const rule = t.indexOf("<style>@media (pointer: coarse), (max-width: 600px) { .cpd-text-control, #register-form input { font-size: max(16px, 1em); } }</style>{#bb#}");
  assert.ok(rule > t.lastIndexOf("include_asset(") && rule > t.indexOf("{% block head %}{% endblock head %}") && rule < t.indexOf("</head>"),
    "after the last stylesheet and after the page's own head block (the sign-up page's script and styles), inside head");
  assert.match(read("pages/upstream_oauth2/do_register.html"), /class="cpd-text-control"/, "the fields carry the class the rule names");
  assert.match(read("pages/login.html"), /class="cpd-text-control"/);
  // The sign-up form is drawn by MAS's script, with generated class names; the rule reaches it by the
  // page's own element (measured on MAS 1.30.0 at 390 px: 15 px without this, 16 px with it).
  assert.match(read("pages/register/index.html"), /<div id="register-form"\n/);
});

test("the site's add sign-in carries the marker the template reads", () => {
  const site = readFileSync(path.join(here, "../web/app/lib/signinWays.ts"), "utf8");
  assert.match(site, /ADD_SIGN_IN_MARKER = \{ bb_purpose: "add_sign_in" \} as const/);
});

test("MAS's config names the folder; the host copies the release's templates into rendered/mas before the config, and restarts MAS when they changed", () => {
  const h = fakeHome();
  try {
    let r = h.run("render");
    assert.equal(r.status, 0, r.stderr);
    const cfg = readFileSync(path.join(h.home, "rendered/mas/config.yaml"), "utf8");
    assert.match(cfg, /\ntemplates:\n {2}path: "\/config\/templates"\n/);
    const dest = path.join(h.home, "rendered/mas/templates");
    assert.deepEqual(files(dest).sort(), files(DIR).sort());
    assert.equal(readFileSync(path.join(dest, "pages/login.html"), "utf8"), read("pages/login.html"));
    assert.equal(statSync(path.join(dest, "pages/login.html")).mode & 0o777, 0o644);
    assert.match(r.stdout, /templates: written/);
    r = h.run("render");
    assert.match(r.stdout, /templates: unchanged/);
    // An older copy (another release's, or a hand edit) and a stray file: replaced by the release's, exactly.
    writeFileSync(path.join(dest, "pages/login.html"), "old");
    writeFileSync(path.join(dest, "stray.html"), "x");
    r = h.run("render");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /templates: written/);
    assert.equal(readFileSync(path.join(dest, "pages/login.html"), "utf8"), read("pages/login.html"));
    assert.equal(existsSync(path.join(dest, "stray.html")), false);
    assert.equal(existsSync(path.join(h.home, "rendered/mas/.templates.new")) || existsSync(`${dest}.old`), false, "nothing left beside it");
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

test("restart: a render with MAS running restarts it when only the templates changed", () => {
  const h = fakeHome();
  try {
    assert.equal(h.run("render").status, 0);
    writeFileSync(path.join(h.home, "rendered/mas/templates/pages/login.html"), "old");
    const before = h.calls().length;
    const r = h.runWith({ FAKE_NOHEALTH: "mas" }, "render");
    assert.equal(r.status, 0, r.stderr);
    assert.match(h.calls().slice(before), /compose[^\n]* restart mas/);
  } finally { rmSync(h.home, { recursive: true, force: true }); }
});

test("retry: the copy step refuses a release without its templates, writes nothing and leaves the last copy", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "bb-tpl-"));
  try {
    const dest = path.join(tmp, "templates");
    const sh = (src) => spawnSync("bash", ["-c", `. "${path.join(here, "matrix/render.sh")}"; MX_MAS_TEMPLATES_SRC="${src}"; mx_install_mas_templates "${dest}"`], { encoding: "utf8" });
    assert.equal(sh(DIR).stdout.trim(), "written");
    const r = sh(path.join(tmp, "nowhere"));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /the MAS templates are missing from this release/);
    assert.equal(readFileSync(path.join(dest, "pages/login.html"), "utf8"), read("pages/login.html"), "the last copy stays");
    assert.equal(sh(DIR).stdout.trim(), "unchanged");
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

// Vacuity anchor: the scans above read these exact files; a move fails here, not silently.
test("vacuity anchor: the files scanned exist", () => {
  for (const f of EDITED) assert.ok(existsSync(path.join(DIR, f)), f);
  assert.ok(Object.keys(MANIFEST).length >= 49); // MAS 1.31.1 ships 49 (1.28.0 dropped register/password.html and captcha.html)
});
