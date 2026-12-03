#!/usr/bin/env node
// Cutting a signed release of the install bundle (the publisher's side; the box's side is
// install/update/release.mjs).
//
//   node tools/release.mjs keygen --out <dir>
//       an Ed25519 pair: <dir>/release-signing.key (PKCS#8 PEM, mode 600 — keep it OFFLINE and
//       backed up; it is the only thing that can sign a release every install will run) and
//       <dir>/release-key.pub ("ed25519:<base64>", the line install/release-key.pub holds).
//   node tools/release.mjs image --version 1.2.3 [--tree <dir> | --ref <git ref>] [--web-image <repository>] [--push]
//       [--digests <file.json>]
//       every image the project builds itself, for the release (APP_IMAGE_NAMES: the site, stream-api,
//       stream-ingest, the backup image, the Discord bridge): the same file selection as the tarball
//       (install/release-copy.sh), install/Dockerfile's targets and install/ooye, each tagged
//       <its repository>:<version> (the repository rule: imageRepository below). All are built before
//       any is pushed; --push then sends each to the registry and prints its digest — the ones every
//       install pulls — and --digests adds them (with each image's size) to a --digests table for
//       `cut`. Built with nothing install-specific in them: one set of images serves every install.
//       Built for this machine's architecture (amd64, the bundle's one: docs/public requirements).
//       The pushes run one after another, so a push that fails part-way leaves the images before it in
//       the registry under this version's tags, and --digests is not written. Run the SAME command
//       again from the SAME tree: it builds the images again (from Docker's cache on the same day; a
//       new day, or a newer base image, makes new ones) and pushes every tag again, then writes the
//       table. Each build asks the registry for its base images (--pull) and names the day, so the
//       images hold their distribution's updates as of that day (install/Dockerfile). Never cut between a failed and a finished push, and never cut a version
//       from a changed tree without a fresh `image --push` and a fresh digests table: the registry's
//       tags would then mix two builds, each with a valid digest.
//   node tools/release.mjs cut --version 1.2.3 --channel stable|beta --key <signing key> --out <dir>
//       [--security] [--notes "…"] [--tree <dir> | --ref <git ref>] [--digests <file.json>]
//       [--web-image <repository>] [--expires-days 30] [--upstream "…"]… [--owner-playbook <commit>]
//       [--base-url <url where <dir> is served>]
//       --key must be the private half of the release's own install/release-key.pub (the key its
//       fresh installs trust); any other is refused before anything is written.
//       The pre-release check must have passed for the commit cut (--ref, default HEAD) within the
//       day: `node tools/release-check.mjs source` before anything is staged, and
//       `node tools/release-check.mjs images --version <version>` (after `image --push`), naming the
//       very digests this cut pins, before anything is written or signed. The records are read from
//       --records <dir> (else BB_RELEASE_CHECK_RECORDS, else ~/.local/state/blackbranch/release-check).
//       A cut from --tree has no commit: a rehearsal, never signed with the key in install/release-key.pub
//       of the tree this tool sits in (refused when that file cannot be read). `resign` is not gated:
//       the published feed must stay alive whatever the check says today. `image` labels each image io.blackbranch.commit=<commit>.
//       → <dir>/blackbranch-<version>.tar.gz   the release's source, in the public cut's shape
//                                              (install/release-copy.sh), every image pinned by
//                                              digest in install/compose.yaml and install/Dockerfile
//                                              — the site's prebuilt one in place of its build —
//                                              RELEASE = the version
//         <dir>/<channel>.json                  the signed feed (DSSE envelope) naming it
//         <dir>/blackbranch-<version>.manifest.json   the manifest, readable
//         <dir>/install.sh (install-beta.sh)    the one-line form (`curl -fsSL …/install.sh | sudo bash`):
//                                              the release's install.sh stamped with this release —
//                                              version, size, sha256, --base-url (default the
//                                              project's feed address), where it fetches it from,
//                                              and the channel the box it makes follows
//         <dir>/install.sh.sha256 (install-beta.sh.sha256)   that installer's `sha256sum` line
//         <dir>/install.sh.sig (install-beta.sh.sig)         its OpenSSH signature by the same key
//                                              (install/update/sshsig.mjs; `ssh-keygen -Y verify`
//                                              checks it). Both are published beside it on the
//                                              site AND in the public repository's GitHub release
//                                              (the command is printed; a person runs it).
//       Digests come from the registries (`docker buildx imagetools inspect`), or from --digests
//       ({ "<image ref as the repo writes it>": "sha256:…" or { "digest": "sha256:…", "size": <bytes> } };
//       the project's own as "<repository>:<version>") for a test. The project's images must be pushed
//       first (`image --push`), every one of them: a release without one is refused. Each image the
//       release's compose.yaml runs has its size recorded (manifest `imageSizes`, from this machine's
//       copy — pulled when it has none — or the table), which a box's update pre-flight adds up.
//   node tools/release.mjs digests --tree <dir> [--out <file.json>] [--sizes]
//       the registries' digest of every third-party image the tree names by tag (the same lookup
//       `cut` makes), as the --digests table `cut` reads: { "<image ref as the repo writes it>":
//       "sha256:…" }. A rehearsal that cuts several releases from one tree looks them up once, so
//       every release it cuts pins the same images (install/ci/release-candidate.sh). --sizes records each
//       image's size too ({ "digest", "size" }), pulling one this machine does not have: `cut` refuses a
//       table that leaves out the size of an image the release runs (--allow-missing-sizes: tests only).
//   node tools/release.mjs resign (--from <the published release's dir> | --feed <its feed: a file, or the
//       https address it is served at>) --key <signing key> --out <new empty dir> [--expires-days 30]
//       the SAME release signed again: a new <dir>/<channel>.json whose manifest is the published one's
//       with a new `published` (now) and `expires`, every other field byte-for-byte the same — the
//       version, the tarball's sha256 and size, every image digest, the notes. Nothing else is written:
//       the tarball, the installer and its two files stay as published (none of them carries a date).
//       A box on that version reads it as "up to date"; a box below it sees the same release as
//       before. --key must be the private half of the key the release trusts (its tarball's
//       install/release-key.pub when --from holds the tarball, else this checkout's), and the published
//       feed must verify with it. Then it prints the publish command (the site's
//       tools/release-publish.sh --feed-only <dir>), which checks the new feed against the live one.
//   node tools/release.mjs feed-age [--channel beta] [--feed <file | https address>] [--key <ed25519:… | file>]
//       [--cache <file.json>] [--cached] [--quiet-when-fine]
//       how long the LIVE feed (default https://blackbranch.app/releases/beta.json, checked with
//       install/release-key.pub) has left, as one line: exit 0 more than 14 days, 1 within 14, 2 within
//       7 or expired, 3 the feed could not be read (never "fine"). --cache writes what was read;
//       --cached answers from that file without the network (the SessionStart hook).
//   node tools/release.mjs verify --feed <file> --key <ed25519:… | file> [--same-release <earlier feed>]
//       --same-release: the feed is that earlier one signed again — only published and expires changed
//   node tools/release.mjs verify --installer <dir>/install.sh --key <ed25519:… | file>
//       the installer against the .sha256 and .sig beside it
//   node tools/release.mjs ssh-key --key <ed25519:… | file>
//       the release key as an allowed-signers line for `ssh-keygen -Y verify`, and its fingerprint
//
// The verifier the box runs is the same module (install/update/release.mjs).
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync, createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APP_IMAGE_NAMES, IMAGE_NAMES, isVersion, manifestProblems, openFeed, pinAppImages, pinProblems, publicKeyString, resignProblems, signFeed } from "../install/update/release.mjs";
import { allowedSignersLine, sha256Line, signInstaller, sshFingerprint, verifyInstaller } from "../install/update/sshsig.mjs";
import { THIRD_PARTY_IMAGES, gateProblems, pinnedImageRefs, recordsDir } from "./release-check-lib.mjs";

