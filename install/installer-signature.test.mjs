// The installer, checkable against a second place before it runs (security read S11). Run: node --test install/
//
// What they hold: `tools/release.mjs cut` writes the one-line installer with its `sha256sum` line and
// an OpenSSH signature by the SAME release key; the real `ssh-keygen -Y verify` accepts that signature
// and refuses a changed file, another key and another purpose; `verify --installer` refuses a missing,
// mismatched or foreign file; the README's two-line "download, compare, then run" really runs the
// genuine installer and stops a changed one before it runs; the key the README prints is the
// release's own. Everything is signed with a throwaway key made here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { publicKeyString } from "./update/release.mjs";
import { ended } from "./scratch-home.mjs";
import { allowedSignersLine, signInstaller, sshFingerprint, sshPublicKey, verifyInstaller } from "./update/sshsig.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const tool = path.join(root, "tools/release.mjs");
const keyPair = () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" });
  return { pem, pub: publicKeyString(pem) };
};
const KEY = keyPair();
const OTHER = keyPair();
const D = (c) => `sha256:${c.repeat(64)}`;
const WEB_REPO = "localhost/blackbranch/web";
// The README of either tree shape: the private checkout keeps the public one in public-root/.
const readme = () => readFileSync([path.join(root, "public-root/README.md"), path.join(root, "README.md")].find((f) => existsSync(f)), "utf8");

