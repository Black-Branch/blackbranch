// The host scripts' awk programs run under the oldest awk an accepted host has: Debian 12's mawk
// 1.3.4-20200120 (Ubuntu 22.04 has the same). It has no {n} interval: /^[0-9a-f]{64}$/ compiles there and
// matches nothing, without a word, while gawk (the builders' machines) and CI's newer mawk match. Task 107 review 2 found it
// in anon_volumes_retire, and the same class in update_pull_list (an update would fetch no image).
//
// Two gates. (1) A source scan: every awk program in the host scripts, read the way the shell reads it,
// refused when it holds an interval or anything else old mawk lacks. (2) In CI (which pulls it), or when
// this machine has Docker and the local debian:bookworm-slim image (whose awk IS that mawk),
// every program is compiled by it, and the two that count a 64-hex name are fed a real line and must match.
//
// What neither sees: a program built at run time (in a variable, or double-quoted), a host script not in
// HOST_SCRIPTS, length() of an array (indistinguishable from length of a string here), and a program that
// compiles and runs under old mawk but means something else there (only the two fed programs are run on
// real input). sed and grep are GNU on every accepted host (bookworm: grep 3.8, sed 4.9): -E intervals work.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dockerScope } from "./docker-scope.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const HOST_SCRIPTS = [
  "blackbranch", "install.sh", "migrate.sh", "matrix/render.sh", "release-copy.sh", "backup/run.sh",
  "postgres/init-databases.sh",
  ...readdirSync(path.join(here, "migrations")).filter((f) => f.endsWith(".sh")).map((f) => `migrations/${f}`),
];

// One shell word from s at i: '…', "…" (with \ escapes and nested $( … )), $( … ), or bare characters.
function shellWord(s, i) {
  let out = "";
  const sub = (j) => { let depth = 1; j += 2; while (j < s.length && depth) { if (s[j] === "(") depth++; else if (s[j] === ")") depth--; j++; } return j; };
  while (i < s.length && !/[\s;|&)]/.test(s[i])) {
    if (s[i] === "'") { const e = s.indexOf("'", i + 1); out += s.slice(i + 1, e); i = e + 1; }
    else if (s[i] === '"') {
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === "\\") { out += s[i + 1]; i += 2; }
        else if (s[i] === "$" && s[i + 1] === "(") { const e = sub(i); out += s.slice(i, e); i = e; }
        else out += s[i++];
      }
      i++;
    } else if (s[i] === "$" && s[i + 1] === "(") { const e = sub(i); out += s.slice(i, e); i = e; }
    else if (s[i] === "\\") { out += s[i + 1]; i += 2; }
    else out += s[i++];
  }
  return [out, i];
}

/** Every awk program in a script: { line, vars (the -v names), fs, program }. A program that is not one
 *  literal single-quoted word (built at run time) is returned with program null, and refused. */