// Where the site's image is published — the ONE place: the project's GitHub container registry. A
// test or a pilot names its own with --web-image.
// The form the box's verifier accepts (install/update/release.mjs IMAGE_RE): lower-case path parts,
// with a registry port if it has one (e.g. registry.example:5000/web); `image` and `cut` refuse any other.
// Every other image of ours lives beside it under the same rule: the site's repository with its last
// word `web` replaced by the image's name (imageRepository) — ghcr.io/black-branch/blackbranch-stream-api,
// …-stream-ingest, …-backup, …-ooye; a test's localhost:5000/blackbranch/web gives …/stream-api.
// One setting, not five: a pilot or a test moves all of them by naming the site's, and a registry
// that holds one holds the set a release needs.
const WEB_IMAGE_REPOSITORY = "ghcr.io/black-branch/blackbranch-web";
// Where a release's files are served (the feed, the tarball, the one-line installer): the box's
// default BB_UPDATE_FEED. A pilot or a test serves them elsewhere and says so with --base-url.
const DEFAULT_BASE_URL = "https://blackbranch.app/releases";
// The second place an installer's sha256 and signature are published: the public repository's
// releases, under another account than the site's.
const GITHUB_REPO = "Black-Branch/blackbranch";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const cmd = args.shift();
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const opts = (name) => args.flatMap((a, i) => (a === `--${name}` ? [args[i + 1]] : []));
const flag = (name) => args.includes(`--${name}`);
const die = (msg) => { process.stderr.write(`release: ${msg}\n`); process.exit(1); };

// Where each pinned name is written in the repo: [manifest name, how the repo writes the reference].
// The reading is tools/release-check-lib.mjs's: the pre-release check compares the same list with upstream.
function repoImageRefs(tree) {
  try {
    return pinnedImageRefs(readFileSync(path.join(tree, "install/compose.yaml"), "utf8"), readFileSync(path.join(tree, "install/Dockerfile"), "utf8"));
  } catch (e) { die(e.message); }
}