// A tree the release tool can cut: the real install/ and config/, a baseline, trusting KEY.
function miniTree(dir) {
  mkdirSync(dir, { recursive: true });
  cpSync(path.join(root, "install"), path.join(dir, "install"), { recursive: true });
  writeFileSync(path.join(dir, "install/release-key.pub"), `${KEY.pub}\n`);
  cpSync(path.join(root, "config"), path.join(dir, "config"), { recursive: true });
  mkdirSync(path.join(dir, "migrations/baseline"), { recursive: true });
  writeFileSync(path.join(dir, "migrations/baseline/schema.sql"), "-- baseline: the schema up to v144\n");
  writeFileSync(path.join(dir, "migrations/baseline/seed.sql"), "\n");
  mkdirSync(path.join(dir, "stream-api"), { recursive: true });
  writeFileSync(path.join(dir, "stream-api/index.js"), "// app\n");
  return dir;
}
// The digest of every image the tree names, as the registries would give them (a test table).
function digestTable(tree, version) {
  const compose = readFileSync(path.join(tree, "install/compose.yaml"), "utf8"), docker = readFileSync(path.join(tree, "install/Dockerfile"), "utf8");
  const refs = [...compose.matchAll(/^\s+image:\s*([^\s@]+:[^\s@]+)\s*$/gm)].map((m) => m[1])
    .concat([/^FROM\s+(restic\/restic:[^\s@]+)/m, /^ARG NODE_IMAGE=([^\s@]+)$/m, /^# syntax=([^\s@]+)$/m].map((re) => re.exec(docker)[1]));
  // The project's own images: the site's repository's neighbours, each tagged with the release.
  const ours = ["web", "stream-api", "stream-ingest", "backup", "ooye"].map((n, i) => [`${WEB_REPO.replace(/web$/, n)}:${version}`, D("abcde"[i])]);
  return { ...Object.fromEntries(refs.map((r, i) => [r, D("0123456789abcdef"[i % 16])])), ...Object.fromEntries(ours) };
}
function cut(tree, out, version, extra = []) {
  const work = mkdtempSync(path.join(tmpdir(), "bb-sigcut-"));
  try {
    writeFileSync(path.join(work, "k.pem"), KEY.pem, { mode: 0o600 });
    writeFileSync(path.join(work, "d.json"), JSON.stringify(digestTable(tree, version)));
    return execFileSync(process.execPath, [tool, "cut", ...extra, "--version", version, "--channel", "beta", "--key", path.join(work, "k.pem"),
      "--out", out, "--tree", tree, "--digests", path.join(work, "d.json"), "--web-image", WEB_REPO, "--allow-missing-sizes"], { encoding: "utf8" });
  } finally { rmSync(work, { recursive: true, force: true }); }
}
const sshVerify = (dir, file, sig, signers, ns = "blackbranch-installer") => spawnSync("bash", ["-c",
  'ssh-keygen -Y verify -f "$1" -I blackbranch-release -n "$2" -s "$3" < "$4"', "_", signers, ns, sig, file], { cwd: dir, encoding: "utf8" });
const toolVerify = (file, key = KEY.pub) => spawnSync(process.execPath, [tool, "verify", "--installer", file, "--key", key], { encoding: "utf8" });

test("the signature is OpenSSH's own: ssh-keygen -Y verify accepts it, and refuses a changed file, another key and another purpose", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-sshsig-"));
  try {
    const data = Buffer.from("#!/usr/bin/env bash\necho installer\n");
    writeFileSync(path.join(work, "i.sh"), data);
    writeFileSync(path.join(work, "i.sh.sig"), signInstaller(data, KEY.pem));
    writeFileSync(path.join(work, "signers"), `${allowedSignersLine(KEY.pub)}\n`);
    let r = sshVerify(work, "i.sh", "i.sh.sig", "signers");
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout + r.stderr, new RegExp(`Good "blackbranch-installer" signature for blackbranch-release with ED25519 key ${sshFingerprint(KEY.pub).replace(/[+/]/g, "\\$&")}`));
    // One byte changed: refused.
    writeFileSync(path.join(work, "j.sh"), Buffer.from("#!/usr/bin/env bash\necho installeR\n"));
    r = sshVerify(work, "j.sh", "i.sh.sig", "signers"); assert.notEqual(r.status, 0);
    // Signed by another key: refused.
    writeFileSync(path.join(work, "o.sig"), signInstaller(data, OTHER.pem));
    r = sshVerify(work, "i.sh", "o.sig", "signers"); assert.notEqual(r.status, 0);
    // The key trusted for installers only: a check for another purpose fails.
    r = sshVerify(work, "i.sh", "i.sh.sig", "signers", "file"); assert.notEqual(r.status, 0);
    // And the other way round: a signature ssh-keygen made itself reads in ours (the format, not a private dialect).
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "", "-f", path.join(work, "sk")]);
    cpSync(path.join(work, "i.sh"), path.join(work, "s.sh"));
    execFileSync("ssh-keygen", ["-Y", "sign", "-q", "-f", path.join(work, "sk"), "-n", "blackbranch-installer", path.join(work, "s.sh")], { stdio: "ignore" });
    const raw = Buffer.from(readFileSync(path.join(work, "sk.pub"), "utf8").split(" ")[1], "base64").subarray(-32);
    const theirs = `ed25519:${raw.toString("base64")}`;
    assert.equal(sshPublicKey(theirs), readFileSync(path.join(work, "sk.pub"), "utf8").trim().split(" ").slice(0, 2).join(" "));
    assert.deepEqual(verifyInstaller(data, readFileSync(path.join(work, "s.sh.sig"), "utf8"), theirs), { ok: true });
    assert.equal(verifyInstaller(data, readFileSync(path.join(work, "s.sh.sig"), "utf8"), KEY.pub).ok, false);
    // Junk never reads as a signature.
    for (const junk of ["", "x", "-----BEGIN SSH SIGNATURE-----\nAAAA\n-----END SSH SIGNATURE-----\n", "a".repeat(10_000)]) {
      assert.equal(verifyInstaller(data, junk, KEY.pub).ok, false, JSON.stringify(junk.slice(0, 20)));
    }
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("the release tool writes the installer with its sha256 line and its signature, and prints the GitHub step without running it", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-sigrel-"));
  try {
    const out = path.join(work, "out");
    const said = cut(miniTree(path.join(work, "tree")), out, "1.2.0-beta.1");
    assert.deepEqual(readdirSync(out).filter((f) => f.startsWith("install")).sort(), ["install-beta.sh", "install-beta.sh.sha256", "install-beta.sh.sig"]);
    // `sha256sum -c` in that folder: the line names the file and matches it.
    assert.match(execFileSync("sha256sum", ["-c", "install-beta.sh.sha256"], { cwd: out, encoding: "utf8" }), /^install-beta\.sh: OK$/m);
    writeFileSync(path.join(work, "signers"), `${allowedSignersLine(KEY.pub)}\n`);
    const r = sshVerify(out, "install-beta.sh", "install-beta.sh.sig", path.join(work, "signers"));
    assert.equal(r.status, 0, r.stderr);
    const v = toolVerify(path.join(out, "install-beta.sh"));
    assert.equal(v.status, 0, v.stderr); assert.match(v.stdout, /^ok: install-beta\.sh matches its sha256 and is signed by the release key/);
    // The person's step, named exactly, with the tag that must already be public; nothing was run.
    assert.match(said, /gh release create v1\.2\.0-beta\.1 --repo Black-Branch\/blackbranch --verify-tag --latest /);
    assert.match(said, /install-beta\.sh \S+install-beta\.sh\.sha256 \S+install-beta\.sh\.sig\n/);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("verify --installer refuses a missing file, a changed installer, a sha256 line for another file, and another key's signature", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-sigref-"));
  try {
    const out = path.join(work, "out");
    cut(miniTree(path.join(work, "tree")), out, "1.2.0-beta.1");
    const f = path.join(out, "install-beta.sh");
    const keep = Object.fromEntries(["", ".sha256", ".sig"].map((e) => [e, readFileSync(f + e)]));
    const restore = () => { for (const [e, b] of Object.entries(keep)) writeFileSync(f + e, b); };
    const refused = (re) => { const r = toolVerify(f); assert.notEqual(r.status, 0); assert.match(r.stderr, re); restore(); };
    rmSync(`${f}.sig`); refused(/install-beta\.sh\.sig is missing/);
    rmSync(`${f}.sha256`); refused(/install-beta\.sh\.sha256 is missing/);
    writeFileSync(f, `${keep[""]}# one more line\n`); refused(/install-beta\.sh\.sha256 does not match install-beta\.sh/);
    writeFileSync(`${f}.sha256`, keep[".sha256"].toString().replace("install-beta.sh", "install.sh")); refused(/does not match/);
    writeFileSync(`${f}.sig`, signInstaller(keep[""], OTHER.pem)); refused(/signed by a key that is not the release key/);
    const r = toolVerify(f, OTHER.pub); assert.notEqual(r.status, 0); assert.match(r.stderr, /not the release key/);
    assert.equal(toolVerify(f).status, 0, "restored: verifies again");
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("retry: cutting the same release again writes the same installer, sha256 line and signature", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-sigrep-"));
  try {
    const tree = miniTree(path.join(work, "tree"));
    cut(tree, path.join(work, "a"), "1.2.0-beta.1"); cut(tree, path.join(work, "b"), "1.2.0-beta.1");
    for (const f of ["install-beta.sh", "install-beta.sh.sha256", "install-beta.sh.sig"]) {
      assert.ok(readFileSync(path.join(work, "a", f)).equals(readFileSync(path.join(work, "b", f))), `${f} is the same both times`);
    }
  } finally { rmSync(work, { recursive: true, force: true }); }
});

// The README's own two lines, run: the site and the GitHub release each a local stand-in, `sudo` a
// pass-through, and the bootstrap's test hook in place of running the release (it prints "would run").
test("install verification pass: the README's download-compare-run lines run the genuine installer and stop a changed one before it runs; retry after the refusal passes", async () => {
  const lines = readme().split("\n");
  const at = lines.indexOf("curl -fsSLO https://blackbranch.app/install-beta.sh");
  assert.ok(at > 0, "the README carries the two lines");
  const two = lines.slice(at, at + 2);
  assert.match(two[1], /^curl -fsSL https:\/\/github\.com\/Black-Branch\/blackbranch\/releases\/latest\/download\/install-beta\.sh\.sha256 \| sha256sum -c && sudo bash install-beta\.sh$/);
  const work = mkdtempSync(path.join(tmpdir(), "bb-sigrun-"));
  const site = path.join(work, "site"), gh = path.join(work, "gh");
  const serve = (dir) => createServer((req, res) => {
    const f = path.join(dir, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/+/, ""));
    if (!f.startsWith(dir) || !existsSync(f)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200); res.end(readFileSync(f));
  });
  const servers = [serve(site), serve(gh)];
  await Promise.all(servers.map((s) => new Promise((r) => s.listen(0, "127.0.0.1", r))));
  const [siteUrl, ghUrl] = servers.map((s) => `http://127.0.0.1:${s.address().port}`);
  try {
    mkdirSync(path.join(site, "releases"), { recursive: true });
    cut(miniTree(path.join(work, "tree")), path.join(site, "releases"), "1.2.0-beta.1", ["--base-url", `${siteUrl}/releases`]);
    // The site serves the installer at its root too; the GitHub release holds the same three files.
    cpSync(path.join(site, "releases/install-beta.sh"), path.join(site, "install-beta.sh"));
    mkdirSync(path.join(gh, "dl"), { recursive: true });
    for (const f of ["install-beta.sh", "install-beta.sh.sha256", "install-beta.sh.sig"]) cpSync(path.join(site, "releases", f), path.join(gh, "dl", f));
    const bin = path.join(work, "bin"); mkdirSync(bin);
    writeFileSync(path.join(bin, "sudo"), '#!/bin/sh\nexec "$@"\n', { mode: 0o755 });
    writeFileSync(path.join(bin, "id"), "#!/bin/sh\necho 0\n", { mode: 0o755 });
    writeFileSync(path.join(bin, "chown"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const script = two.join("\n").replaceAll("https://blackbranch.app", siteUrl).replaceAll("https://github.com/Black-Branch/blackbranch/releases/latest/download", `${ghUrl}/dl`);
    const run = (n) => new Promise((resolve, reject) => {
      const cwd = path.join(work, `run${n}`); mkdirSync(cwd);
      const c = spawn("setsid", ["bash", "-euc", script], { cwd, stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, BB_HOME: path.join(work, `opt${n}`), BB_BOOTSTRAP_NO_EXEC: "1", PATH: `${bin}:/usr/bin:/bin` } });
      let out = "";
      c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { out += d; });
      ended(c, `the installer's bootstrap, run ${n}`).then((status) => resolve({ status, out }), reject);
    });
    let r = await run(1);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /^install-beta\.sh: OK$/m);
    assert.match(r.out, /would run \S+\/releases\/1\.2\.0-beta\.1\/install\/install\.sh --update-feed \S+ --update-channel beta/);
    // The site's copy changed (one line added): the compare fails and nothing runs, nothing is fetched.
    const genuine = readFileSync(path.join(site, "install-beta.sh"));
    writeFileSync(path.join(site, "install-beta.sh"), `${genuine}\n# changed\n`);
    r = await run(2);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /install-beta\.sh: FAILED/);
    assert.doesNotMatch(r.out, /would run|Fetching release/);
    assert.ok(!existsSync(path.join(work, "opt2")), "nothing was made");
    // Retry: once the site serves the genuine file again, the same two lines pass.
    writeFileSync(path.join(site, "install-beta.sh"), genuine);
    r = await run(3);
    assert.equal(r.status, 0, r.out); assert.match(r.out, /would run /);
    // No checksum at the second place (a release not published there yet): stops, never runs.
    rmSync(path.join(gh, "dl/install-beta.sh.sha256"));
    r = await run(4);
    assert.notEqual(r.status, 0); assert.doesNotMatch(r.out, /would run/);
  } finally { for (const s of servers) s.close(); rmSync(work, { recursive: true, force: true }); }
});

test("the key the README prints is the release's own (install/release-key.pub), with the fingerprint ssh-keygen shows", () => {
  const real = readFileSync(path.join(here, "release-key.pub"), "utf8").split("\n")[0].trim();
  const text = readme();
  assert.ok(text.includes(`echo '${allowedSignersLine(real)}' > blackbranch-signers`), "the allowed-signers line");
  assert.ok(text.includes(sshFingerprint(real)), "its fingerprint");
  assert.ok(text.includes("ssh-keygen -Y verify -f blackbranch-signers -I blackbranch-release -n blackbranch-installer -s install-beta.sh.sig < install-beta.sh"));
  // The public install page names the same two lines.
  const install = readFileSync(path.join(root, "docs/public/install.md"), "utf8");
  assert.ok(install.includes("curl -fsSLO https://blackbranch.app/install-beta.sh\ncurl -fsSL https://github.com/Black-Branch/blackbranch/releases/latest/download/install-beta.sh.sha256 | sha256sum -c && sudo bash install-beta.sh\n"));
});

test("vacuity anchors: the signer and the release tool end where they should", () => {
  assert.match(readFileSync(path.join(here, "update/sshsig.mjs"), "utf8"), /return \{ ok: true \};\n\}\n$/);
  assert.match(readFileSync(tool, "utf8"), /else die\("usage: release\.mjs keygen\|image\|cut\|resign\|feed-age\|digests\|verify\|ssh-key … \(see the header\)"\);\n$/);
});