export function awkPrograms(src) {
  const found = [];
  const re = /(^|[\s|(;&`])awk(?=\s)/g;
  let m;
  while ((m = re.exec(src))) {
    const at = m.index + m[1].length;
    const lineStart = src.lastIndexOf("\n", at) + 1;
    if (/^\s*#/.test(src.slice(lineStart, at))) continue; // a comment
    let i = at + 3;
    const vars = [];
    let fs = null;
    for (;;) {
      while (src[i] === " " || src[i] === "\t" || (src[i] === "\\" && src[i + 1] === "\n")) i += src[i] === "\\" ? 2 : 1;
      if (src[i] !== "-") break;
      let w;
      [w, i] = shellWord(src, i);
      if (w === "-v" || w === "-F") { while (src[i] === " ") i++; let v; [v, i] = shellWord(src, i); w += v; }
      if (w.startsWith("-v")) vars.push(w.slice(2).split("=")[0]);
      else if (w.startsWith("-F")) fs = w.slice(2);
      else if (w.startsWith("-W") || w.startsWith("--")) vars.push(`!${w}`); // an option old mawk may not have
    }
    const line = src.slice(0, at).split("\n").length;
    if (src[i] !== "'") { found.push({ line, vars, fs, program: null }); continue; }
    // The program: one single-quoted word, with any '"'"' / '\'' joins the shell makes one word of.
    const [program] = shellWord(src, i);
    found.push({ line, vars, fs, program });
  }
  return found;
}

const OLD_MAWK_LACKS = [
  [/\{[0-9]+(,[0-9]*)?\}/, "an interval {n} (old mawk takes the braces literally and matches nothing)"],
  [/\b(gensub|strftime|systime|mktime|asorti?|patsplit|isarray|typeof|strtonum|and|or|xor|lshift|rshift|compl)\s*\(/, "a gawk-only function"],
  [/\b(IGNORECASE|BEGINFILE|ENDFILE|PROCINFO|FPAT|RT|FIELDWIDTHS)\b/, "a gawk-only variable or pattern"],
  [/\\[<>yBsS`']/, "a gawk-only regex operator (\\< \\> \\y \\s …)"],
  [/\bmatch\s*\([^()]*(\([^()]*\)[^()]*)*,[^()]*(\([^()]*\)[^()]*)*,/, "three-argument match()"],
  [/@include|@load|\bswitch\s*\(/, "a gawk-only statement"],
];
export function oldMawkProblems(p) {
  if (p.program === null) return ["not one literal single-quoted program (built at run time: nothing can check it)"];
  const out = OLD_MAWK_LACKS.filter(([re]) => re.test(p.program)).map(([, why]) => why);
  for (const v of p.vars) if (v.startsWith("!")) out.push(`the option ${v.slice(1)}`);
  return out;
}

const all = HOST_SCRIPTS.map((f) => ({ f, progs: awkPrograms(readFileSync(path.join(here, f), "utf8")) }));

test("🔴 every awk program in the host scripts runs under Debian 12's mawk: no interval, nothing gawk-only", () => {
  const bad = [];
  for (const { f, progs } of all) for (const p of progs) for (const why of oldMawkProblems(p)) bad.push(`${f}:${p.line}: ${why}`);
  assert.deepEqual(bad, []);
});

test("the scan reads what it refuses (vacuity)", () => {
  const blackbranch = all.find((x) => x.f === "blackbranch").progs;
  // It finds the programs this fix is about, read as the shell reads them.
  assert.ok(blackbranch.some((p) => p.vars.includes("at") && /\$1 == "volume"/.test(p.program)), "anon_volumes_retire's program");
  assert.ok(blackbranch.some((p) => p.vars.includes("bridge") && /@sha256:/.test(p.program)), "update_pull_list's program");
  assert.ok(blackbranch.some((p) => p.fs === "\\t" && /install'"'"'s identity|install's identity/.test(p.program)), "a program the shell joins across '\"'\"'");
  assert.ok(blackbranch.length >= 15, `blackbranch: ${blackbranch.length} programs`);
  // The END of the file is reached: blackbranch's last program is the help text's, on its last lines.
  const lastLine = readFileSync(path.join(here, "blackbranch"), "utf8").split("\n").length;
  const last = blackbranch.at(-1);
  assert.ok(/sub\(\/\^# \?\/, ""\)/.test(last.program) && lastLine - last.line < 40, `the last program read is the help text's (line ${last.line} of ${lastLine})`);
  assert.ok(all.find((x) => x.f === "install.sh").progs.length >= 8);
  assert.ok(all.find((x) => x.f === "migrations/lib.sh").progs.length >= 2);
  // And it refuses what it exists to refuse, in the same shapes the scripts use.
  const one = (s) => awkPrograms(s).flatMap(oldMawkProblems);
  assert.match(one(`x=$(awk -v at="$at" '$2 ~ /^[0-9a-f]{64}$/ { print }')`).join(), /interval/);
  assert.match(one(`awk '/a{2,}/'`).join(), /interval/);
  assert.match(one(`awk '{ print gensub(/a/, "b", "g") }'`).join(), /gawk-only function/);
  assert.match(one(`awk '{ print strtonum("0x10") }'`).join(), /gawk-only function/);
  assert.match(one(`awk '{ if (match($0, /x/, m)) print m[0] }'`).join(), /three-argument/);
  assert.match(one(`awk --re-interval '/a/'`).join(), /option/);
  assert.match(one(`awk "$prog" f`).join(), /run time/);
  assert.deepEqual(one(`awk -F'\\t' '{ n = split($4, s, ","); print length($2) == 64 }'`), []);
});

// The real thing: bookworm's own awk, from Debian 12's own image. Until 2026-12-08 this borrowed the
// database image, which was built on bookworm; its tag then moved to a newer Debian with a newer mawk.
const IMAGE = "debian:bookworm-slim";
/** Whether the real-mawk test runs, pulls its image first, or skips. In CI the test owns its image (a
 *  failed pull fails it): it must not depend on another file having pulled it first. Elsewhere an
 *  absent image skips, so a machine without it is never made to fetch it. */
export function realMawkGate({ ci, imageHere }) {
  if (imageHere) return { pull: false, skip: false };
  if (ci) return { pull: true, skip: false };
  return { pull: false, skip: `Docker or the local ${IMAGE} image is not here (pulled for this only in CI)` };
}

test("the real-mawk gate: in CI an absent image is pulled, never skipped; elsewhere an absent image skips", () => {
  assert.deepEqual(realMawkGate({ ci: true, imageHere: false }), { pull: true, skip: false });
  assert.deepEqual(realMawkGate({ ci: true, imageHere: true }), { pull: false, skip: false });
  assert.deepEqual(realMawkGate({ ci: false, imageHere: true }), { pull: false, skip: false });
  const away = realMawkGate({ ci: false, imageHere: false });
  assert.equal(away.pull, false);
  assert.match(away.skip, /not here/);
});

const imageHere = spawnSync("docker", ["image", "inspect", "-f", "{{.Os}}", IMAGE], { encoding: "utf8" }).status === 0;
const gate = realMawkGate({ ci: process.env.CI === "true", imageHere });
const skip = gate.skip;

test("real old mawk: bookworm's awk compiles every program, and the two that count a 64-hex name match", { skip, timeout: 300_000 }, (t) => {
  if (gate.pull) assert.equal(spawnSync("docker", ["pull", "-q", IMAGE]).status, 0, `could not fetch ${IMAGE}`);
  const scope = dockerScope(t);
  const run = (args, input) => spawnSync("docker", ["run", "--rm", "-i", "--network", "none", ...scope.labels, ...args], { encoding: "utf8", input });
  const ver = run([IMAGE, "sh", "-c", "awk -W version 2>&1 | head -1"]).stdout.trim();
  assert.match(ver, /^mawk 1\.3\.4 20200120/, `vacuity: this image's awk is the old mawk (${ver})`);
  const dir = mkdtempSync(path.join(tmpdir(), "bb-oldawk-"));
  try {
    // (a) Every program compiles: on no input, old mawk says nothing (an unknown function or bad syntax is a message;
    // a program's own exit status, such as END { exit !found }, is not one).
    let script = "rc=0\n";
    let n = 0;
    for (const { f, progs } of all) for (const p of progs) {
      const file = `p${n++}.awk`;
      writeFileSync(path.join(dir, file), p.program);
      const opts = [...(p.fs !== null ? [`-F '${p.fs}'`] : []), ...p.vars.map((v) => `-v ${v}=`)].join(" ");
      script += `awk ${opts} -f /w/${file} </dev/null >/dev/null 2>/w/${file}.err; [ ! -s /w/${file}.err ] || { echo "${f}:${p.line}: $(head -1 /w/${file}.err)"; rc=1; }\n`;
    }
    script += "exit $rc\n";
    writeFileSync(path.join(dir, "all.sh"), script);
    const c = spawnSync("docker", ["run", "--rm", "--network", "none", ...scope.labels, "-v", `${dir}:/w`, "--user", `${process.getuid()}:${process.getgid()}`, IMAGE, "sh", "/w/all.sh"], { encoding: "utf8" });
    assert.equal(c.status, 0, `old mawk refused: ${c.stdout}${c.stderr}`);
    assert.ok(n >= 30, `vacuity: ${n} programs compiled`);

    // (b) anon_volumes_retire's program, fed a real `docker inspect` mounts line of a container holding an anonymous volume.
    const bb = all.find((x) => x.f === "blackbranch").progs;
    const retire = bb.find((p) => p.vars.includes("at") && /\$1 == "volume"/.test(p.program));
    const id = spawnSync("docker", ["create", ...scope.labels, "-v", "/data", "alpine:3.20", "true"], { encoding: "utf8" }).stdout.trim();
    assert.match(id, /^[0-9a-f]{64}$/);
    const line = spawnSync("docker", ["inspect", "-f", '{{range .Mounts}}{{.Type}} {{.Name}} {{.Destination}}{{"\\n"}}{{end}}', id], { encoding: "utf8" }).stdout;
    const vol = line.split(/\s+/)[1];
    spawnSync("docker", ["rm", "-v", id]);
    spawnSync("docker", ["volume", "rm", vol]);
    assert.match(vol, /^[0-9a-f]{64}$/, "vacuity: a real anonymous volume's line");
    const got = run([IMAGE, "awk", "-v", "at=/data", retire.program], line);
    assert.equal(got.stdout.trim(), vol, "old mawk finds the anonymous volume");
    assert.equal(run([IMAGE, "awk", "-v", "at=/elsewhere", retire.program], line).stdout, "", "and only at its own path");

    // (c) update_pull_list's program, fed a compose that names two images by digest (and one not).
    const pull = bb.find((p) => p.vars.includes("bridge") && /@sha256:/.test(p.program));
    const h = (c) => c.repeat(64);
    const compose = `services:\n  postgres:\n    image: pgvector/pgvector:pg18@sha256:${h("a")}\n  web:\n    image: ghcr.io/x/web:1@sha256:${h("b")}\n  caddy:\n    image: caddy:2@sha256:${h("c").slice(1)}\n  ooye:\n    image: x/ooye@sha256:${h("d")}\n`;
    const refs = run([IMAGE, "awk", "-v", "bridge=", pull.program], compose).stdout.trim().split("\n");
    assert.deepEqual(refs, [`pgvector/pgvector:pg18@sha256:${h("a")}`, `ghcr.io/x/web:1@sha256:${h("b")}`], "old mawk lists the digests (63 hex is not one; the bridge's only when it runs)");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