// The pre-release check (tools/release-check.mjs) per commit: a cut of a commit needs its passing
// source record before anything is staged, and its passing image record, naming the very digests
// the release pins, before anything is written or signed. A cut from --tree has no commit: it is a
// rehearsal, and the project's own key (install/release-key.pub as this checkout's HEAD commits it)
// never signs one.
function releaseCommit() {
  if (opt("tree")) return null;
  try { return execFileSync("git", ["-C", repo, "rev-parse", "--verify", `${opt("ref") ?? "HEAD"}^{commit}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch { die(`${opt("ref") ?? "HEAD"} is not a commit of ${repo} — nothing was written`); }
}
function refuseUnchecked(phase, commit, digests = null) {
  const p = gateProblems({ phase, commit, dir: recordsDir(opt("records")), digests });
  if (p.length) die(`the pre-release check has not passed for what this release ships — nothing was written or signed:\n  ${p.join("\n  ")}`);
}
// The project's key is the one this tool's own tree holds (install/release-key.pub beside tools/), read
// as a file, so a copy outside any checkout guards it the same. A rehearsal runs a tool whose tree
// holds the project's key against a --tree trusting a throwaway one (install/ci/release-candidate.sh).
function refuseProjectKeyOnRehearsal(key) {
  const file = path.join(repo, "install/release-key.pub");
  let project;
  try { project = readFileSync(file, "utf8").split("\n")[0].trim(); } catch { project = ""; }
  if (!project) die(`a cut from --tree is a rehearsal, and the project's key it must never be signed with cannot be read (${file}) — nothing was written`);
  let signer;
  try { signer = publicKeyString(key); } catch { return; } // the key check below says what is wrong with it
  if (signer === project) die("a cut from --tree is a rehearsal: it has no commit for the pre-release check to have passed, and the project's key never signs one — cut the commit (--ref, or HEAD) — nothing was written");
}

// Names an older box's verifier requires that this release no longer pins, each written as an image
// the release does pin (an older box checks every manifest image is used by compose.yaml or
// install/Dockerfile, and pulls it). "mautrix-discord": 0.1.0-preview.1 to .4 require it; the bridge
// is now Out Of Your Element, built on the box (install/ooye/), so the name carries the node image.
const LEGACY_IMAGE_NAMES = { "mautrix-discord": "node" };

// An image's size on a box's disk, in bytes: the --digests table's when it gives one (a test), else
// this machine's copy, pulled when it has none (a real cut). 0 = unknown (a table without it).
function sizeOf(ref, pinnedRef, table) {
  if (table) { const e = table[ref]; return typeof e === "object" && e !== null && Number.isInteger(e.size) && e.size > 0 ? e.size : 0; }
  try { return imageSize(pinnedRef); } catch { /* not here yet */ }
  try { execFileSync("docker", ["pull", "-q", pinnedRef], { stdio: "ignore" }); return imageSize(pinnedRef); } catch { die(`could not read the size of ${pinnedRef} (docker pull failed)`); }
}

function resolveDigest(ref, table) {
  if (table) {
    const e = table[ref], d = typeof e === "object" && e !== null ? e.digest : e;
    if (!/^sha256:[0-9a-f]{64}$/.test(d ?? "")) die(`--digests has no sha256 for ${ref}`);
    return d;
  }
  let d;
  try {
    d = JSON.parse(execFileSync("docker", ["buildx", "imagetools", "inspect", ref, "--format", "{{json .Manifest}}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })).digest;
  } catch {
    // No buildx: pull it, and read the digest the registry gave (the index's, for a multi-arch tag).
    execFileSync("docker", ["pull", "-q", ref], { stdio: "ignore" });
    const repo = ref.replace(/:[^/:]+$/, "");
    const digests = JSON.parse(execFileSync("docker", ["image", "inspect", ref, "--format", "{{json .RepoDigests}}"], { encoding: "utf8" }));
    d = (digests.find((x) => x.replace(/^docker\.io\/(library\/)?/, "").startsWith(`${repo}@`)) ?? "").split("@")[1];
  }
  if (!/^sha256:[0-9a-f]{64}$/.test(d ?? "")) die(`no digest for ${ref}`);
  return d;
}

function webRepository() {
  const r = opt("web-image") ?? WEB_IMAGE_REPOSITORY;
  if (!/^(?:[a-z0-9]+(?:[.-][a-z0-9]+)*:\d{1,5}\/)?[a-z0-9]+(?:[._/-][a-z0-9]+)*$/.test(r)) {
    die(`the site image's repository ("${r}") is not one the box accepts: lower-case path parts, with a registry port if it has one (WEB_IMAGE_REPOSITORY in tools/release.mjs, or --web-image <repository> for a test or pilot)`);
  }
  if (!/(?:^|[/._-])web$/.test(r)) die(`the site image's repository ("${r}") must end in the word web: the project's other images are named from it (…web → …stream-api)`);
  return r;
}
// The repository of one of the project's own images (APP_IMAGE_NAMES): the site's, its last `web`
// replaced by the name.
const imageRepository = (name) => webRepository().replace(/web$/, name);
// How one of them is built from the staged release: [Dockerfile, target, context] (the bridge's is
// its own folder; the rest are install/Dockerfile's targets).
const buildArgs = (name, stage) => (name === "ooye" ? [path.join(stage, "install/ooye/Dockerfile"), null, path.join(stage, "install/ooye")]
  : [path.join(stage, "install/Dockerfile"), name, stage]);
// An image's size as a box's disk pays it, in bytes. Docker's containerd image store (Docker 29's
// default, and this machine's when it is new) counts the download AND the unpacked image, which is
// what a box on that store keeps; the classic store counts the unpacked image alone. Measured on a
// lab box (task 74 review S2), a cold pull on the containerd store cost up to 1.36 × the classic
// store's size for the same image (Postgres 628 / 463 MB, the site 550 / 408): a size read on the
// classic store is raised by 1.4 so that a box on either store is asked enough.
let containerdStore;
const onContainerdStore = () => (containerdStore ??= /io\.containerd\.snapshotter/.test(
  execFileSync("docker", ["info", "--format", "{{json .DriverStatus}}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })));
const imageSize = (ref) => {
  const size = Number(execFileSync("docker", ["image", "inspect", ref, "--format", "{{.Size}}"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim());
  return onContainerdStore() ? size : Math.ceil(size * 1.4);
};

// The release's files, as install/release-copy.sh selects them, in <work>/blackbranch-<version>.
function stageTree(work, version) {
  let tree = opt("tree") ? path.resolve(opt("tree")) : undefined;
  if (!tree) {
    tree = path.join(work, "tree"); mkdirSync(tree);
    execFileSync("bash", ["-c", 'git -C "$1" archive "$2" | tar -x -C "$3"', "_", repo, opt("ref") ?? "HEAD", tree]);
  }
  const stage = path.join(work, `blackbranch-${version}`);
  try {
    execFileSync("bash", [path.join(tree, "install/release-copy.sh"), tree, stage], { stdio: ["ignore", "ignore", "inherit"] });
  } catch { die("the release's files could not be selected (release-copy.sh says why above) — nothing was written"); }
  writeFileSync(path.join(stage, "RELEASE"), `${version}\n`);
  return stage;
}

function image() {
  const version = opt("version");
  if (!isVersion(version)) die("--version must be a version like 1.2.3 or 1.2.3-beta.1");
  const tags = Object.fromEntries(APP_IMAGE_NAMES.map((n) => [n, `${imageRepository(n)}:${version}`]));
  // BuildKit only: Docker's classic builder (a CLI without the buildx plugin) keeps every build step as an untagged
  // parent image, and each rebuild left a chain of them behind.
  if (spawnSync("docker", ["buildx", "version"], { stdio: "ignore" }).status !== 0) {
    die("the image step builds with BuildKit: this docker has no buildx plugin (install docker-buildx, or Docker's docker-buildx-plugin) — nothing was built");
  }
  // The commit each image is built from, as a label the pre-release check reads (none from --tree).
  const commit = releaseCommit();
  const label = commit ? ["--label", `io.blackbranch.commit=${commit}`] : [];
  // The images take their distribution's updates when they are built (install/Dockerfile, BB_BUILD_DAY).
  // The day is part of that step, so Docker's cache cannot hand a release an earlier day's updates, and
  // --pull asks the registry for each base image's tag instead of trusting the copy on this machine.
  const fresh = ["--pull", "--build-arg", `BB_BUILD_DAY=${new Date().toISOString().slice(0, 10)}`];
  const work = mkdtempSync(path.join(tmpdir(), "bb-image-"));
  // die() ends the process inside the try below, past its finally (task 106: 90 left in one day's /tmp).
  process.once("exit", () => rmSync(work, { recursive: true, force: true }));
  try {
    const stage = stageTree(work, version);
    // Every image first: a build that fails pushes nothing, so a registry never holds half a release.
    for (const name of APP_IMAGE_NAMES) {
      const [file, target, context] = buildArgs(name, stage);
      process.stdout.write(`building ${tags[name]}\n`);
      // --load: a builder of buildx's docker-container driver keeps what it builds in its own cache unless told to.
      try { execFileSync("docker", ["build", "--load", ...fresh, "-f", file, ...(target ? ["--target", target] : []), ...label, "-t", tags[name], context], { stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, DOCKER_BUILDKIT: "1" } }); }
      catch { die(`${tags[name]} did not build (docker says why above) — nothing was pushed`); }
    }
    const ids = {};
    for (const n of APP_IMAGE_NAMES) {
      const r = spawnSync("docker", ["image", "inspect", tags[n], "--format", "{{.Id}}"], { encoding: "utf8" });
      if (r.status !== 0 || !r.stdout.trim()) die(`built ${tags[n]}, but it is not in Docker's image store: the buildx builder in use did not load it (docker buildx use default, or docker buildx ls to see which is in use), then run this again — nothing was pushed`);
      ids[n] = r.stdout.trim();
    }
    if (!flag("push")) {
      for (const n of APP_IMAGE_NAMES) process.stdout.write(`built ${tags[n]} (image ${ids[n]}, ${imageSize(tags[n])} bytes)\n`);
      process.stdout.write("push them (--push) before cutting the release\n"); return;
    }
    const table = opt("digests") && existsSync(opt("digests")) ? JSON.parse(readFileSync(opt("digests"), "utf8")) : {};
    for (const name of APP_IMAGE_NAMES) {
      const tag = tags[name];
      try { execFileSync("docker", ["push", tag], { stdio: ["ignore", "inherit", "inherit"] }); }
      catch { die(`${tag} could not be pushed (docker says why above)`); }
      const digests = JSON.parse(execFileSync("docker", ["image", "inspect", tag, "--format", "{{json .RepoDigests}}"], { encoding: "utf8" }));
      const d = (digests.find((x) => x.startsWith(`${tag.replace(/:[^/:]+$/, "")}@`)) ?? "").split("@")[1];
      if (!/^sha256:[0-9a-f]{64}$/.test(d ?? "")) die(`pushed ${tag}, but the registry gave no digest`);
      const size = imageSize(tag);
      table[tag] = { digest: d, size };
      process.stdout.write(`pushed ${tag}@${d} (image ${ids[name]}, ${size} bytes)\n`);
    }
    if (opt("digests")) { writeFileSync(path.resolve(opt("digests")), `${JSON.stringify(table, null, 2)}\n`); process.stdout.write(`digests: ${path.resolve(opt("digests"))}\n`); }
  } finally { rmSync(work, { recursive: true, force: true }); }
}

function cut() {
  const version = opt("version"), channel = opt("channel"), keyFile = opt("key"), out = opt("out") && path.resolve(opt("out"));
  if (!isVersion(version)) die("--version must be a version like 1.2.3 or 1.2.3-beta.1");
  if (!["stable", "beta"].includes(channel)) die("--channel must be stable or beta");
  if (!keyFile || !out) die("--key and --out are required");
  const key = readFileSync(keyFile, "utf8");
  const days = Number(opt("expires-days") ?? 30);
  if (!(days >= 1 && days <= 365)) die("--expires-days must be 1–365");
  const table = opt("digests") ? JSON.parse(readFileSync(opt("digests"), "utf8")) : null;
  const commit = releaseCommit();
  if (commit) refuseUnchecked("source", commit);
  else refuseProjectKeyOnRehearsal(key);

  const base = opt("base-url") ?? DEFAULT_BASE_URL;
  if (!/^https?:\/\/[A-Za-z0-9._~:/%-]+$/.test(base)) die("--base-url must be the http(s) address the release's files are served at");
  const appRefs = Object.fromEntries(APP_IMAGE_NAMES.map((n) => [n, `${imageRepository(n)}:${version}`]));
  const work = mkdtempSync(path.join(tmpdir(), "bb-release-"));
  // die() ends the process inside the try below, past its finally (task 106: 90 left in one day's /tmp).
  process.once("exit", () => rmSync(work, { recursive: true, force: true }));
  try {
    const stage = stageTree(work, version);
    // The key a fresh install of this release trusts is the one it ships (install/release-key.pub,
    // read by install.sh): a feed signed by any other key is one those installs refuse. Checked
    // before anything is written to --out.
    const trusted = readFileSync(path.join(stage, "install/release-key.pub"), "utf8").split("\n")[0].trim();
    if (trusted !== publicKeyString(key)) {
      die(`the signing key is not the one this release trusts: --key is ${publicKeyString(key)}, install/release-key.pub is ${trusted || "(empty)"} — nothing was written`);
    }

    // Pin every image by digest, in the files the box reads: the third-party ones where the repo
    // names them by tag, and each of the project's own prebuilt images in place of its build (one
    // set of images for every install: the box pulls them and builds nothing).
    const refs = { ...repoImageRefs(stage), ...appRefs };
    const images = {};
    for (const name of [...new Set([...IMAGE_NAMES, ...APP_IMAGE_NAMES])]) images[name] = `${refs[name]}@${resolveDigest(refs[name], table)}`;
    for (const [legacy, name] of Object.entries(LEGACY_IMAGE_NAMES)) images[legacy] = images[name];
    // Every image the box runs: the project's own and the third-party ones, each as the check saw it.
    if (commit) refuseUnchecked("images", commit, Object.fromEntries([...APP_IMAGE_NAMES, ...THIRD_PARTY_IMAGES].map((n) => [n, images[n].split("@")[1]])));
    const pinned = pinAppImages(readFileSync(path.join(stage, "install/compose.yaml"), "utf8"), images);
    if (pinned.missing.length) die(`install/compose.yaml does not run ${pinned.missing.join(", ")} in the shape the release pins (image: blackbranch/<name>:\${BB_RELEASE:-local} beside its build line) — every image of ours must be pinned`);
    let compose = pinned.text;
    let docker = readFileSync(path.join(stage, "install/Dockerfile"), "utf8");
    for (const name of IMAGE_NAMES.filter((n) => n !== "web")) {
      const esc = refs[name].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
      compose = compose.replace(new RegExp(`(^\\s+image:\\s*)${esc}\\s*$`, "gm"), `$1${images[name]}`);
      docker = docker.replace(new RegExp(`^(FROM\\s+)${esc}(?=\\s)`, "gm"), `$1${images[name]}`).replace(new RegExp(`^(ARG NODE_IMAGE=)${esc}$`, "m"), `$1${images[name]}`)
        .replace(new RegExp(`^(# syntax=)${esc}$`, "m"), `$1${images[name]}`);
    }
    const pins = pinProblems(compose, docker, images);
    // Nothing is left for the box to build: no image named by the release's tag, no build line.
    for (const m of compose.matchAll(/^\s+image:\s*(\S*\$\{BB_RELEASE\S*)\s*$/gm)) pins.push(`${m[1]} would be built on the box`);
    if (/^\s+build:/m.test(compose)) pins.push("a service still has a build line: the box would build it");
    if (pins.length) die(`not every image is pinned:\n  ${pins.join("\n  ")}`);
    // The room each image the box runs takes on its disk (its update pre-flight adds these up).
    const run = new Set([...compose.matchAll(/^\s+image:\s*(\S+@sha256:[0-9a-f]{64})\s*$/gm)].map((m) => m[1]));
    const imageSizes = {}, sized = new Set();
    for (const name of Object.keys(images).sort()) {
      if (!run.has(images[name]) || sized.has(images[name]) || !refs[name]) continue;
      sized.add(images[name]);
      const size = sizeOf(refs[name], images[name], table);
      if (size) imageSizes[name] = size;
      // A box's update pre-flight adds these up: one left out is room it does not ask for.
      else if (!flag("allow-missing-sizes")) die(`no size for ${images[name]} (the --digests table gives none): every image the release runs needs one — give it in the table ({ "digest": …, "size": … }; release.mjs digests --sizes writes them), or cut without --digests — nothing was written`);
    }
    writeFileSync(path.join(stage, "install/compose.yaml"), compose);
    writeFileSync(path.join(stage, "install/Dockerfile"), docker);

    mkdirSync(out, { recursive: true });
    const tarName = `blackbranch-${version}.tar.gz`;
    const tarPath = path.join(out, tarName);
    // Reproducible: sorted names, fixed times and owners, gzip without a timestamp.
    execFileSync("bash", ["-c", 'tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --format=gnu -C "$1" -cf - "$2" | gzip -n -9 > "$3"',
      "_", work, path.basename(stage), tarPath]);
    const tarBytes = readFileSync(tarPath);
    const published = new Date();
    published.setUTCMilliseconds(0);
    const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
    const manifest = {
      schema: 1, product: "blackbranch", version, channel,
      published: iso(published), expires: iso(new Date(published.getTime() + days * 86_400_000)),
      security: flag("security"), notes: opt("notes") ?? "",
      postgresMajor: Number(/:pg(\d+)$/.exec(refs.postgres)?.[1] ?? NaN),
      source: { url: tarName, sha256: createHash("sha256").update(tarBytes).digest("hex"), size: tarBytes.length },
      images,
      ...(Object.keys(imageSizes).length ? { imageSizes } : {}),
      ...(opts("upstream").length ? { upstream: opts("upstream") } : {}),
      ...(opt("owner-playbook") ? { ownerPlaybook: opt("owner-playbook") } : {}),
    };
    const problems = manifestProblems(manifest);
    if (problems.length) die(`the manifest is malformed: ${problems.join("; ")}`);
    const feed = signFeed(manifest, key);
    const opened = openFeed(JSON.stringify(feed), trusted);
    if (!opened.ok) die(`the signed feed does not verify: ${opened.reason}`);
    const installer = stampInstaller(readFileSync(path.join(stage, "install/install.sh"), "utf8"),
      { version, sha256: manifest.source.sha256, size: manifest.source.size, base, channel });
    const installerName = channel === "stable" ? "install.sh" : `install-${channel}.sh`;
    if (installer === undefined) die(`this release's install.sh cannot name its channel (no BOOTSTRAP_CHANNEL stamp line): ${installerName} would install boxes that follow stable`);
    writeFileSync(path.join(out, `${channel}.json`), `${JSON.stringify(feed, null, 2)}\n`);
    writeFileSync(path.join(out, `blackbranch-${version}.manifest.json`), `${JSON.stringify(manifest, null, 2)}\n`);
    if (installer === null) process.stdout.write(`note: this release's install.sh has no one-line form (no stamp lines): ${installerName} not written\n`);
    else {
      // The one-line installer is what a new box runs before it trusts anything, so it travels with
      // its sha256 and a signature by the same key, both published in a second place (the public
      // repository's release on GitHub) as well as beside it on the site.
      const bytes = Buffer.from(installer, "utf8");
      const sig = signInstaller(bytes, key);
      const checked = verifyInstaller(bytes, sig, trusted);
      if (!checked.ok) die(`the installer's signature does not verify: ${checked.reason}`);
      writeFileSync(path.join(out, installerName), installer, { mode: 0o644 });
      writeFileSync(path.join(out, `${installerName}.sha256`), sha256Line(bytes, installerName), { mode: 0o644 });
      writeFileSync(path.join(out, `${installerName}.sig`), sig, { mode: 0o644 });
    }
    process.stdout.write(`release ${version} (${channel}${manifest.security ? ", security" : ""}): ${tarName} ${manifest.source.size} bytes, sha256 ${manifest.source.sha256}\n`
      + `signed by ${publicKeyString(key)}\nfeed: ${path.join(out, `${channel}.json`)}\n`);
    if (installer !== null) {
      const files = [installerName, `${installerName}.sha256`, `${installerName}.sig`].map((f) => path.join(out, f));
      process.stdout.write(`installer: ${installerName}, its sha256 and its signature (key ${sshFingerprint(trusted)})\n`
        + "the second place, the GitHub release, is published by a person once the tag is public:\n"
        + `  gh release create v${version} --repo ${GITHUB_REPO} --verify-tag --latest --title "Black Branch ${version}" --notes-file <notes> \\\n    ${files.join(" ")}\n`);
    }
  } finally { rmSync(work, { recursive: true, force: true }); }
}

// The release's install.sh with its stamp lines filled (install.sh section 0): null when the
// release's installer has none (a release from before the one-line form); undefined when it cannot
// carry a channel other than stable (from before BOOTSTRAP_CHANNEL) — a beta box would follow stable.
function stampInstaller(text, { version, sha256, size, base, channel }) {
  const lines = { BOOTSTRAP_VERSION: version, BOOTSTRAP_SHA256: sha256, BOOTSTRAP_SIZE: String(size), BOOTSTRAP_BASE: base.replace(/\/+$/, "") };
  let t = text;
  for (const [k, v] of Object.entries(lines)) {
    const re = new RegExp(`^${k}=""$`, "m");
    if (!re.test(t)) return null;
    t = t.replace(re, `${k}="${v}"`);
  }
  const re = /^BOOTSTRAP_CHANNEL=""$/m;
  if (re.test(t)) return t.replace(re, `BOOTSTRAP_CHANNEL="${channel}"`);
  return channel === "stable" ? t : undefined;
}

function digests() {
  const tree = opt("tree") && path.resolve(opt("tree"));
  if (!tree || !existsSync(path.join(tree, "install/compose.yaml"))) die("--tree <dir> must be a release or checkout (it has no install/compose.yaml)");
  const table = {};
  for (const ref of Object.values(repoImageRefs(tree))) {
    const digest = resolveDigest(ref, null);
    // --sizes: each image's size on a box's disk too (pulled here when this machine has none), for cut.
    table[ref] = flag("sizes") ? { digest, size: sizeOf(ref, `${ref}@${digest}`, null) } : digest;
  }
  const text = `${JSON.stringify(table, null, 2)}\n`;
  if (opt("out")) writeFileSync(path.resolve(opt("out")), text);
  else process.stdout.write(text);
}

function keygen() {
  const out = opt("out");
  if (!out) die("--out <dir> is required");
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const priv = path.join(out, "release-signing.key");
  if (existsSync(priv)) die(`${priv} exists — a signing key is never replaced by accident`);
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" });
  writeFileSync(priv, pem, { mode: 0o600 });
  chmodSync(priv, 0o600);
  writeFileSync(path.join(out, "release-key.pub"), `${publicKeyString(pem)}\n`);
  if ((statSync(priv).mode & 0o077) !== 0) die("the signing key is readable by others");
  process.stdout.write(`signing key: ${priv} (mode 600 — back it up offline)\npublic key:  ${publicKeyString(pem)}\n`);
}

// The installer beside its two files: the sha256 line names it and matches, the signature is the key's.
function verifyInstallerFiles(file, key) {
  const name = path.basename(file);
  for (const f of [file, `${file}.sha256`, `${file}.sig`]) if (!existsSync(f)) die(`${path.basename(f)} is missing`);
  const bytes = readFileSync(file);
  if (readFileSync(`${file}.sha256`, "utf8") !== sha256Line(bytes, name)) die(`${name}.sha256 does not match ${name}`);
  const r = verifyInstaller(bytes, readFileSync(`${file}.sig`, "utf8"), key);
  if (!r.ok) die(`${name}.sig: ${r.reason}`);
  process.stdout.write(`ok: ${name} matches its sha256 and is signed by the release key (${sshFingerprint(key)})\n`);
}

function readKey() {
  let key = opt("key") ?? "";
  if (existsSync(key)) key = readFileSync(key, "utf8").split("\n")[0].trim();
  return key;
}

function sshKey() {
  const key = readKey();
  let line;
  try { line = `${allowedSignersLine(key)}\n# ${sshFingerprint(key)}\n`; } catch { die("--key must be ed25519:<base64>, or a file holding it (install/release-key.pub)"); }
  process.stdout.write(line);
}

function verify() {
  const key = readKey();
  if (opt("installer")) { verifyInstallerFiles(opt("installer"), key); return; }
  const r = openFeed(readFileSync(opt("feed"), "utf8"), key);
  if (!r.ok) die(r.reason);
  process.stdout.write(`ok: ${r.manifest.version} (${r.manifest.channel}${r.manifest.security ? ", security" : ""}), published ${r.manifest.published}, expires ${r.manifest.expires}\n`);
  if (opt("same-release")) {
    const prev = openFeed(readFileSync(opt("same-release"), "utf8"), key);
    if (!prev.ok) die(`the earlier feed: ${prev.reason}`);
    const p = resignProblems(prev.manifest, r.manifest);
    if (p.length) die(`not the same release as the feed published ${prev.manifest.published}: ${p.join(", ")}`);
    process.stdout.write(`ok: the same release as the feed published ${prev.manifest.published}, signed again (only published and expires changed)\n`);
  }
}

// A feed read from a file, or from an https address (a test's local server: http on 127.0.0.1): one
// deadline for the whole read and a size cap, so a stalled or endless answer stops. → text, or throws
// an Error whose message is one of a few fixed sentences.
const FEED_CAP = 262_144;
async function readFeedFrom(where) {
  if (!/^https?:\/\//.test(where)) return readFileSync(where, "utf8");
  if (!/^https:\/\/[A-Za-z0-9._~:/%-]+$/.test(where) && !/^http:\/\/127\.0\.0\.1(:\d{1,5})?\/[A-Za-z0-9._~/%-]*$/.test(where)) {
    throw new Error("the feed's address is not an https address");
  }
  let res;
  try { res = await fetch(where, { redirect: "error", signal: AbortSignal.timeout(20_000) }); } catch { throw new Error("the feed did not answer"); }
  if (!res.ok) throw new Error(`the feed answered HTTP ${res.status}`);
  const parts = []; let n = 0;
  try {
    for await (const chunk of res.body) {
      n += chunk.length;
      if (n > FEED_CAP) throw new Error("cap");
      parts.push(chunk);
    }
  } catch (e) { throw new Error(e.message === "cap" ? "the feed is not a release feed" : "the feed did not answer"); }
  return Buffer.concat(parts).toString("utf8");
}

async function resign() {
  const keyFile = opt("key"), out = opt("out") && path.resolve(opt("out"));
  if (!keyFile || !out) die("--key and --out are required");
  if (Boolean(opt("from")) === Boolean(opt("feed"))) die("name the published release once: --from <its release dir> or --feed <its feed, a file or its https address>");
  const days = Number(opt("expires-days") ?? 30);
  if (!(days >= 1 && days <= 365)) die("--expires-days must be 1–365");
  if (existsSync(out) && (!statSync(out).isDirectory() || readdirSync(out).length)) die(`${out} is not empty: --out must be a new folder (everything in it is published)`);
  const key = readFileSync(keyFile, "utf8");
  let signer;
  try { signer = publicKeyString(key); } catch { die("--key is not an ed25519 private key (PEM)"); }

  let text, dir = null;
  if (opt("from")) {
    dir = path.resolve(opt("from"));
    const feeds = ["stable.json", "beta.json"].filter((f) => existsSync(path.join(dir, f)));
    if (feeds.length !== 1) die(`${dir} holds ${feeds.length ? "both channel feeds" : "no channel feed (stable.json or beta.json)"}: name the one with --feed <file>`);
    text = readFileSync(path.join(dir, feeds[0]), "utf8");
  } else {
    try { text = await readFeedFrom(opt("feed")); } catch (e) { die(`${e.message} — nothing was written`); }
  }
  const opened = openFeed(text, signer);
  if (!opened.ok) die(`the published feed does not open with the signing key: ${opened.reason} — nothing was written`);
  const prev = opened.manifest;

  // The key the release trusts: its own tarball's install/release-key.pub when the folder holds it
  // (checked against the feed first), else this checkout's.
  let trusted, where;
  const tar = dir && /^[A-Za-z0-9._-]+$/.test(prev.source.url) ? path.join(dir, prev.source.url) : null;
  if (tar && existsSync(tar)) {
    const bytes = readFileSync(tar);
    if (bytes.length !== prev.source.size || createHash("sha256").update(bytes).digest("hex") !== prev.source.sha256) {
      die(`${prev.source.url} is not the tarball the feed names (its size or sha256 differs) — nothing was written`);
    }
    try {
      trusted = execFileSync("tar", ["-xzOf", tar, `blackbranch-${prev.version}/install/release-key.pub`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n")[0].trim();
    } catch { die(`${prev.source.url} holds no install/release-key.pub — nothing was written`); }
    where = "install/release-key.pub in its tarball";
  } else {
    trusted = readFileSync(path.join(repo, "install/release-key.pub"), "utf8").split("\n")[0].trim();
    where = "install/release-key.pub in this checkout";
  }
  if (trusted !== signer) die(`the signing key is not the one this release trusts: --key is ${signer}, ${where} is ${trusted || "(empty)"} — nothing was written`);

  const now = new Date(); now.setUTCMilliseconds(0);
  if (!(now.getTime() > Date.parse(prev.published))) die(`this computer's clock (${now.toISOString()}) is not later than the feed's published ${prev.published}: check the clock — nothing was written`);
  const iso = (d) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
  // The published manifest, its own field order, with the two dates replaced in place.
  const next = { ...prev, published: iso(now), expires: iso(new Date(now.getTime() + days * 86_400_000)) };
  const problems = [...manifestProblems(next), ...resignProblems(prev, next)];
  if (problems.length) die(`the re-signed manifest is not the same release: ${problems.join("; ")} — nothing was written`);
  const feed = signFeed(next, key);
  const check = openFeed(JSON.stringify(feed), trusted);
  if (!check.ok || resignProblems(prev, check.manifest).length) die("the re-signed feed does not verify as the same release — nothing was written");
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, `${prev.channel}.json`), `${JSON.stringify(feed, null, 2)}\n`, { mode: 0o644 });
  process.stdout.write(`re-signed ${prev.version} (${prev.channel}): published ${next.published}, expires ${next.expires} — the same tarball, images and notes as the feed published ${prev.published}\n`
    + `signed by ${signer}\nfeed: ${path.join(out, `${prev.channel}.json`)} (the only file: the tarball, the installer and its two files stay as published)\n`
    + "publish it from the project site's repository (the feed only; checked against the live feed first, uploaded, then read back):\n"
    + `  tools/release-publish.sh --feed-only ${out}\n`);
}

// How long the live feed has left: one line, and the exit code says how urgent (see the header).
const DAY = 86_400_000;
const when = (iso) => iso.replace("T", " ").replace(/:\d{2}Z$/, " UTC");
function feedAgeLine(r, now = Date.now()) {
  if (!r.ok) return { level: 3, line: `release feed: could not read the ${r.channel} feed (${r.reason}) — when it expires is unknown` };
  const left = Date.parse(r.expires) - now;
  const what = `the ${r.channel} feed (${r.version})`;
  const fix = "k signs it again: node tools/release.mjs resign (vault systems/release.md)";
  if (left <= 0) return { level: 2, line: `🔴 RELEASE FEED EXPIRED: ${what} expired ${when(r.expires)}; no server takes an update (the Doctor shows the update feed red) until ${fix}` };
  const days = Math.floor(left / DAY);
  const inN = days === 0 ? "in less than a day" : `in ${days} day${days === 1 ? "" : "s"}`;
  if (left <= 7 * DAY) return { level: 2, line: `🔴 RELEASE FEED EXPIRES ${inN.toUpperCase()}: ${what}, at ${when(r.expires)}; after that no server takes an update (the Doctor shows the update feed red) — ${fix}` };
  if (left <= 14 * DAY) return { level: 1, line: `release feed: ${what} expires ${inN} (${when(r.expires)}) — ${fix}` };
  return { level: 0, line: `release feed: ${what} expires ${when(r.expires)}, ${inN}` };
}

async function feedAge() {
  const channel = opt("channel") ?? "beta";
  if (!["stable", "beta"].includes(channel)) die("--channel must be stable or beta");
  const cache = opt("cache") && path.resolve(opt("cache"));
  let r;
  if (flag("cached")) {
    try { r = JSON.parse(readFileSync(cache, "utf8")); } catch { r = { ok: false, channel, reason: "no check has run yet" }; }
    if (!r || typeof r !== "object" || (r.ok === true && !(typeof r.expires === "string" && Date.parse(r.expires) > 0))) r = { ok: false, channel, reason: "the last check left nothing readable" };
    if (!r.ok && typeof r.at === "string") r.reason = `${r.reason}; tried ${when(r.at)}`;
  } else {
    const key = opt("key") ? readKey() : readFileSync(path.join(repo, "install/release-key.pub"), "utf8").split("\n")[0].trim();
    const at = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    try {
      const o = openFeed(await readFeedFrom(opt("feed") ?? `${DEFAULT_BASE_URL}/${channel}.json`), key);
      r = o.ok ? { ok: true, channel: o.manifest.channel, version: o.manifest.version, published: o.manifest.published, expires: o.manifest.expires, at }
        : { ok: false, channel, reason: o.reason, at };
    } catch (e) { r = { ok: false, channel, reason: e.code === "ENOENT" ? "the feed file is not there" : e.message, at }; }
    if (cache) { mkdirSync(path.dirname(cache), { recursive: true }); writeFileSync(`${cache}.new`, `${JSON.stringify({ v: 1, ...r })}\n`); renameSync(`${cache}.new`, cache); }
  }
  const { level, line } = feedAgeLine({ ...r, channel: r.channel ?? channel });
  if (level > 0 || !flag("quiet-when-fine")) process.stdout.write(`${line}\n`);
  process.exitCode = level;
}

if (cmd === "cut") cut();
else if (cmd === "resign") await resign();
else if (cmd === "feed-age") await feedAge();
else if (cmd === "image") image();
else if (cmd === "keygen") keygen();
else if (cmd === "verify") verify();
else if (cmd === "digests") digests();
else if (cmd === "ssh-key") sshKey();
else die("usage: release.mjs keygen|image|cut|resign|feed-age|digests|verify|ssh-key … (see the header)");
