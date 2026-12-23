// The update channel. Run: node --test install/
//
// What they hold: the feed verifies only with the box's own key and only over the exact signed
// bytes; the manifest's schema is strict; versions order as semver; a downgrade, a Postgres major
// change, an expired feed and another channel's feed are each refused; every third-party image is
// pinned by digest; the release tool cuts a reproducible, pinned, owner-free source tarball and a
// feed that verifies; and `blackbranch update` itself, run against a real HTTP feed with stub
// releases (their `blackbranch` logs what the updater asks of it) and a stand-in docker: the order
// of an update, the rollback when the next release's health check fails (the release, .env and the
// data's snapshot put back), the refusals that change nothing, the security release that waits
// while the stream is live, and the Admin Panel's request.
import { test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync, createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  appendFileSync, closeSync, constants, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync,
  writeFileSync, writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compareVersions, decide, manifestProblems, openFeed, pinProblems, pinAppImages, publicKeyString, resignProblems, signFeed, APP_IMAGE_NAMES, IMAGE_NAMES } from "./update/release.mjs";
import { DOCTOR } from "../config/doctor.mjs";
import { standIn, ended, deadline, killTree } from "./scratch-home.mjs";

// These cases run from UPDATE_SHARDS files, update-<n>.test.mjs, each taking every n-th case in this file's
// order: one file of ~130 cases that mostly wait on stand-ins took ~9 minutes of CI's install job by itself,
// one after another, while the runner's other workers sat idle. A shard file sets globalThis.BB_UPDATE_SHARD.
export const UPDATE_SHARDS = 4;
const SHARD = globalThis.BB_UPDATE_SHARD;
if (!Number.isInteger(SHARD) || SHARD < 0 || SHARD >= UPDATE_SHARDS) throw new Error("update.test.cases.mjs runs from install/update-<n>.test.mjs (it sets BB_UPDATE_SHARD)");
let order = 0;
export const registered = { mine: 0, all: 0 };
const test = (...a) => { registered.all++; if (order++ % UPDATE_SHARDS !== SHARD) return undefined; registered.mine++; return nodeTest(...a); };
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const read = (rel) => readFileSync(path.join(here, rel), "utf8");
// The next free .env migration number after this tree's own, for a made-up release that renames a key.
const NEXT_ENV = String(Number(readFileSync(path.join(here, ".env.example"), "utf8").match(/^BB_ENV_VERSION=(\d+)$/m)[1]) + 1).padStart(3, "0");
const D = (c) => `sha256:${c.repeat(64).slice(0, 64)}`;

const keyPair = () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" });
  return { pem, pub: publicKeyString(pem) };
};
const KEY = keyPair();
const OTHER = keyPair();

const IMAGES = {
  // The bundle names the database image by digest already (install/compose.yaml); the cut keeps it.
  postgres: "pgvector/pgvector:pg18@sha256:38681dc6eaf55308e2a4c6de392d131652dcfac70e1263e35cd9b5ea3fe39782", synapse: `ghcr.io/element-hq/synapse:v1.167.1@${D("2")}`,
  mas: `ghcr.io/element-hq/matrix-authentication-service:1.31.1@${D("3")}`, caddy: `caddy:2.11.9-alpine@${D("4")}`,
  cloudflared: `cloudflare/cloudflared:2026.11.2@${D("5")}`,
  // So does install/Dockerfile the Go image its restic stage is built from (the manifest's `restic`).
  restic: "golang:1.27.5-trixie@sha256:0927a69e8e51ee2a7c8a9eebd81faf0dc9b363f3192a7e84f8c9b41635565f3c", node: `node:26.15.1-trixie-slim@${D("8")}`, dockerfile: `docker/dockerfile:1@${D("9")}`,
  // The site's prebuilt image: a test registry's repository, tagged with the release.
  web: `localhost/blackbranch/web:1.2.0@${D("a")}`,
};
const WEB_REPO = "localhost/blackbranch/web";
// The project's other images, named from the site's repository (tools/release.mjs imageRepository).
const APP_REF = (name, version = "1.2.0") => `localhost/blackbranch/${name}:${version}`;
const APP_DIGEST = { web: D("a"), "stream-api": D("b"), "stream-ingest": D("c"), backup: D("d"), ooye: D("e") };
const APP_IMAGES = Object.fromEntries(APP_IMAGE_NAMES.map((n) => [n, `${APP_REF(n)}@${APP_DIGEST[n]}`]));
const manifest = (over = {}) => ({
  schema: 1, product: "blackbranch", version: "1.2.0", channel: "stable",
  published: "2026-10-01T00:00:00Z", expires: "2099-01-01T00:00:00Z", security: false, notes: "Fixes.",
  postgresMajor: 18, source: { url: "blackbranch-1.2.0.tar.gz", sha256: "a".repeat(64), size: 1000 }, images: { ...IMAGES }, ...over,
});

// ── the feed and the manifest ────────────────────────────────────────────────────────────────
test("the feed opens only with the box's key, over the exact bytes that were signed", () => {
  const feed = signFeed(manifest(), KEY.pem);
  const ok = openFeed(JSON.stringify(feed), KEY.pub);
  assert.equal(ok.ok, true); assert.equal(ok.manifest.version, "1.2.0");
  assert.equal(openFeed(JSON.stringify(feed), OTHER.pub).reason, "the feed is signed by a key this box does not trust");
  // One byte of the payload changed (the version), the signature kept.
  const body = Buffer.from(feed.payload, "base64").toString("utf8").replace('"1.2.0"', '"9.9.9"');
  const tampered = { ...feed, payload: Buffer.from(body).toString("base64") };
  assert.equal(openFeed(JSON.stringify(tampered), KEY.pub).reason, "the feed's signature does not verify");
  // A signature over the same bytes with another payload type (the PAE binds it).
  assert.equal(openFeed(JSON.stringify({ ...feed, payloadType: "application/json" }), KEY.pub).reason, "the feed is not a release feed");
  // Signed by another key, relabelled with this box's key id.
  const forged = signFeed(manifest(), OTHER.pem);
  forged.signatures[0].keyid = feed.signatures[0].keyid;
  assert.equal(openFeed(JSON.stringify(forged), KEY.pub).reason, "the feed's signature does not verify");
  assert.equal(openFeed("x".repeat(300_000), KEY.pub).reason, "the feed is not a release feed");
  assert.equal(openFeed(JSON.stringify(feed), "ed25519:short").reason, "this box has no usable release key (BB_RELEASE_KEY)");
  // A well-signed manifest that breaks the schema is still refused.
  assert.match(openFeed(JSON.stringify(signFeed(manifest({ version: "latest" }), KEY.pem)), KEY.pub).reason, /malformed \(version\)/);
  // A field (or an image) this box does not know is ignored: a later release can add one without
  // stranding older boxes; a change they must not miss bumps `schema`, which they refuse.
  assert.equal(openFeed(JSON.stringify(signFeed(manifest({ minimumFrom: "1.0.0", images: { ...IMAGES, valkey: `valkey/valkey:8@${D("a")}` } }), KEY.pem)), KEY.pub).ok, true);
  // A pilot's private registry with a port: the site's image from it is accepted.
  assert.equal(openFeed(JSON.stringify(signFeed(manifest({ images: { ...IMAGES, web: `localhost:5000/blackbranch/web:1.2.0@${D("a")}` } }), KEY.pem)), KEY.pub).ok, true);
  assert.match(openFeed(JSON.stringify(signFeed(manifest({ schema: 2 }), KEY.pem)), KEY.pub).reason, /malformed \(schema\)/);
});

test("the manifest's schema is strict: every field, and every image pinned by digest", () => {
  assert.deepEqual(manifestProblems(manifest()), []);
  const bad = [
    [{ schema: 2 }, "schema"], [{ product: "other" }, "product"], [{ version: "1.2" }, "version"], [{ version: "01.2.3" }, "version"],
    [{ version: "1.2.3+build" }, "version"], [{ channel: "nightly" }, "channel"], [{ published: "yesterday" }, "published"],
    [{ expires: "2026-09-01T00:00:00Z" }, "expires"], [{ security: "yes" }, "security"], [{ notes: "n".repeat(2001) }, "notes"],
    [{ postgresMajor: 18.5 }, "postgresMajor"], [{ source: { url: "../x.tar.gz", sha256: "a".repeat(64), size: 1 } }, "source.url"],
    [{ source: { url: "x.tar.gz", sha256: "A".repeat(64), size: 1 } }, "source.sha256"], [{ source: { url: "x.tar.gz", sha256: "a".repeat(64), size: 0 } }, "source.size"],
    [{ images: { ...IMAGES, synapse: "ghcr.io/element-hq/synapse:v1.167.1" } }, "images.synapse"],
    [{ images: Object.fromEntries(Object.entries(IMAGES).filter(([k]) => k !== "dockerfile")) }, "images: no dockerfile"],
    [{ images: { ...IMAGES, extra: "caddy:2" } }, "images.extra"],
    [{ images: { ...IMAGES, web: `localhost:99999x/blackbranch/web@${D("a")}` } }, "images.web"],
    [{ postgresMajor: 19 }, "images.postgres: not the release's Postgres major"],
    [{ ownerPlaybook: "main" }, "ownerPlaybook"],
  ];
  for (const [over, problem] of bad) assert.ok(manifestProblems(manifest(over)).includes(problem), `${JSON.stringify(over)} → ${problem}`);
  assert.deepEqual(IMAGE_NAMES.slice().sort(), Object.keys(IMAGES).sort());
});

test("versions order as semver, and the box refuses a downgrade, a Postgres major change, an expired or another channel's feed", () => {
  const order = ["0.0.1", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0", "1.0.1", "1.1.0", "2.0.0"];
  for (let i = 0; i < order.length; i++) for (let j = 0; j < order.length; j++) {
    assert.equal(compareVersions(order[i], order[j]), Math.sign(i - j), `${order[i]} vs ${order[j]}`);
  }
  assert.equal(compareVersions("not-a-version", "0.0.1"), -1, "a box with no version (a checkout) takes any release");
  const at = { channel: "stable", postgresMajor: 18, now: new Date("2026-10-11T00:00:00Z") };
  assert.equal(decide(manifest(), { ...at, current: "1.1.9" }).decision, "newer");
  assert.equal(decide(manifest(), { ...at, current: "1.2.0" }).decision, "same");
  assert.equal(decide(manifest(), { ...at, current: "1.3.0" }).decision, "older", "a downgrade is never applied");
  assert.equal(decide(manifest(), { ...at, current: "1.2.0-beta.1" }).decision, "newer");
  const pg = decide(manifest({ postgresMajor: 19, images: { ...IMAGES, postgres: `pgvector/pgvector:pg19@${D("1")}` } }), { ...at, current: "1.1.0" });
  assert.equal(pg.decision, "refused"); assert.match(pg.refuse, /Postgres 19 and this box runs Postgres 18: a Postgres major upgrade is never part of a normal update/);
  const exp = decide(manifest({ expires: "2026-10-05T00:00:00Z" }), { ...at, current: "1.1.0" });
  assert.equal(exp.unread, true); assert.match(exp.refuse, /expired/);
  const beta = decide(manifest({ channel: "beta" }), { ...at, current: "1.1.0" });
  assert.equal(beta.unread, true); assert.match(beta.refuse, /the feed for stable carries a beta release/);
});

test("pins: every third-party image in the Compose file and the Dockerfile is the manifest's, by digest", () => {
  const pinnedCompose = (c) => c.replace(/^(\s+image:\s*)(\S+)$/gm, (m, a, ref) => {
    const hit = Object.values(IMAGES).find((r) => r.startsWith(`${ref}@`)); return hit ? `${a}${hit}` : m;
  });
  const pinnedDocker = (d) => d.replace(/^(FROM\s+|# syntax=)(\S+)/gm, (m, a, ref) => { const hit = Object.values(IMAGES).find((r) => r.startsWith(`${ref}@`)); return hit ? `${a}${hit}` : m; })
    .replace(/^ARG NODE_IMAGE=(\S+)$/m, (m, ref) => `ARG NODE_IMAGE=${Object.values(IMAGES).find((r) => r.startsWith(`${ref}@`)) ?? ref}`);
  const pinned = pinAppImages(pinnedCompose(read("compose.yaml")), APP_IMAGES), compose = pinned.text, docker = pinnedDocker(read("Dockerfile"));
  assert.deepEqual(pinned.missing, [], "every image of ours has the shape the release pins");
  assert.doesNotMatch(compose, /^\s+build:/m, "a release's images are pulled, never built on the box");
  assert.doesNotMatch(compose, /BB_RELEASE:-local/, "no service runs an image tagged for a build here");
  for (const [svc, name] of [["web", "web"], ["stream-api", "stream-api"], ["stream-ingest", "stream-ingest"], ["backup", "backup"], ["backup-verify", "backup"], ["backup-restore", "backup"], ["ooye", "ooye"], ["ooye-janitor", "ooye"]]) {
    assert.match(compose, new RegExp(`\n  ${svc}:\n(?: {4}[^\n]*\n)*? {4}image: ${APP_IMAGES[name].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}\n`), `${svc} runs the ${name} image by digest`);
  }
  assert.deepEqual(pinProblems(compose, docker, { ...IMAGES, ...APP_IMAGES }), [], "the repo's own files, pinned, are consistent (stage names are not images)");
  assert.deepEqual(pinAppImages("services:\n  web:\n    image: blackbranch/web:${BB_RELEASE:-local}\n", APP_IMAGES).missing, ["stream-api", "stream-ingest", "backup", "ooye"], "a file that lacks one says which");
  assert.match(pinProblems(read("compose.yaml"), docker, IMAGES).join("\n"), /ghcr\.io\/element-hq\/synapse:v1\.167\.1 is not pinned by digest/, "the repo itself pins tags only");
  assert.match(pinProblems(compose, docker, { ...IMAGES, ...APP_IMAGES, caddy: `caddy:2.11.9-alpine@${D("b")}` }).join("\n"), /is not in the manifest/);
  assert.match(pinProblems(compose, docker.replace(/^# syntax=.*$/m, "# syntax=docker/dockerfile:1"), { ...IMAGES, ...APP_IMAGES }).join("\n"), /docker\/dockerfile:1 is not pinned by digest/, "the build's frontend is pinned too");
  assert.match(pinProblems(pinnedCompose(read("compose.yaml")), docker, IMAGES).join("\n"), /localhost\/blackbranch\/web:1\.2\.0@\S+ \(manifest\) is used by neither file/, "the site's image must be the one compose names");
});

// ── the release tool ─────────────────────────────────────────────────────────────────────────
// A small tree in the shape release-copy.sh takes; `stub` replaces install/blackbranch. Its trust
// root (install/release-key.pub) is the test key's, `trust` another — never the project's own.
function miniTree(dir, { stub = null, envExample = null, migrations = {}, trust = KEY.pub } = {}) {
  mkdirSync(dir, { recursive: true });
  cpSync(path.join(root, "install"), path.join(dir, "install"), { recursive: true });
  writeFileSync(path.join(dir, "install/release-key.pub"), `${trust}\n`);
  cpSync(path.join(root, "config"), path.join(dir, "config"), { recursive: true });
  mkdirSync(path.join(dir, "migrations/baseline"), { recursive: true });
  writeFileSync(path.join(dir, "migrations/baseline/schema.sql"), "-- baseline: the schema up to v144\n");
  writeFileSync(path.join(dir, "migrations/baseline/seed.sql"), "\n");
  mkdirSync(path.join(dir, "stream-api/owner"), { recursive: true });
  writeFileSync(path.join(dir, "stream-api/index.js"), "// app\n");
  writeFileSync(path.join(dir, "stream-api/owner/secret.js"), "// owner-only\n");
  writeFileSync(path.join(dir, "install/.env.local"), "NOT_SHIPPED=1\n");
  if (stub !== null) writeFileSync(path.join(dir, "install/blackbranch"), stub, { mode: 0o755 });
  if (envExample !== null) writeFileSync(path.join(dir, "install/.env.example"), envExample);
  for (const [name, body] of Object.entries(migrations)) writeFileSync(path.join(dir, "install/migrations", name), body, { mode: 0o755 });
  return dir;
}
// The site's image is tagged with each release's version: the table names it for the one cut.
// An option in `extra` comes first, so it wins over the defaults below (e.g. "--channel", "beta").
// Every image of ours too, with the size the image step records (bytes).
// The database image is pinned in the bundle itself: the cut looks its size up under the full pinned ref.
const digestTable = (version) => ({ ...Object.fromEntries(Object.values(IMAGES).map((r) => r.split("@")).map(([ref, d]) => [ref, d])), [IMAGES.postgres]: IMAGES.postgres.split("@")[1],
  ...Object.fromEntries(APP_IMAGE_NAMES.map((n) => [APP_REF(n, version), { digest: APP_DIGEST[n], size: 100_000_000 }])) });
// The default table gives no size for the third-party images (as `digests` without --sizes), so the
// default cut says --allow-missing-sizes; a test that passes its own table decides for itself.
function cut(tree, out, version, extra = [], given = null) {
  const table = given ?? digestTable(version);
  const work = mkdtempSync(path.join(tmpdir(), "bb-cut-"));
  const keyFile = path.join(work, "k.pem"), digests = path.join(work, "d.json");
  writeFileSync(keyFile, KEY.pem, { mode: 0o600 }); writeFileSync(digests, JSON.stringify(table));
  try {
    return execFileSync(process.execPath, [path.join(root, "tools/release.mjs"), "cut", ...extra, "--version", version, "--channel", "stable", "--key", keyFile,
      "--out", out, "--tree", tree, "--digests", digests, "--web-image", WEB_REPO, "--notes", `Release ${version}.`, ...(given ? [] : ["--allow-missing-sizes"])], { encoding: "utf8" });
  } finally { rmSync(work, { recursive: true, force: true }); }
}

test("the release tool cuts a reproducible tarball in the public cut's shape, pinned, with a feed that verifies", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-tool-"));
  try {
    const tree = miniTree(path.join(work, "tree"));
    const out1 = path.join(work, "o1"), out2 = path.join(work, "o2");
    cut(tree, out1, "1.2.0"); cut(tree, out2, "1.2.0");
    const tar = (o) => readFileSync(path.join(o, "blackbranch-1.2.0.tar.gz"));
    assert.equal(createHash("sha256").update(tar(out1)).digest("hex"), createHash("sha256").update(tar(out2)).digest("hex"), "reproducible");
    const opened = openFeed(read(path.relative(here, path.join(out1, "stable.json"))), KEY.pub);
    assert.equal(opened.ok, true, opened.reason);
    assert.equal(opened.manifest.source.sha256, createHash("sha256").update(tar(out1)).digest("hex"));
    assert.equal(opened.manifest.source.size, tar(out1).length);
    // The bridge's old name rides along as the node image: a 0.1.0-preview box's verifier requires it.
    // Every image of ours is pinned beside the third-party ones.
    assert.deepEqual(opened.manifest.images, { ...IMAGES, ...APP_IMAGES, "mautrix-discord": IMAGES.node });
    // The size of each image the release's compose runs (ours from the image step's table; the
    // third-party ones' only when the table gives one — a real cut reads every one from Docker).
    assert.deepEqual(opened.manifest.imageSizes, Object.fromEntries(APP_IMAGE_NAMES.map((n) => [n, 100_000_000]).sort()));
    const names = execFileSync("tar", ["-tzf", path.join(out1, "blackbranch-1.2.0.tar.gz")], { encoding: "utf8" }).split("\n").filter(Boolean);
    assert.ok(names.every((n) => n.startsWith("blackbranch-1.2.0/")), "one top folder");
    assert.ok(names.includes("blackbranch-1.2.0/RELEASE") && names.includes("blackbranch-1.2.0/install/update/release.mjs"));
    assert.ok(!names.some((n) => /\/owner\//.test(n)), "no owner folder");
    // The tests' fixtures (an old release's host command among them) never reach a server.
    assert.ok(existsSync(path.join(tree, "install/fixtures/preview5/blackbranch")), "the tree has them");
    assert.deepEqual(names.filter((n) => n.includes("/install/fixtures")), [], "a release has no install/fixtures/");
    assert.ok(!names.some((n) => /\.env(\.|$)/.test(n.split("/").pop()) && !n.endsWith(".env.example")), "no .env file but the example");
    const x = path.join(work, "x"); mkdirSync(x);
    execFileSync("tar", ["-xzf", path.join(out1, "blackbranch-1.2.0.tar.gz"), "-C", x, "--strip-components=1"]);
    assert.equal(readFileSync(path.join(x, "RELEASE"), "utf8"), "1.2.0\n");
    const shipped = readFileSync(path.join(x, "install/compose.yaml"), "utf8");
    assert.deepEqual(pinProblems(shipped, readFileSync(path.join(x, "install/Dockerfile"), "utf8"), { ...IMAGES, ...APP_IMAGES }), []);
    assert.doesNotMatch(shipped, /^\s+build:|BB_RELEASE:-local/m, "the release's compose builds nothing on the box");
    assert.ok(names.includes("blackbranch-1.2.0/install/ooye/Dockerfile") && names.includes("blackbranch-1.2.0/install/ooye/entrypoint.js"), "the bridge's source ships");
    // A digest the registry (here: the table) does not give is a refusal, not an unpinned release.
    const bad = spawnSync(process.execPath, [path.join(root, "tools/release.mjs"), "cut", "--version", "1.2.1", "--channel", "stable", "--key", "/nonexistent", "--out", out1, "--tree", tree], { encoding: "utf8" });
    assert.notEqual(bad.status, 0);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("the release tool refuses a release that lacks one of the project's images: no digest for it, or a compose that does not run it in the shape the release pins", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-tool-ours-"));
  try {
    const tree = miniTree(path.join(work, "tree")), out = path.join(work, "o");
    const table = digestTable("1.2.0"); delete table[APP_REF("stream-ingest")];
    assert.throws(() => cut(tree, out, "1.2.0", ["--allow-missing-sizes"], table), (e) => /--digests has no sha256 for localhost\/blackbranch\/stream-ingest:1\.2\.0/.test(String(e.stderr)));
    // A compose whose bridge is no longer the image a build here makes (a hand edit): refused, named.
    const c = readFileSync(path.join(tree, "install/compose.yaml"), "utf8");
    writeFileSync(path.join(tree, "install/compose.yaml"), c.replaceAll("image: blackbranch/ooye:${BB_RELEASE:-local}", "image: example/ooye:3"));
    assert.throws(() => cut(tree, out, "1.2.0"), (e) => /install\/compose\.yaml does not run ooye in the shape the release pins/.test(String(e.stderr)));
    assert.ok(!existsSync(out) || readdirSync(out).length === 0, "nothing written");
    // A table without the size of an image the release runs (here Synapse's): refused, unless a test says so.
    writeFileSync(path.join(tree, "install/compose.yaml"), c);
    const sized = Object.fromEntries(Object.entries(digestTable("1.2.0")).map(([k, v]) => [k, typeof v === "object" ? v : { digest: v, size: 7 }]));
    sized["ghcr.io/element-hq/synapse:v1.167.1"] = sized["ghcr.io/element-hq/synapse:v1.167.1"].digest;
    assert.throws(() => cut(tree, out, "1.2.0", [], sized), (e) => /no size for ghcr\.io\/element-hq\/synapse:v1\.167\.1@sha256:2{64} \(the --digests table gives none\)/.test(String(e.stderr)));
    assert.ok(!existsSync(out) || readdirSync(out).length === 0, "nothing written");
  } finally { rmSync(work, { recursive: true, force: true }); }
});

// A box on 0.1.0-preview.1 to .4 updates with ITS verifier (unchanged since then: the same
// manifestProblems and pinProblems), whose name list still had mautrix-discord. A release that drops
// a name must still write it, as an image its files use, or every such box refuses every update.
test("retry from an older box: a release without mautrix-discord still carries every name a 0.1.0-preview verifier requires, each one its files use", () => {
  const PREVIEW_NAMES = ["postgres", "synapse", "mas", "caddy", "cloudflared", "mautrix-discord", "restic", "node", "dockerfile", "web"];
  const work = mkdtempSync(path.join(tmpdir(), "bb-legacy-"));
  try {
    const out = path.join(work, "o");
    cut(miniTree(path.join(work, "tree")), out, "1.2.0");
    const m = openFeed(readFileSync(path.join(out, "stable.json"), "utf8"), KEY.pub).manifest;
    for (const k of PREVIEW_NAMES) assert.ok(typeof m.images[k] === "string", `the manifest has ${k}`);
    assert.equal(m.images["mautrix-discord"], m.images.node);
    const x = path.join(work, "x"); mkdirSync(x);
    execFileSync("tar", ["-xzf", path.join(out, "blackbranch-1.2.0.tar.gz"), "-C", x, "--strip-components=1"]);
    // What the older box runs on the new release's files (`release.mjs pins` with every manifest image).
    assert.deepEqual(pinProblems(readFileSync(path.join(x, "install/compose.yaml"), "utf8"), readFileSync(path.join(x, "install/Dockerfile"), "utf8"), m.images), []);
    assert.deepEqual(manifestProblems(m), []);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

// The build-only names of the updater on the last PUBLISHED release, 0.1.0-preview.9
// (v0.1.0-preview.9:install/update/release.mjs BUILD_ONLY_IMAGE_NAMES, read 2026-12-12). That updater
// counts any other manifest name without a recorded size as room nobody counted and asks the box for
// 5 GB more (IMAGE_SIZES_COMPLETE=false): a new build-only name would make every published box ask for
// room it does not need. Renew it when a release is published; it may shrink only once no published
// release's updater lists a name any more.
const PUBLISHED_BUILD_ONLY = ["restic", "node", "dockerfile", "mautrix-discord"];
const unsizedUnknown = (m) => Object.keys(m.images).filter((k) => !PUBLISHED_BUILD_ONLY.includes(k) && (m.imageSizes ?? {})[k] === undefined).sort();
test("a cut release gives the published updater every size it counts: no name it does not know as build-only goes without one", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-sizes-"));
  try {
    const out = path.join(work, "o");
    const sized = Object.fromEntries(Object.entries(digestTable("1.2.0")).map(([k, v]) => [k, typeof v === "object" ? v : { digest: v, size: 7 }]));
    cut(miniTree(path.join(work, "tree")), out, "1.2.0", [], sized);
    const m = openFeed(readFileSync(path.join(out, "stable.json"), "utf8"), KEY.pub).manifest;
    assert.ok(Object.keys(m.imageSizes ?? {}).length > 0, "vacuity: the cut recorded sizes");
    assert.deepEqual(unsizedUnknown(m), [], "every name is sized or build-only to a published box");
    assert.deepEqual(unsizedUnknown({ ...m, images: { ...m.images, golang: m.images.restic } }), ["golang"], "a new build-only name is caught");
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("the release tool signs only with the key the release itself trusts (install/release-key.pub), and refuses before publishing otherwise", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-trust-"));
  try {
    // The staged trust root is OTHER's; the cut is signed with KEY: refused, nothing written.
    const wrong = miniTree(path.join(work, "wrong"), { trust: OTHER.pub });
    const out = path.join(work, "out");
    assert.throws(() => cut(wrong, out, "1.2.0"), (e) => /the signing key is not the one this release trusts/.test(String(e.stderr)));
    assert.ok(!existsSync(out) || readdirSync(out).length === 0, `nothing published: ${existsSync(out) ? readdirSync(out) : ""}`);
    // The positive case: the feed verifies with the key inside the tarball it names.
    cut(miniTree(path.join(work, "right")), out, "1.2.0");
    const x = path.join(work, "x"); mkdirSync(x);
    execFileSync("tar", ["-xzf", path.join(out, "blackbranch-1.2.0.tar.gz"), "-C", x, "--strip-components=1"]);
    const trusted = readFileSync(path.join(x, "install/release-key.pub"), "utf8").trim();
    assert.equal(trusted, KEY.pub);
    const opened = openFeed(readFileSync(path.join(out, "stable.json"), "utf8"), trusted);
    assert.equal(opened.ok, true, opened.reason);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

// ── signing the same release again (tools/release.mjs resign) ────────────────────────────────
const tool = (args, opts = {}) => spawnSync(process.execPath, [path.join(root, "tools/release.mjs"), ...args], { encoding: "utf8", ...opts });
const keyFileOf = (dir, pem = KEY.pem) => { const f = path.join(dir, `k-${createHash("sha256").update(pem).digest("hex").slice(0, 8)}.pem`); writeFileSync(f, pem, { mode: 0o600 }); return f; };
const manifestOf = (file) => JSON.parse(Buffer.from(JSON.parse(readFileSync(file, "utf8")).payload, "base64").toString("utf8"));
// The feed a publisher signed some time ago (here: in January, expired since): the same manifest, older dates.
const signedEarlier = (file, published = "2026-01-01T00:00:00Z", expires = "2026-01-31T00:00:00Z") =>
  writeFileSync(file, `${JSON.stringify(signFeed({ ...manifestOf(file), published, expires }, KEY.pem), null, 2)}\n`);

test("re-sign: the same release with a new published and expires, every other field as it was; only the feed is written, and the next command is printed", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-resign-"));
  try {
    const rel = path.join(work, "rel"), out = path.join(work, "again");
    cut(miniTree(path.join(work, "tree")), rel, "1.2.0");
    signedEarlier(path.join(rel, "stable.json"));
    const before = manifestOf(path.join(rel, "stable.json"));
    const r = tool(["resign", "--from", rel, "--key", keyFileOf(work), "--out", out, "--expires-days", "30"]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readdirSync(out), ["stable.json"], "the feed and nothing else");
    const opened = openFeed(readFileSync(path.join(out, "stable.json"), "utf8"), KEY.pub);
    assert.equal(opened.ok, true, opened.reason);
    const after = opened.manifest;
    assert.deepEqual(Object.keys(after), Object.keys(before), "the same fields, in the same order");
    assert.deepEqual({ ...after, published: 0, expires: 0 }, { ...before, published: 0, expires: 0 });
    const now = Date.now(), pub = Date.parse(after.published), exp = Date.parse(after.expires);
    assert.ok(pub > Date.parse(before.published) && Math.abs(pub - now) < 120_000, `published is now: ${after.published}`);
    assert.equal(exp - pub, 30 * 86_400_000);
    assert.deepEqual(resignProblems(before, after), []);
    assert.match(r.stdout, /^re-signed 1\.2\.0 \(stable\): published \S+, expires \S+ — the same tarball, images and notes as the feed published 2026-01-01T00:00:00Z$/m);
    assert.ok(r.stdout.includes(`tools/release-publish.sh --feed-only ${out}\n`), r.stdout);
    // verify --same-release: the published feed against the new one (what the site's publish checks too).
    const v = tool(["verify", "--feed", path.join(out, "stable.json"), "--key", KEY.pub, "--same-release", path.join(rel, "stable.json")]);
    assert.equal(v.status, 0, v.stderr);
    assert.match(v.stdout, /^ok: 1\.2\.0 .*\nok: the same release as the feed published 2026-01-01T00:00:00Z, signed again \(only published and expires changed\)\n$/);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("re-sign refuses before writing: another key, a feed that does not verify, a tarball that is not the feed's, an out folder in use, both feeds", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-resign-no-"));
  try {
    const rel = path.join(work, "rel");
    cut(miniTree(path.join(work, "tree")), rel, "1.2.0");
    const out = path.join(work, "again");
    const refused = (args, why) => {
      const r = tool(["resign", ...args]);
      assert.notEqual(r.status, 0, `${why}: ${r.stdout}`);
      assert.match(r.stderr, why);
      assert.ok(!existsSync(out) || readdirSync(out).length === 0, `nothing written (${why})`);
    };
    refused(["--from", rel, "--key", keyFileOf(work, OTHER.pem), "--out", out], /the published feed does not open with the signing key: the feed is signed by a key this box does not trust/);
    // OTHER signed a feed of its own for this release: it opens with OTHER, but the release trusts KEY.
    const foreign = path.join(work, "foreign"); cpSync(rel, foreign, { recursive: true });
    writeFileSync(path.join(foreign, "stable.json"), JSON.stringify(signFeed(manifestOf(path.join(rel, "stable.json")), OTHER.pem)));
    refused(["--from", foreign, "--key", keyFileOf(work, OTHER.pem), "--out", out], /the signing key is not the one this release trusts: .*install\/release-key\.pub in its tarball/);
    // A feed altered after signing.
    const bent = path.join(work, "bent"); cpSync(rel, bent, { recursive: true });
    const env = JSON.parse(readFileSync(path.join(bent, "stable.json"), "utf8"));
    env.payload = Buffer.from(Buffer.from(env.payload, "base64").toString("utf8").replace("Release 1.2.0.", "Release 1.2.9.")).toString("base64");
    writeFileSync(path.join(bent, "stable.json"), JSON.stringify(env));
    refused(["--from", bent, "--key", keyFileOf(work), "--out", out], /the published feed does not open with the signing key: the feed's signature does not verify/);
    // A tarball beside the feed that is not the one it names.
    const swapped = path.join(work, "swapped"); cpSync(rel, swapped, { recursive: true });
    appendFileSync(path.join(swapped, "blackbranch-1.2.0.tar.gz"), "x");
    refused(["--from", swapped, "--key", keyFileOf(work), "--out", out], /blackbranch-1\.2\.0\.tar\.gz is not the tarball the feed names/);
    // Both channels' feeds in one folder: which one is meant is not guessed.
    const both = path.join(work, "both"); cpSync(rel, both, { recursive: true });
    writeFileSync(path.join(both, "beta.json"), readFileSync(path.join(rel, "stable.json")));
    refused(["--from", both, "--key", keyFileOf(work), "--out", out], /holds both channel feeds/);
    // An out folder that already holds something (a release-publish of it would pick that up too).
    mkdirSync(out); writeFileSync(path.join(out, "install.sh"), "#!/bin/sh\n");
    const r = tool(["resign", "--from", rel, "--key", keyFileOf(work), "--out", out]);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /is not empty/);
    assert.deepEqual(readdirSync(out), ["install.sh"]);
    rmSync(out, { recursive: true });
    refused(["--from", rel, "--key", keyFileOf(work), "--out", out, "--expires-days", "400"], /--expires-days must be 1–365/);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("🔴 a re-signed feed with ANY other field changed is refused: verify --same-release names the field", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-resign-diff-"));
  try {
    const rel = path.join(work, "rel");
    cut(miniTree(path.join(work, "tree")), rel, "1.2.0");
    signedEarlier(path.join(rel, "stable.json"));
    const m = manifestOf(path.join(rel, "stable.json"));
    const later = { published: "2026-11-17T00:00:00Z", expires: "2026-12-17T00:00:00Z" };
    const D2 = (c) => `sha256:${c.repeat(64)}`;
    const changes = {
      version: { version: "1.2.1" }, channel: { channel: "beta" }, security: { security: true }, notes: { notes: "Other notes." },
      "source.url": { source: { ...m.source, url: "blackbranch-1.2.1.tar.gz" } }, "source.sha256": { source: { ...m.source, sha256: "b".repeat(64) } },
      "source.size": { source: { ...m.source, size: m.source.size + 1 } },
      "images.web": { images: { ...m.images, web: m.images.web.replace(/@sha256:.*/, `@${D2("c")}`) } },
      "images.caddy": { images: { ...m.images, caddy: m.images.caddy.replace(/@sha256:.*/, `@${D2("d")}`) } },
      "images.extra (added)": { images: { ...m.images, extra: m.images.node } },
      "images.mautrix-discord (removed)": { images: Object.fromEntries(Object.entries(m.images).filter(([k]) => k !== "mautrix-discord")) },
      postgresMajor: { postgresMajor: 17, images: { ...m.images, postgres: m.images.postgres.replace(":pg18@", ":pg17@") } },
      "upstream (added)": { upstream: ["a line no one signed"] },
      "ownerPlaybook (added)": { ownerPlaybook: "abcdef1" },
      "published (not later than the feed it replaces)": { published: m.published },
      "expires (not later than the feed it replaces)": { expires: m.expires, published: "2026-01-02T00:00:00Z" },
    };
    for (const [field, over] of Object.entries(changes)) {
      const next = { ...m, ...later, ...over };
      assert.deepEqual(manifestProblems(next), [], `${field}: the changed manifest is itself well-formed, so only the comparison can refuse it`);
      const f = path.join(work, "next.json");
      writeFileSync(f, JSON.stringify(signFeed(next, KEY.pem)));
      const r = tool(["verify", "--feed", f, "--key", KEY.pub, "--same-release", path.join(rel, "stable.json")]);
      assert.notEqual(r.status, 0, `${field} was accepted`);
      const named = /not the same release as the feed published 2026-01-01T00:00:00Z: (.*)\n$/.exec(r.stderr);
      assert.ok(named && named[1].split(", ").includes(field), `${field}: ${r.stderr}`);
      assert.ok(resignProblems(m, next).includes(field), field);
    }
    // A schema or product no box reads is refused before any comparison: the feed does not open.
    for (const over of [{ schema: 2 }, { product: "other" }]) {
      const f = path.join(work, "next.json");
      writeFileSync(f, JSON.stringify(signFeed({ ...m, ...later, ...over }, KEY.pem)));
      const r = tool(["verify", "--feed", f, "--key", KEY.pub, "--same-release", path.join(rel, "stable.json")]);
      assert.notEqual(r.status, 0); assert.match(r.stderr, /the signed manifest is malformed/);
    }
    // The unchanged release with later dates is the one thing accepted.
    assert.deepEqual(resignProblems(m, { ...m, ...later }), []);
    assert.ok(Object.keys(changes).length >= 15, "vacuity: every field of the manifest is changed once");
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("feed-age: days until the live feed expires, quiet past 14, a line within 14, loud within 7; a feed it cannot read is said, never fine", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "bb-feed-age-"));
  let answer = null;
  const server = createServer((req, res) => {
    if (answer === "big") { res.writeHead(200); res.end("x".repeat(300_000)); return; }
    if (answer === null) { res.writeHead(404); res.end(); return; }
    res.writeHead(200); res.end(answer);
  });
  await new Promise((r) => standIn(server).listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/beta.json`;
  const age = (extra = [], key = KEY.pub) => new Promise((resolve) => {
    execFile(process.execPath, [path.join(root, "tools/release.mjs"), "feed-age", "--feed", url, "--key", key, ...extra], { encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" },
      (err, stdout, stderr) => resolve({ status: err ? err.code : 0, stdout, stderr }));
  });
  const expiringIn = (ms) => { answer = JSON.stringify(signFeed(manifest({ channel: "beta", expires: new Date(Date.now() + ms).toISOString().replace(/\.\d{3}Z$/, "Z") }), KEY.pem)); };
  const H = 3_600_000, DAYS = 24 * H;
  try {
    expiringIn(21 * DAYS + H);
    let r = await age();
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /^release feed: the beta feed \(1\.2\.0\) expires \d{4}-\d\d-\d\d \d\d:\d\d UTC, in 21 days\n$/);
    r = await age(["--quiet-when-fine"]);
    assert.equal(r.status, 0); assert.equal(r.stdout, "", "nothing to say");
    expiringIn(12 * DAYS + H);
    r = await age(["--quiet-when-fine"]);
    assert.equal(r.status, 1); assert.match(r.stdout, /^release feed: the beta feed \(1\.2\.0\) expires in 12 days \(.* UTC\) — k signs it again: node tools\/release\.mjs resign/);
    expiringIn(5 * DAYS + H);
    r = await age(["--quiet-when-fine"]);
    assert.equal(r.status, 2); assert.match(r.stdout, /^🔴 RELEASE FEED EXPIRES IN 5 DAYS: the beta feed \(1\.2\.0\), at .*; after that no server takes an update \(the Doctor shows the update feed red\)/);
    expiringIn(-H);
    r = await age(["--quiet-when-fine"]);
    assert.equal(r.status, 2); assert.match(r.stdout, /^🔴 RELEASE FEED EXPIRED: the beta feed \(1\.2\.0\) expired /);
    // Never "fine" on a read that failed: not there, not answering, too big, or not signed by the key.
    expiringIn(21 * DAYS);
    r = await age(["--quiet-when-fine"], OTHER.pub);
    assert.equal(r.status, 3); assert.match(r.stdout, /^release feed: could not read the beta feed \(the feed is signed by a key this box does not trust\) — when it expires is unknown\n$/);
    answer = null;
    r = await age(["--quiet-when-fine"]);
    assert.equal(r.status, 3); assert.match(r.stdout, /could not read the beta feed \(the feed answered HTTP 404\)/);
    answer = "big";
    r = await age(["--quiet-when-fine"]);
    assert.equal(r.status, 3); assert.match(r.stdout, /could not read the beta feed \(the feed is not a release feed\)/);
    // The cache: written by a read, answered from without the network (the SessionStart hook's way).
    const cache = path.join(dir, "feed-age.json");
    const cached = () => spawnSync(process.execPath, [path.join(root, "tools/release.mjs"), "feed-age", "--cached", "--cache", cache, "--quiet-when-fine"], { encoding: "utf8" });
    let c = cached();
    assert.equal(c.status, 3); assert.match(c.stdout, /could not read the beta feed \(no check has run yet\)/);
    expiringIn(10 * DAYS + H);
    r = await age(["--cache", cache]);
    assert.equal(r.status, 1);
    server.close();
    c = cached();
    assert.equal(c.status, 1, c.stderr); assert.match(c.stdout, /expires in 10 days/);
    // The next read failed (the server is gone): the cache says so, and so does the line.
    r = await age(["--cache", cache, "--quiet-when-fine"]);
    assert.equal(r.status, 3); assert.match(r.stdout, /could not read the beta feed \(the feed did not answer\)/);
    c = cached();
    assert.equal(c.status, 3); assert.match(c.stdout, /could not read the beta feed \(the feed did not answer; tried \d{4}-\d\d-\d\d \d\d:\d\d UTC\)/);
    writeFileSync(cache, "{not json");
    assert.equal(cached().status, 3);
  } finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
});

// The licence travels with every copy of the source (AGPL-3.0): a release copy and its tarball carry
// LICENSE at the root — from a public tree or release (LICENSE at its root) and from the private
// checkout (public-root/LICENSE) — and so does every image that holds product code.
const AGPL_SHA256 = "0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0";
const licenceSource = () => [path.join(root, "LICENSE"), path.join(root, "public-root/LICENSE")].find((f) => existsSync(f));
const sha256Of = (f) => createHash("sha256").update(readFileSync(f)).digest("hex");
test("🔴 a release copy and its tarball carry the AGPL-3.0 LICENSE at the root, from either tree shape", () => {
  assert.ok(licenceSource(), "this tree has no LICENSE (root or public-root/)");
  assert.equal(sha256Of(licenceSource()), AGPL_SHA256, "the licence is the FSF's text, byte for byte");
  const work = mkdtempSync(path.join(tmpdir(), "bb-licence-"));
  try {
    // The private checkout's shape: the public root's files sit in public-root/.
    const checkout = miniTree(path.join(work, "checkout"));
    mkdirSync(path.join(checkout, "public-root"));
    cpSync(licenceSource(), path.join(checkout, "public-root/LICENSE"));
    // A public tree or an unpacked release: LICENSE at the root.
    const pub = miniTree(path.join(work, "public"));
    cpSync(licenceSource(), path.join(pub, "LICENSE"));
    for (const [name, tree] of [["checkout", checkout], ["public", pub]]) {
      const out = path.join(work, `copy-${name}`);
      const r = spawnSync("bash", [path.join(here, "release-copy.sh"), tree, out], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(sha256Of(path.join(out, "LICENSE")), AGPL_SHA256, `${name}: the copy's LICENSE`);
      assert.ok(!existsSync(path.join(out, "public-root")), `${name}: public-root/ itself never ships`);
    }
    const o = path.join(work, "release");
    cut(checkout, o, "1.2.0");
    const x = path.join(work, "x"); mkdirSync(x);
    execFileSync("tar", ["-xzf", path.join(o, "blackbranch-1.2.0.tar.gz"), "-C", x, "--strip-components=1"]);
    assert.equal(sha256Of(path.join(x, "LICENSE")), AGPL_SHA256, "the release tarball's LICENSE");
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("retry: copying the same tree again leaves the release's LICENSE as it was, and changes nothing", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-licence-retry-"));
  try {
    const checkout = miniTree(path.join(work, "checkout"));
    mkdirSync(path.join(checkout, "public-root"));
    cpSync(licenceSource(), path.join(checkout, "public-root/LICENSE"));
    const out = path.join(work, "copy");
    const first = spawnSync("bash", [path.join(here, "release-copy.sh"), checkout, out], { encoding: "utf8" });
    assert.equal(first.status, 0, first.stderr);
    assert.notEqual(first.stdout.trim(), "0 file(s) changed");
    const again = spawnSync("bash", [path.join(here, "release-copy.sh"), checkout, out], { encoding: "utf8" });
    assert.equal(again.status, 0, again.stderr);
    assert.equal(again.stdout.trim(), "0 file(s) changed", "a second copy of the same tree is no change, the licence included");
    assert.equal(sha256Of(path.join(out, "LICENSE")), AGPL_SHA256);
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("🔴 every image that ships product code carries the LICENSE (stream-api, stream-ingest, web)", () => {
  const docker = read("Dockerfile");
  assert.match(docker, /\nCMD \["node", "server\.js"\]\n$/, "read to the end of the file");
  const stages = Object.fromEntries(docker.split(/^(?=FROM )/m).map((s) => [s.match(/^FROM \S+ AS (\S+)/)?.[1], s]));
  for (const target of ["stream-api", "stream-ingest", "web"]) {
    assert.ok(stages[target], `no ${target} stage`);
    assert.match(stages[target], /^COPY LICENSE \/app\/LICENSE$/m, `the ${target} image has no LICENSE`);
  }
});

test("a nested agent or editor folder never reaches a release: left out at any depth, by the list the public cut uses", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-private-"));
  try {
    const leaks = ["web/.claude/notes.md", "stream-api/lib/.vscode/settings.json", "install/.superpowers/x.md", "config/.playwright-mcp/page.yml",
      "stream-api/.codex/config.toml", "web/app/.cursor/rules.md", "stream-ingest/.idea/workspace.xml", "web/.github/workflows/x.yml"];
    const tree = miniTree(path.join(work, "tree"));
    for (const leak of leaks) {
      mkdirSync(path.join(tree, path.dirname(leak)), { recursive: true });
      writeFileSync(path.join(tree, leak), "private\n");
    }
    const out = path.join(work, "copy");
    const r = spawnSync("bash", [path.join(here, "release-copy.sh"), tree, out], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    for (const leak of leaks) assert.ok(!existsSync(path.join(out, leak)), `${leak} reached the copy`);
    assert.ok(existsSync(path.join(out, "install/compose.yaml")), "the rest of the release is there");
    // The list still holds the copy afterwards: a private path that slipped the selection refuses it.
    const refused = spawnSync("bash", [path.join(here, "release-copy.sh"), "--forbidden"], { encoding: "utf8", input: `${leaks.join("\n")}\nweb/app/page.tsx\n` });
    assert.deepEqual(refused.stdout.trim().split("\n").sort(), [...leaks].sort(), "every one of them is on the forbidden list");
  } finally { rmSync(work, { recursive: true, force: true }); }
  assert.match(read("release-copy.sh"), /release-forbidden\.txt/);
  assert.doesNotMatch(read("release-copy.sh").replace(/^#.*$/gm, ""), /playwright-mcp|\.cursor/, "release-copy.sh keeps no list of its own");
});

// ONE list: the public cut reads the same file as the release copy, and neither script keeps a copy
// of its own. tools/public-export.sh is the private cutting tool and is not part of the cut, so in a
// public tree this half of the invariant has nothing to read and is skipped, not failed.
const publicExport = path.join(root, "tools/public-export.sh");
test("the public cut reads the release's forbidden list, not a copy", { skip: !existsSync(publicExport) && "tools/public-export.sh does not ship: a public tree holds only release-copy.sh" }, () => {
  const exp = readFileSync(publicExport, "utf8");
  assert.match(exp, /install\/release-forbidden\.txt/);
  assert.doesNotMatch(exp, /playwright-mcp/, "public-export.sh keeps no list of its own");
});

test("install verification pass: the one-line form fetches the release its stamp names, checks it, unpacks it and runs it", async () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-boot-"));
  const serve = path.join(work, "srv");
  const server = createServer((req, res) => {
    const f = path.join(serve, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/+/, ""));
    if (!f.startsWith(serve) || !existsSync(f)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200); res.end(readFileSync(f));
  });
  await new Promise((r) => standIn(server).listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const tree = miniTree(path.join(work, "tree"));
    cut(tree, serve, "1.2.0", ["--base-url", base]);
    const stamped = readFileSync(path.join(serve, "install.sh"), "utf8");
    assert.match(stamped, new RegExp(`^BOOTSTRAP_VERSION="1\\.2\\.0"\nBOOTSTRAP_SHA256="[0-9a-f]{64}"\nBOOTSTRAP_SIZE="\\d+"\nBOOTSTRAP_BASE="${base.replace(/[.:/]/g, "\\$&")}"$`, "m"));
    assert.match(read("install.sh"), /^BOOTSTRAP_VERSION=""$/m, "the repo's own copy is unstamped");
    mkdirSync(path.join(work, "bin"));
    writeFileSync(path.join(work, "bin/id"), "#!/bin/sh\necho 0\n", { mode: 0o755 });   // "root"
    writeFileSync(path.join(work, "bin/chown"), `#!/bin/sh\necho "$*" >> "${work}/chown-calls"\n`, { mode: 0o755 });   // root's chown, logged
    // Async: the feed is served from this process, so the child must not block its event loop.
    const pipe = async (text, home, args = []) => {
      const c = spawn("setsid", ["bash", "-s", "--", ...args], { cwd: work, stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, BB_HOME: home, BB_BOOTSTRAP_NO_EXEC: "1", PATH: `${path.join(work, "bin")}:/usr/bin:/bin` } });
      let stdout = "", stderr = "";
      c.stdout.on("data", (d) => { stdout += d; }); c.stderr.on("data", (d) => { stderr += d; });
      c.stdin.end(text);
      const status = await ended(c, "the one-line installer");
      return { status, stdout, stderr };
    };
    // Piped, stamped: fetched, checked, unpacked where an update puts a release, then run with the feed it came from.
    const home = path.join(work, "opt");
    let r = await pipe(stamped, home, ["--domain", "example.test"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, new RegExp(`would run ${home}/releases/1\\.2\\.0/install/install\\.sh --update-feed ${base.replace(/[.:/]/g, "\\$&")} --update-channel stable --domain example\\.test`));
    assert.equal(readFileSync(path.join(home, "releases/1.2.0/RELEASE"), "utf8"), "1.2.0\n");
    assert.deepEqual(readdirSync(path.join(home, "releases")), ["1.2.0"], "no partial folder or download left");
    assert.match(readFileSync(path.join(work, "chown-calls"), "utf8"), new RegExp(`^root:root ${home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"), "the home is root's, group too");
    // A second run fetches nothing (the release is already there).
    const tarball = path.join(serve, "blackbranch-1.2.0.tar.gz");
    const bytes = readFileSync(tarball);
    rmSync(tarball);
    r = await pipe(stamped, home); assert.equal(r.status, 0, r.stderr);
    // A tarball that is not the stamped one (same size, one byte changed): refused, nothing unpacked.
    const bad = Buffer.from(bytes); bad[bad.length - 10] ^= 0xff; writeFileSync(tarball, bad);
    const home2 = path.join(work, "opt2");
    r = await pipe(stamped, home2);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /is not the one this installer names \(size or sha256\) — nothing was installed/);
    assert.deepEqual(readdirSync(path.join(home2, "releases")), []);
    // The repo's own (unstamped) copy, piped: says how to run it instead.
    r = await pipe(read("install.sh"), path.join(work, "opt3"));
    assert.notEqual(r.status, 0); assert.match(r.stderr, /run this from a release or checkout/);
    // A damaged stamp is refused before anything is fetched.
    r = await pipe(stamped.replace(/^BOOTSTRAP_SIZE=.*$/m, 'BOOTSTRAP_SIZE="x"'), path.join(work, "opt4"));
    assert.notEqual(r.status, 0); assert.match(r.stderr, /its release stamp does not read/);
  } finally { server.close(); rmSync(work, { recursive: true, force: true }); }
});

test("the box's verifier is the installed release's, run with no network; the real public key is in the bundle", () => {
  const bb = read("blackbranch");
  assert.match(bb, /docker run --rm --pull=never --network none --read-only --cap-drop ALL --security-opt no-new-privileges --user 0:0 \\\n {4}-v "\$BB_HOME\/release\/install\/update:\/bbu:ro"/);
  assert.match(read("release-key.pub"), /^ed25519:[A-Za-z0-9+/]{43}=\n$/);
  assert.equal(read(".env.example").match(/^BB_RELEASE_KEY=(.*)$/m)?.[1], read("release-key.pub").trim(), "the example shows the bundle's key");
  assert.match(read("install.sh"), /\[ -n "\$release_key" \] \|\| release_key=\$\(head -1 "\$BB_HOME\/release\/install\/release-key\.pub"/);
  assert.match(read("install.sh"), /die "this box already trusts another release key; a box keeps the key it was installed with — nothing was changed"/);
  // An update writes .env only through its migrations and BB_RELEASE: never the key.
  assert.doesNotMatch(bb.replace(/^\s*#.*$/gm, ""), /env_(file_)?set[^\n]*BB_RELEASE_KEY/);
});

// ── `blackbranch update`, end to end against a real feed ─────────────────────────────────────
const STUB = (rel) => `#!/usr/bin/env bash
# a release's blackbranch, as the updater calls it (test stub)
echo "${rel} $*" >> "$FAKE/stub-calls"
# The front door as each call of the release found it (task 72).
if [ -e "$BB_HOME/door/closed" ]; then echo "closed ${rel} $*"; else echo "open ${rel} $*"; fi >> "$FAKE/door-seen"
# The money journal's marker and the money webhooks' pass, as each call found them (task 79).
{ if [ -e "$BB_HOME/door/money-pass" ]; then printf pass; else printf nopass; fi; printf ' [%s]' "$(cat "$BB_HOME/door/journal" 2>/dev/null | tr '\\n' ',')"; echo " ${rel} $*"; } >> "$FAKE/money-seen"
# The door's key each health check could pass the door with (the update's own key, made when it closed it).
if [ "$1" = health ]; then { cat "$BB_HOME/door/key" 2>/dev/null; echo; } >> "$FAKE/door-keys"; fi
# Whether the updater told this call that its way back gives the services' folders back (task 97).
echo "${rel} $1 returns=\${BB_APP_OWNER_RETURNS:-}" >> "$FAKE/owner-env"
# fake/move-on-up: this release's up moves a box from before to the services' own account, as app_owner_up does.
if [ "$1" = up ] && [ -f "$FAKE/move-on-up-${rel}" ]; then echo "60790" > "$BB_HOME/state/app-owner"; sed -i 's/^BB_APP_UID=.*/BB_APP_UID="60790"/' "$BB_HOME/.env"; fi
# fake/move-bridge-on-up: and the bridge to its own account (task 107), as app_owner_up does with the bridge on.
if [ "$1" = up ] && [ -f "$FAKE/move-bridge-on-up-${rel}" ]; then echo "60793" > "$BB_HOME/state/bridge-owner"; if grep -q '^BB_BRIDGE_UID=' "$BB_HOME/.env"; then sed -i 's/^BB_BRIDGE_UID=.*/BB_BRIDGE_UID="60793"/' "$BB_HOME/.env"; else echo 'BB_BRIDGE_UID="60793"' >> "$BB_HOME/.env"; fi; fi
case "$1" in
  health)
    if [ -f "$FAKE/health-hang-${rel}" ]; then echo $$ > "$FAKE/hang.pid"; exec sleep 60 </dev/null >/dev/null 2>&1; fi
    code=$(cat "$FAKE/health-${rel}" 2>/dev/null || echo 0)
    if [ "$code" = 0 ]; then echo 'BBHEALTH {"ok":true,"services":true,"failed":[],"probes":{"ws":{"ok":true,"detail":"a timerState frame on connect"}}}'
    else echo 'BBHEALTH {"ok":false,"services":true,"failed":[],"probes":{"ws":{"ok":false,"detail":"no frame within 15 s"}}}'; fi
    exit "$code" ;;
  up) if [ -f "$FAKE/up-hang" ]; then echo $$ > "$FAKE/hang.pid"; exec sleep 60 </dev/null >/dev/null 2>&1; fi
      exit "$(cat "$FAKE/up-${rel}" 2>/dev/null || echo 0)" ;;
  restore) if [ -f "$FAKE/restore-hang" ]; then echo $$ > "$FAKE/hang.pid"; exec sleep 60 </dev/null >/dev/null 2>&1; fi
    if [ -f "$FAKE/restore-takes" ]; then sleep "$(cat "$FAKE/restore-takes")"; fi
    exit "$(cat "$FAKE/restore-${rel}" 2>/dev/null || echo 0)" ;;
esac
exit 0
`;
const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$FAKE/calls"
if [ -e "$BB_HOME/door/closed" ]; then echo "closed docker $*"; else echo "open docker $*"; fi >> "$FAKE/door-seen"
{ if [ -e "$BB_HOME/door/money-pass" ]; then printf pass; else printf nopass; fi; printf ' [%s]' "$(cat "$BB_HOME/door/journal" 2>/dev/null | tr '\\n' ',')"; echo " docker $*"; } >> "$FAKE/money-seen"
case "$*" in
  "inspect -f {{.State.Status}}"*) echo running ;;
  "inspect -f {{if .State.Health}}"*) if [ -f "$FAKE/unhealthy" ]; then echo unhealthy; else echo healthy; fi ;;
  # Starting the stopped site again fails: compose itself, or (unhealthy) the services it starts.
  "compose up -d") if [ -f "$FAKE/up-fails" ]; then echo "compose up failed" >&2; exit 1; fi ;;
  "compose ps -a -q "*|"compose ps -q "*) echo "id-\${@: -1}" ;;
  # An image's ID: a pinned one's is its digest; a local name's the one \`docker tag\` gave it (fake/tag-ids).
  "image inspect -f {{.Id}} "*) ref="\${@: -1}"; case "$ref" in
      *@sha256:*) grep -qxF -- "$ref" "$FAKE/pulled" 2>/dev/null || exit 1; echo "sha256:\${ref##*@sha256:}" ;;
      *) id=$(awk -v r="$ref" '$1 == r { i = $2 } END { print i }' "$FAKE/tag-ids" 2>/dev/null); [ -n "$id" ] || exit 1; echo "$id" ;;
    esac ;;
  # fake/tag-fails: every tag fails (Docker's own words on stderr), as on a full disk.
  "tag "*) if [ -f "$FAKE/tag-fails" ]; then echo "Error response from daemon: write /var/lib/docker/image: no space left on device" >&2; exit 1; fi
    echo "$3 sha256:\${2##*@sha256:}" >> "$FAKE/tag-ids" ;;
  # An image pinned by digest is here only once pulled (fake/pulled); one named by a tag (built here) is.
  "image inspect "*) ref="\${@: -1}"; case "$ref" in *@sha256:*) grep -qxF -- "$ref" "$FAKE/pulled" 2>/dev/null || exit 1 ;; esac ;;
  # A pull that fails prints fake/pull-error (Docker's own words) for refs matching fake/pull-fails (a grep pattern).
  "pull -q "*) ref="\${@: -1}"
    if [ -f "$FAKE/pull-fails" ] && printf '%s\n' "$ref" | grep -qf "$FAKE/pull-fails"; then cat "$FAKE/pull-error" >&2; exit 1; fi
    echo "$ref" >> "$FAKE/pulled"; echo "sha256:pulled" ;;
  # A restore container a stopped way back left running (restore_leftovers_clear asks for it by its labels).
  "ps -q --filter "*"service=backup-restore") if [ -f "$FAKE/leftover-restore" ]; then echo cafe0001; fi ;;
  *"SHOW server_version_num"*) echo "\${FAKE_PG:-180006}" ;;
  "compose exec -T postgres psql"*) cat >/dev/null; for a in "$@"; do case "$a" in k=*) key="\${a#k=}" ;; esac; done; cat "$FAKE/cfg/$key" 2>/dev/null; exit 0 ;;
  "compose exec -T stream-api node"*) cat "$FAKE/live" 2>/dev/null || printf offline ;;
  # stream-ingest's readers (GET /health, as blackbranch's snippet prints them): fake/readers holds one
  # answer per line, each ask takes the next and the last one stays. No file: it does not answer.
  "compose exec -T stream-ingest node"*) f="$FAKE/readers"; [ -s "$f" ] || exit 0; echo x >> "$FAKE/readers-asked"; head -n 1 "$f"
    if [ "$(wc -l < "$f")" -gt 1 ]; then tail -n +2 "$f" > "$f.n" && mv "$f.n" "$f"; fi ;;
  "compose run --rm --no-deps -T -e BK_TARGET"*)
    # A backup that never ends (the update is stopped meanwhile): it says it started, then waits.
    if [ -f "$FAKE/backup-hang" ]; then echo $$ > "$FAKE/hang.pid"; exec sleep 60 </dev/null >/dev/null 2>&1; fi
    # A write the update makes after the backup fails, as on a disk the backup just filled.
    if [ -f "$FAKE/block-progress" ]; then mkdir -p "$BB_HOME/state/update/progress.new"; fi
    if [ -f "$FAKE/lose-env-next" ]; then rm -f "$BB_HOME/state/update/env.next"; fi
    if [ -f "$FAKE/unhealthy-after-backup" ]; then : > "$FAKE/unhealthy"; fi
    if [ -f "$FAKE/backup-fails" ]; then echo 'BBRESULT {"ok":false,"message":"the target is full"}'; else echo 'BBRESULT {"ok":true,"snapshot":"5eed5eed5eed5eed","message":"kept 7 daily"}'; fi ;;
esac
exit 0
`;
const FAKE_SYSTEMCTL = `#!/usr/bin/env bash
echo "systemctl $*" >> "$FAKE/calls"
`;

// A box on release `from`, its feed served from `feedDir` over HTTP; returns helpers.
async function box({ from = "1.1.0", envExtra = "", tls = null } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "bb-upd-"));
  const fake = path.join(home, "fake"), feedDir = path.join(home, "feed");
  for (const d of ["fake/bin", "fake/cfg", "feed", "results", "state", "releases", "bin", "systemd", "matrix"]) mkdirSync(path.join(home, d), { recursive: true });
  writeFileSync(path.join(fake, "bin/docker"), FAKE_DOCKER, { mode: 0o755 });
  writeFileSync(path.join(fake, "bin/systemctl"), FAKE_SYSTEMCTL, { mode: 0o755 });
  const server = createServer((req, res) => {
    const f = path.join(feedDir, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/^\/+/, ""));
    if (!f.startsWith(feedDir) || !existsSync(f)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200); res.end(readFileSync(f));
  });
  await new Promise((r) => standIn(server).listen(0, "127.0.0.1", r));
  const port = server.address().port;
  // The installed release: a mini tree whose blackbranch is a stub (the updater under test is the
  // repo's own script, run with BB_HOME here — the installed release's role).
  const installRelease = (v) => {
    const t = miniTree(path.join(home, `tree-${v}`), { stub: STUB(v) });
    execFileSync("bash", [path.join(here, "release-copy.sh"), t, path.join(home, "releases", v)]);
    writeFileSync(path.join(home, "releases", v, "RELEASE"), `${v}\n`);
  };
  installRelease(from);
  symlinkSync(`releases/${from}`, path.join(home, "release"));
  let env = read(".env.example").replace(/example\.com/g, "example.test").replace(/=change-me$/gm, () => `=${"f".repeat(48)}`)
    .replace(/^BB_HOME=.*$/m, `BB_HOME=${home}`).replace(/^COMPOSE_FILE=.*$/m, `COMPOSE_FILE=${home}/compose.yaml`)
    .replace(/^BB_RELEASE=.*$/m, `BB_RELEASE=${from}`).replace(/^BB_RELEASE_KEY=.*$/m, `BB_RELEASE_KEY=${KEY.pub}`)
    .replace(/^BB_UPDATE_FEED=.*$/m, `BB_UPDATE_FEED=http://127.0.0.1:${port}`);
  if (tls) env = env.replace(/^BB_TLS_MODE=.*$/m, `BB_TLS_MODE=${tls}`).replace(/^COMPOSE_PROFILES=.*$/m, "COMPOSE_PROFILES=");
  env += envExtra;
  writeFileSync(path.join(home, ".env"), env, { mode: 0o600 });
  writeFileSync(path.join(home, "matrix/mas-keys.yaml"), "  keys: []\n", { mode: 0o600 });
  for (const f of ["compose.yaml", "compose.public.yaml", "compose.lab.yaml"]) cpSync(path.join(home, "releases", from, "install", f), path.join(home, f));
  writeFileSync(path.join(home, "bin/blackbranch"), STUB(from), { mode: 0o755 });
  writeFileSync(path.join(fake, "target.env"), "BK_TARGET=local\n");
  const publish = (version, opts = {}) => {
    const t = miniTree(path.join(home, `tree-${version}`), { stub: STUB(version), ...opts });
    cut(t, feedDir, version, [...(opts.security ? ["--security"] : []), ...(opts.cutFlags ?? [])], opts.table ?? null);
  };
  const run = (args, extraEnv = {}) => new Promise((resolve) => {
    execFile("bash", [path.join(here, "blackbranch"), ...args], {
      encoding: "utf8", timeout: 120_000,
      env: { ...process.env, BB_HOME: home, FAKE: fake, PATH: `${path.join(fake, "bin")}:/usr/bin:/bin`, BB_UPDATE_NODE: process.execPath,
        BB_BIN_DIR: path.join(home, "bin"), BB_SYSTEMD_DIR: path.join(home, "systemd"), BB_BACKUP_TARGET_FILE: path.join(fake, "target.env"),
        // The disk check reads the HOST's real free space (df on BB_HOME: the fake docker names no
        // root): left at its 5 GB default, every update here failed on a runner with 3 GB free
        // (2026-10-22). 0 = no floor; the refusal itself is tested with an explicit 9999.
        BB_LIVE_POLL: "1", BB_UPDATE_MIN_FREE_GB: "0", ...extraEnv },
    }, (err, stdout, stderr) => resolve({ status: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr }));
  });
  // The same run as a child the test can signal (a unit stopped mid-update, a reboot).
  const spawnRun = (args, extraEnv = {}) => {
    const child = spawn("bash", [path.join(here, "blackbranch"), ...args], {
      env: { ...process.env, BB_HOME: home, FAKE: fake, PATH: `${path.join(fake, "bin")}:/usr/bin:/bin`, BB_UPDATE_NODE: process.execPath,
        BB_BIN_DIR: path.join(home, "bin"), BB_SYSTEMD_DIR: path.join(home, "systemd"), BB_BACKUP_TARGET_FILE: path.join(fake, "target.env"),
        // The disk check reads the HOST's real free space (df on BB_HOME: the fake docker names no
        // root): left at its 5 GB default, every update here failed on a runner with 3 GB free
        // (2026-10-22). 0 = no floor; the refusal itself is tested with an explicit 9999.
        BB_LIVE_POLL: "1", BB_UPDATE_MIN_FREE_GB: "0", ...extraEnv },
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d; }); child.stderr.on("data", (d) => { stderr += d; });
    // The whole run, stop signals included, within five minutes: a run that never ends fails the test.
    const done = deadline(new Promise((resolve) => child.on("close", (code, signal) => resolve({ status: code, signal, stdout, stderr }))),
      300_000, `blackbranch ${args.join(" ")}`, () => killTree(child));
    return { child, done };
  };
  const file = (rel) => { try { return readFileSync(path.join(home, rel), "utf8"); } catch { return ""; } };
  const json = (rel) => { const t = file(rel); return t ? JSON.parse(t) : null; };
  const calls = () => file("fake/calls");
  const stub = () => file("fake/stub-calls");
  const release = () => readlinkSync(path.join(home, "release"));
  const close = () => { server.close(); rmSync(home, { recursive: true, force: true }); };
  return { home, fake, feedDir, port, publish, run, spawnRun, file, json, calls, stub, release, close, installRelease, env: () => file(".env") };
}

test("update --check: the signed feed is read and recorded; a feed signed by another key is refused and the last good read kept", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    let r = await b.run(["update", "--check"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /1\.2\.0 is available — a feature release/);
    const c = b.json("results/update-feed.json");
    assert.equal(c.ok, true); assert.equal(c.current, "1.1.0"); assert.equal(c.channel, "stable");
    assert.equal(c.available.version, "1.2.0"); assert.equal(c.available.security, false); assert.equal(c.available.notes, "Release 1.2.0.");
    const readAt = c.readAt;
    // The same feed re-signed by a key this box does not trust.
    const feed = JSON.parse(readFileSync(path.join(b.feedDir, "stable.json"), "utf8"));
    const m = JSON.parse(Buffer.from(feed.payload, "base64").toString("utf8"));
    writeFileSync(path.join(b.feedDir, "stable.json"), JSON.stringify(signFeed(m, OTHER.pem)));
    r = await b.run(["update", "--check"]);
    assert.notEqual(r.status, 0);
    const c2 = b.json("results/update-feed.json");
    assert.equal(c2.ok, false); assert.equal(c2.error, "the feed is signed by a key this box does not trust"); assert.equal(c2.readAt, readAt, "the last good read is kept");
    // The feed gone (404): said, not crashed.
    rmSync(path.join(b.feedDir, "stable.json"));
    r = await b.run(["update", "--check"]);
    assert.notEqual(r.status, 0); assert.equal(b.json("results/update-feed.json").error, "the feed did not answer");
    assert.doesNotMatch(b.calls(), /compose stop|BK_TARGET/, "a check changes nothing");
  } finally { b.close(); }
});

test("an update, in order: fetched and checked, .env migrated on a copy, its images pulled by digest (never built), stopped, backed up, switched, started, healthy twice; two releases back dropped", async () => {
  const b = await box();
  try {
    b.installRelease("1.0.0"); // an older release still on disk: two back after this update
    // Two back: an old caddy, a stream-api of its own, and a backup image no different from 1.2.0's
    // (the same digest under its own version's tag).
    writeFileSync(path.join(b.home, "releases/1.0.0/MANIFEST.json"), JSON.stringify({ images: { caddy: `caddy:2.9.0-alpine@${D("6")}`,
      "stream-api": `localhost/blackbranch/stream-api:1.0.0@${D("f")}`, backup: `localhost/blackbranch/backup:1.0.0@${APP_DIGEST.backup}` } }));
    // 1.2.0 renames a key with a migration (and its .env.example says so).
    const example = read(".env.example").replace(/^LEGAL_OPERATOR=/m, "LEGAL_OPERATOR_NAME=");
    b.publish("1.2.0", { envExample: example, migrations: { [`${NEXT_ENV}-legal-operator-name.sh`]: '#!/usr/bin/env bash\n. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"\nenvm_rename LEGAL_OPERATOR LEGAL_OPERATOR_NAME\n' } });
    const before = b.env();
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(b.release(), "releases/1.2.0");
    const env = b.env();
    assert.match(env, /^BB_RELEASE="?1\.2\.0"?$/m); assert.match(env, new RegExp(`^BB_ENV_VERSION="?${Number(NEXT_ENV)}"?$`, "m"));
    assert.match(env, /^LEGAL_OPERATOR_NAME=/m); assert.doesNotMatch(env, /^LEGAL_OPERATOR=/m);
    assert.equal(env.match(/^BB_RELEASE_KEY=.*$/m)[0], before.match(/^BB_RELEASE_KEY=.*$/m)[0], "the key is never changed by an update");
    assert.equal(readFileSync(path.join(b.home, "releases/1.2.0/RELEASE"), "utf8"), "1.2.0\n");
    assert.ok(existsSync(path.join(b.home, "releases/1.2.0/MANIFEST.json")));
    // The order, in the stand-in docker's log: every image the next release runs, by digest, then
    // stop → backup → (switch) → the next release's own up and health; two restarts; then health again.
    const calls = b.calls();
    const at = (re) => { const m = re.exec(calls); assert.ok(m, `no ${re}`); return m.index; };
    const pull = at(new RegExp(`^pull -q ${IMAGES.postgres.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`, "m"));
    const pulls = ["web", "stream-api", "stream-ingest", "backup"].map((n) => at(new RegExp(`^pull -q localhost/blackbranch/${n}:1\\.2\\.0@${APP_DIGEST[n]}$`, "m")));
    const tryWeb = at(/^compose --project-directory .*env\.next.* run -d --no-deps --name bb-web-candidate web$/m);
    const stop = at(/^compose stop web stream-ingest stream-api mas synapse$/m);
    const backup = at(/^compose run --rm --no-deps -T -e BK_TARGET/m);
    const restart = at(/^compose restart stream-api stream-ingest web$/m);
    assert.ok([pull, ...pulls].every((p) => p < tryWeb) && tryWeb < stop && stop < backup && backup < restart, "fetch → try the site → stop → backup → restart");
    assert.doesNotMatch(calls, /web-build|BB_BUILD_ID| build( |$)/m, "a release's images are pulled by digest — none is built on the box");
    // The bridge is off here: its image is not fetched. Nothing is built, so neither are the bases the Dockerfile builds from.
    assert.doesNotMatch(calls, /^pull -q localhost\/blackbranch\/ooye:|^pull -q (node|golang|docker\/dockerfile):/m);
    assert.match(r.stdout + r.stderr, /images by digest: 9 fetched, 0 already here/);
    // B1: each pulled image of ours also gets the name an updater from before runs for this release
    // (its last feed check: docker run … blackbranch/stream-api:1.2.0), before the door closes.
    for (const n of ["web", "stream-api", "stream-ingest", "backup"]) {
      const t = at(new RegExp(`^tag localhost/blackbranch/${n}:1\\.2\\.0@${APP_DIGEST[n]} blackbranch/${n}:1\\.2\\.0$`, "m"));
      assert.ok(t < stop, `${n} is named before anything stops`);
    }
    assert.doesNotMatch(calls, /^tag \S+ blackbranch\/ooye:/m, "the bridge is off here");
    assert.equal((calls.match(/^compose restart stream-api stream-ingest web$/gm) ?? []).length, 2, "restarted twice");
    assert.deepEqual(b.stub().trim().split("\n"), ["1.2.0 render --check", "1.2.0 up", "1.2.0 health", "1.2.0 health"],
      "the next release renders its own templates first, then starts itself and runs its own health check, twice");
    // Two releases back: 1.0.0's images and folder gone; 1.1.0 (the rollback target) kept.
    assert.match(calls, /^image rm blackbranch\/stream-api:1\.0\.0$/m); assert.match(calls, /^image rm caddy:2\.9\.0-alpine@sha256:6{64}$/m);
    assert.match(calls, /^image rm localhost\/blackbranch\/stream-api:1\.0\.0@sha256:f{64}$/m, "a pulled image of ours two back goes");
    // Removing that name would remove the image 1.2.0 runs (one image, two names): kept by its digest.
    assert.doesNotMatch(calls, /^image rm localhost\/blackbranch\/backup:1\.0\.0@/m, "an image the release in use still names, by digest, stays");
    assert.doesNotMatch(calls, /^image rm blackbranch\/[a-z-]+:1\.1\.0$/m);
    assert.deepEqual(readdirSync(path.join(b.home, "releases")).sort(), ["1.1.0", "1.2.0"]);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "updated"); assert.equal(last.from, "1.1.0"); assert.equal(last.to, "1.2.0"); assert.equal(last.snapshot, "5eed5eed5eed5eed");
    assert.equal(last.health.ok, true);
    assert.equal(b.json("results/update-state.json").state, "idle");
    const feed = b.json("results/update-feed.json");
    assert.equal(feed.current, "1.2.0"); assert.equal(feed.available, null, "after a good update the page says up to date, not 'available'");
    assert.ok(!existsSync(path.join(b.home, "state/update/env.next")) && !existsSync(path.join(b.home, "state/update/env.before")), "no copy of .env is left behind");
    // The next release's host files are in place (its units too).
    assert.ok(existsSync(path.join(b.home, "systemd/blackbranch-update@.service")));
    assert.match(b.file("bin/blackbranch"), /^echo "1\.2\.0 \$\*"/m, "the command is the new release's");
  } finally { b.close(); }
});

// ── fetching the release's images (task 74): before the front door, in plain words, nothing changed ──
const PULL_503 = "Error response from daemon: received unexpected HTTP status: 503 Service Unavailable\n";
test("an update whose image cannot be fetched is not applied: said in plain words, before the front door closes, and the running release keeps running", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "pull-fails"), "blackbranch/stream-ingest:1\\.2\\.0@\n");
    writeFileSync(path.join(b.fake, "pull-error"), PULL_503);
    const before = b.env();
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    assert.equal(b.release(), "releases/1.1.0", "still on the release from before");
    assert.equal(b.env(), before, ".env as it was");
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "not-applied");
    assert.match(last.message, /^could not fetch localhost\/blackbranch\/stream-ingest:1\.2\.0@sha256:c{12}…: the image registry is not answering properly right now \(it answered with a server error: down or overloaded\)\. Wait a while, then run the same command again — it carries on where it stopped \(nothing live was changed\)$/);
    assert.doesNotMatch(last.message, /Error response from daemon/, "the record keeps the plain reason, not Docker's raw text");
    assert.ok(r.stderr.includes("503 Service Unavailable"), "Docker's own words for the person at the terminal");
    assert.doesNotMatch(b.file("fake/door-seen"), /^closed /m, "the front door never closed");
    assert.doesNotMatch(b.calls(), /^compose stop|BK_TARGET/m, "nothing was stopped, no backup was made");
    assert.equal(b.stub(), "", "the next release's own command never ran");
  } finally { b.close(); }
});

test("🔴 an update whose images cannot be given their local names is not applied, before anything stops (task-74 re-review)", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "tag-fails"), "");
    const before = b.env();
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "not-applied");
    assert.match(last.message, /^1\.2\.0's images could not be given the local names an earlier release's updater runs \(Docker did not make them: is the disk full\?\) \(nothing live was changed\)$/);
    assert.equal(b.release(), "releases/1.1.0"); assert.equal(b.env(), before);
    assert.doesNotMatch(b.file("fake/door-seen"), /^closed /m, "the door never closed");
    assert.doesNotMatch(b.calls(), /^compose stop|BK_TARGET|run -d --no-deps --name bb-web-candidate/m, "nothing after the naming ran");
    assert.equal(b.stub(), "", "the next release's own command never ran");
  } finally { b.close(); }
});

test("retry: once the registry answers, the same update fetches only what it still lacks and applies", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "pull-fails"), "blackbranch/stream-ingest:1\\.2\\.0@\n");
    writeFileSync(path.join(b.fake, "pull-error"), PULL_503);
    let r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    const first = b.file("fake/pulled").trim().split("\n").filter(Boolean);
    rmSync(path.join(b.fake, "pull-fails"));
    r = await b.run(["update", "--apply", "1.2.0"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(b.release(), "releases/1.2.0");
    const again = b.file("fake/pulled").trim().split("\n").filter(Boolean).slice(first.length);
    assert.ok(again.includes(`localhost/blackbranch/stream-ingest:1.2.0@${APP_DIGEST["stream-ingest"]}`));
    for (const ref of first) assert.ok(!again.includes(ref), `${ref} was fetched once`);
    assert.match(r.stderr + r.stdout, new RegExp(`images by digest: ${9 - first.length} fetched, ${first.length} already here`));
  } finally { b.close(); }
});

test("the update's pre-flight counts the room its images need: refused, nothing changed, when they would not fit; images already here are not counted", async () => {
  const b = await box();
  try {
    const TiB = 1_099_511_627_776;
    // Every image with a size (a real cut refuses less): ours at 1 TiB, the third-party ones at 1 byte.
    const table = Object.fromEntries(Object.entries(digestTable("1.2.0")).map(([k, v]) => [k, typeof v === "object" ? { ...v, size: TiB } : { digest: v, size: 1 }]));
    b.publish("1.2.0", { table });
    const m = manifestOf(path.join(b.feedDir, "stable.json"));
    assert.deepEqual(Object.keys(m.imageSizes).sort(), [...APP_IMAGE_NAMES, "caddy", "cloudflared", "mas", "postgres", "synapse"].sort(), "the release says the size of every image it runs");
    let r = await b.run(["update", "--apply", "1.2.0"], { BB_UPDATE_MIN_FREE_GB: "" });
    assert.notEqual(r.status, 0);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "not-applied");
    assert.match(last.message, /^only \d+ GB free where Docker keeps its data; this update needs about 512\d GB \(10 image\(s\) to fetch, 5120 GB; its source; 2 GB to spare\) — docker image prune -a removes unused images$/);
    assert.equal(b.release(), "releases/1.1.0");
    assert.doesNotMatch(b.calls(), /^pull -q /m, "refused before anything was fetched");
    // The same release with its images already here (an earlier try fetched them): only its source and the spare room count.
    writeFileSync(path.join(b.fake, "pulled"), `${Object.values(m.images).join("\n")}\n`);
    r = await b.run(["update", "--apply", "1.2.0"], { BB_UPDATE_MIN_FREE_GB: "", BB_UPDATE_RESERVE_GB: "0" });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(b.release(), "releases/1.2.0");
    assert.match(r.stdout, /room: this update needs about 1 GB where Docker keeps its data \(0 image\(s\) to fetch, 0 GB; its source; 0 GB to spare\); \d+ GB free/);
  } finally { b.close(); }
});

test("🔴 the pre-flight never trusts a partial size list: the images the release gives no size for add 5 GB to what was counted", async () => {
  const b = await box();
  try {
    // Sizes for our five images only (1 byte each): Synapse, MAS, Postgres, caddy and cloudflared uncounted.
    const table = Object.fromEntries(Object.entries(digestTable("1.2.0")).map(([k, v]) => [k, typeof v === "object" ? { ...v, size: 1 } : v]));
    b.publish("1.2.0", { table, cutFlags: ["--allow-missing-sizes"] });
    const r = await b.run(["update", "--apply", "1.2.0"], { BB_UPDATE_MIN_FREE_GB: "", BB_UPDATE_RESERVE_GB: "0" });
    // Counted: the source (rounded up to 1 GB) and five 1-byte images; then 5 GB more for the uncounted ones.
    assert.match(r.stdout, /room: this update needs about 6 GB where Docker keeps its data \(5 image\(s\) to fetch, 0 GB; its source; 0 GB to spare; and 5 GB more for the images the release gives no size for\)/, r.stdout);
  } finally { b.close(); }
});

test("a release that fails its health check: the box goes back to the previous release, its .env and its data — and says so", async () => {
  const b = await box();
  try {
    const example = read(".env.example").replace(/^LEGAL_OPERATOR=/m, "LEGAL_OPERATOR_NAME=");
    b.publish("1.2.0", { envExample: example, migrations: { [`${NEXT_ENV}-x.sh`]: '#!/usr/bin/env bash\n. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"\nenvm_rename LEGAL_OPERATOR LEGAL_OPERATOR_NAME\n' } });
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1");
    const before = b.env();
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /ROLLED BACK: 1\.2\.0 failed its health check; back on 1\.1\.0 with its data from just before the update/);
    assert.equal(b.release(), "releases/1.1.0");
    assert.equal(b.env(), before, ".env is exactly as it was");
    assert.match(b.file("bin/blackbranch"), /^echo "1\.1\.0 \$\*"/m, "the previous release's command is back");
    // The next release ran once and failed; the previous one restored the snapshot made just before, then passed.
    assert.deepEqual(b.stub().trim().split("\n"), ["1.2.0 render --check", "1.2.0 up", "1.2.0 health", "1.1.0 restore 5eed5eed5eed5eed --yes", "1.1.0 health"]);
    assert.doesNotMatch(b.calls(), /^compose restart/m, "no restart round on a release that already failed");
    assert.doesNotMatch(b.calls(), /^image rm blackbranch\/[a-z-]+:1\.1\.0$/m, "the release gone back to keeps its images");
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "rolled-back"); assert.equal(last.ok, false);
    assert.equal(last.health.ok, false); assert.equal(last.health.probes.ws.detail, "no frame within 15 s");
    assert.equal(last.rollbackHealth.ok, true);
    const st = await b.run(["status"]);
    assert.match(st.stdout, /last update {2}\S+: 1\.2\.0 FAILED \(failed its health check; the box is back on 1\.1\.0 [^)]*\) — ROLLED BACK to 1\.1\.0; health after the rollback: passed/);
    // The restore failing too: said loudly, as its own result.
    writeFileSync(path.join(b.fake, "restore-1.1.0"), "1"); rmSync(path.join(b.fake, "stub-calls"));
    const r2 = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r2.status, 0); assert.match(r2.stderr, /ROLLBACK FAILED: 1\.2\.0 failed its health check, and restoring snapshot 5eed5eed did not finish \(blackbranch restore said why, above\) — run: sudo blackbranch update --reconcile \(it restores the snapshot again\)/);
    assert.equal(b.json("results/update-last.json").result, "rollback-failed");
  } finally { b.close(); }
});

test("refusals change nothing: a downgrade, another version than the feed's, a Postgres major, an unexplained .env key, a backup that fails, a damaged download", async () => {
  const b = await box({ from: "1.3.0" });
  try {
    const nothingChanged = (why) => {
      assert.equal(b.release(), "releases/1.3.0", why);
      assert.doesNotMatch(b.calls(), /^compose stop/m, `${why}: the site was not stopped`);
      assert.equal(b.stub(), "", `${why}: no release was started`);
    };
    b.publish("1.2.0");
    let r = await b.run(["update", "--apply", "1.2.0"]);
    assert.equal(r.status, 0); assert.match(r.stdout, /up to date: 1\.3\.0 is the newest/); nothingChanged("a downgrade");
    b.publish("1.4.0");
    r = await b.run(["update", "--apply", "1.5.0"]);
    assert.notEqual(r.status, 0); assert.match(b.json("results/update-last.json").message, /the newest release on the stable channel is now 1\.4\.0, not 1\.5\.0/); nothingChanged("another version");
    r = await b.run(["update", "--apply", "1.4.0"], { FAKE_PG: "170004" });
    assert.notEqual(r.status, 0); assert.match(b.json("results/update-last.json").message, /a Postgres major upgrade is never part of a normal update/); nothingChanged("Postgres 17 → 18");
    writeFileSync(path.join(b.home, ".env"), `${b.env()}MYSTERY_KEY=1\n`, { mode: 0o600 });
    const env = b.env();
    r = await b.run(["update", "--apply", "1.4.0"]);
    assert.notEqual(r.status, 0);
    assert.match(b.json("results/update-last.json").message, /1\.4\.0 cannot start with this \.env: a key no migration explains: MYSTERY_KEY/); nothingChanged("an unexplained key");
    assert.equal(b.env(), env, ".env untouched by the dry run");
    writeFileSync(path.join(b.home, ".env"), env.replace("MYSTERY_KEY=1\n", ""), { mode: 0o600 });
    writeFileSync(path.join(b.fake, "backup-fails"), "");
    r = await b.run(["update", "--apply", "1.4.0"]);
    assert.notEqual(r.status, 0); assert.match(b.json("results/update-last.json").message, /the backup before the update failed, so nothing was changed/);
    assert.equal(b.release(), "releases/1.3.0"); assert.match(b.calls(), /^compose stop[^\n]*\n(?:[^\n]*\n)*compose up -d$/m, "stopped for the backup, started again");
    rmSync(path.join(b.fake, "backup-fails")); writeFileSync(path.join(b.fake, "calls"), ""); writeFileSync(path.join(b.fake, "stub-calls"), "");
    // Not enough disk for the next release's images and build: said before anything is fetched.
    r = await b.run(["update", "--apply", "1.4.0"], { BB_UPDATE_MIN_FREE_GB: "9999" });
    assert.notEqual(r.status, 0); assert.match(b.json("results/update-last.json").message, /^only \d+ GB free where Docker keeps its data; this update needs about 9999 GB/);
    assert.doesNotMatch(b.calls(), /^pull /m, "nothing fetched"); nothingChanged("a full disk");
    // The download does not match the signed hash: one byte changed, the size the same.
    const tarFile = path.join(b.feedDir, "blackbranch-1.4.0.tar.gz");
    const bytes = readFileSync(tarFile); bytes[bytes.length - 20] ^= 0xff; writeFileSync(tarFile, bytes);
    r = await b.run(["update", "--apply", "1.4.0"]);
    assert.notEqual(r.status, 0); assert.match(b.json("results/update-last.json").message, /does not match the signed manifest/); nothingChanged("a damaged download");
    assert.equal(b.json("results/update-last.json").result, "not-applied");
  } finally { b.close(); }
});

test("a release whose source holds a link is refused even when its hash is signed", async () => {
  const b = await box();
  try {
    const work = mkdtempSync(path.join(tmpdir(), "bb-evil-"));
    const top = path.join(work, "blackbranch-1.2.0");
    miniTree(top); writeFileSync(path.join(top, "RELEASE"), "1.2.0\n");
    symlinkSync("/etc/passwd", path.join(top, "install/evil"));
    const tarPath = path.join(b.feedDir, "blackbranch-1.2.0.tar.gz");
    execFileSync("tar", ["-czf", tarPath, "-C", work, "blackbranch-1.2.0"]);
    const bytes = readFileSync(tarPath);
    const m = manifest({ source: { url: "blackbranch-1.2.0.tar.gz", sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length } });
    writeFileSync(path.join(b.feedDir, "stable.json"), JSON.stringify(signFeed(m, KEY.pem)));
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    assert.match(b.json("results/update-last.json").message, /holds an entry a release may not hold/);
    assert.ok(!existsSync(path.join(b.home, "releases/1.2.0")));
    rmSync(work, { recursive: true, force: true });
  } finally { b.close(); }
});

test("the nightly timer: a feature release waits for the operator; a security release waits while the stream is live, then applies", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    let r = await b.run(["update", "--auto"]);
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /a feature release: apply it from the Admin Panel/);
    assert.equal(b.release(), "releases/1.1.0"); assert.equal(b.stub(), "");
    b.publish("1.2.1", { security: true });
    // Live for a while, then over: the release waits, then applies.
    writeFileSync(path.join(b.fake, "live"), "live");
    const ended = setTimeout(() => writeFileSync(path.join(b.fake, "live"), "offline"), 2500);
    let sawWaiting = false;
    const watch = setInterval(() => { if (b.file("results/update-state.json").includes('"state":"waiting"')) sawWaiting = true; }, 200);
    r = await b.run(["update", "--auto"]);
    clearTimeout(ended); clearInterval(watch);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.ok(sawWaiting, "it said it was waiting for the stream");
    assert.match(r.stdout, /the stream is live: 1\.2\.1 waits/);
    const waitedAt = r.stdout.indexOf("the stream is live"), appliedAt = r.stdout.indexOf("[2/8]");
    assert.ok(waitedAt >= 0 && appliedAt > waitedAt, "nothing was fetched while live");
    assert.equal(b.release(), "releases/1.2.1");
    // A security release that already failed here is not tried again by the timer.
    b.publish("1.2.5", { security: true });
    writeFileSync(path.join(b.fake, "live"), "offline"); writeFileSync(path.join(b.fake, "health-1.2.5"), "1");
    r = await b.run(["update", "--auto"]);
    assert.notEqual(r.status, 0); assert.equal(b.json("results/update-last.json").result, "rolled-back");
    writeFileSync(path.join(b.fake, "stub-calls"), "");
    r = await b.run(["update", "--auto"]);
    assert.equal(r.status, 0); assert.match(r.stdout, /1\.2\.5 failed its health check here before: the timer does not try it again/);
    assert.equal(b.stub(), "", "not tried again"); assert.equal(b.release(), "releases/1.2.1");
    // Live past the longest wait: it gives up until the next quiet hour.
    b.publish("1.2.6", { security: true });
    writeFileSync(path.join(b.fake, "live"), "live");
    r = await b.run(["update", "--auto"], { BB_LIVE_WAIT: "2" });
    assert.equal(r.status, 0); assert.match(r.stdout, /waits for the next quiet hour/); assert.equal(b.release(), "releases/1.2.1");
    assert.equal(b.json("results/update-state.json").state, "idle");
  } finally { b.close(); }
});

test("the Admin Panel's request: the version in the request's name, checked; the update runs as its own unit", async () => {
  const b = await box();
  try {
    mkdirSync(path.join(b.home, "requests"));
    writeFileSync(path.join(b.home, "requests/update-v1.2.0.req"), "");
    writeFileSync(path.join(b.home, "requests/update-v1.2.req"), "");
    writeFileSync(path.join(b.home, "requests/update-v1.2.0;reboot.req"), "");
    let r = await b.run(["process-requests"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(b.calls(), /^systemctl start --no-block blackbranch-update@1\.2\.0\.service$/m);
    assert.equal((b.calls().match(/^systemctl start/gm) ?? []).length, 1, "only the well-formed version starts anything");
    // The last request processed (glob order) was the malformed one; the answer is under the fixed name.
    const res = b.json("results/update.json");
    assert.equal(res.request, "update-v1.2"); assert.equal(res.ok, false); assert.equal(res.message, "not a release version");
    assert.deepEqual(readdirSync(path.join(b.home, "requests")), []);
    assert.ok(!existsSync(path.join(b.home, "results/update-v1.2.0.json")), "the answer is under the fixed name");
    // update-check: the feed read now.
    b.publish("1.2.0");
    writeFileSync(path.join(b.home, "requests/update-check.req"), "");
    r = await b.run(["process-requests"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(b.file("results/update-feed.json"), /"version":"1\.2\.0"/);
    assert.match(b.file("results/update-check.json"), /"verb":"update check","ok":true,.*"message":"1\.2\.0 is available/, "the request's own answer, beside the record");
    assert.match(read("systemd/blackbranch-update@.service"), /^ExecStart=\/usr\/local\/bin\/blackbranch update --apply %i$/m);
    assert.match(read("systemd/blackbranch-update.service"), /^ExecStart=\/usr\/local\/bin\/blackbranch update --auto$/m);
  } finally { b.close(); }
});

test("security: requests cannot overwrite root's records, nothing that changes runs during an update, a replayed feed is not a read", async () => {
  const b = await box();
  try {
    mkdirSync(path.join(b.home, "requests"));
    // (1) A request named after a record is answered by nothing — the records stay root's.
    const last = `${JSON.stringify({ v: 1, at: "2026-10-11T00:00:00Z", from: "1.0.0", to: "1.2.0", result: "rolled-back", ok: false, message: "m" })}\n`;
    writeFileSync(path.join(b.home, "results/update-last.json"), last);
    writeFileSync(path.join(b.home, "results/backup-last.json"), '{"v":1,"ok":true}\n');
    for (const n of ["update-last", "update-state", "update-feed", "backup-last", "doctor-host", "backup-verify-last"]) writeFileSync(path.join(b.home, `requests/${n}.req`), "");
    let r = await b.run(["process-requests"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(b.file("results/update-last.json"), last); assert.equal(b.file("results/backup-last.json"), '{"v":1,"ok":true}\n');
    assert.deepEqual(readdirSync(path.join(b.home, "results")).sort(), ["backup-last.json", "update-last.json"]);
    // (2) While an update holds its lock, a request that changes something is refused; a read is not.
    writeFileSync(path.join(b.home, "state/update.lock"), "");
    // Held by its own process group, and let go of whole (killing flock alone left its sleep holding the lock,
    // which a reader that looks at the lock first now sees: task 107 review 2, L1).
    const holder = hold(path.join(b.home, "state/update.lock"));
    await new Promise((res) => setTimeout(res, 300));
    try {
      for (const n of ["restart-web", "render", "backup", "apply-install", "update-v1.2.0", "update-last", "backup-last", "rebuild"]) writeFileSync(path.join(b.home, `requests/${n}.req`), "");
      const lastBefore = b.file("results/update-last.json"), backupBefore = b.file("results/backup-last.json");
      writeFileSync(path.join(b.fake, "calls"), "");
      r = await b.run(["process-requests"]);
      assert.equal(r.status, 0, r.stderr);
      for (const n of ["restart-web", "render", "backup", "apply-install"]) {
        assert.match(b.file(`results/${n}.json`), /"ok":false,.*"message":"an update is running; try again when it has finished"/, n);
      }
      // An unknown name is answered by nothing during an update too: root's records stay its own
      // (`rebuild` is not a request).
      assert.equal(b.file("results/update-last.json"), lastBefore, "update-last.json not overwritten by a request");
      assert.equal(b.file("results/backup-last.json"), backupBefore, "backup-last.json not overwritten by a request");
      assert.equal(b.file("results/rebuild.json"), "");
      assert.match(r.stderr, /refused an unknown request \(update-last\)/);
      assert.match(b.file("results/update.json"), /an update is running/);
      assert.doesNotMatch(b.calls(), /compose (restart|run|up)|systemctl start/, "nothing ran");
      // The nightly backup and the weekly verify stand aside too (the update made its own backup).
      r = await b.run(["backup", "--scheduled"]);
      assert.equal(r.status, 0); assert.match(r.stdout, /an update is running \(it makes its own backup\): skipped/);
      r = await b.run(["restore", "latest", "--verify", "--scheduled"]);
      assert.equal(r.status, 0); assert.match(r.stdout, /the weekly check waits for next week/);
    } finally { killGroup(holder); }
    await waitUntil(() => spawnSync("flock", ["-n", path.join(b.home, "state/update.lock"), "true"]).status === 0);
    assert.match(read("systemd/blackbranch-verify.service"), /^ExecStart=\/usr\/local\/bin\/blackbranch restore latest --verify --scheduled$/m);
    // (3) A validly signed feed older than one already read is a replay, not a read.
    b.publish("1.2.0");
    r = await b.run(["update", "--check"]);
    assert.equal(r.status, 0, r.stderr);
    const readAt = b.json("results/update-feed.json").readAt;
    const feed = JSON.parse(readFileSync(path.join(b.feedDir, "stable.json"), "utf8"));
    const m = JSON.parse(Buffer.from(feed.payload, "base64").toString("utf8"));
    writeFileSync(path.join(b.feedDir, "stable.json"), JSON.stringify(signFeed({ ...m, published: "2026-01-01T00:00:00Z" }, KEY.pem)));
    r = await b.run(["update", "--check"]);
    assert.notEqual(r.status, 0);
    const c = b.json("results/update-feed.json");
    assert.equal(c.ok, false); assert.match(c.error, /older than one this box read before .*a replayed feed/); assert.equal(c.readAt, readAt, "a replay is not a read");
    assert.equal(c.plainHttp, true, "the lab feed is plain http, and the record says so");
  } finally { b.close(); }
});

test("🔴 a re-signed feed is the same release to a box: an expired feed stops being refused, nothing is installed or offered, and the earlier signing is then a replay", async () => {
  const b = await box({ from: "1.2.0" });
  try {
    b.publish("1.2.0");
    const feed = path.join(b.feedDir, "stable.json");
    const first = readFileSync(feed, "utf8");
    // What the box saw before the publisher signed again: the release's feed, past its expiry.
    signedEarlier(feed);
    let r = await b.run(["update", "--check"]);
    assert.notEqual(r.status, 0);
    assert.equal(b.json("results/update-feed.json").error, "the feed has expired (its publisher has not signed it again)");
    // Signed again, from the folder the release was published from.
    const out = path.join(b.home, "again");
    const s = tool(["resign", "--from", b.feedDir, "--key", keyFileOf(b.home), "--out", out]);
    assert.equal(s.status, 0, s.stderr);
    cpSync(path.join(out, "stable.json"), feed);
    const fresh = manifestOf(feed);
    r = await b.run(["update", "--check"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^up to date: 1\.2\.0 on the stable channel \(the feed's newest is 1\.2\.0\)$/m);
    const c = b.json("results/update-feed.json");
    assert.equal(c.ok, true); assert.equal(c.current, "1.2.0"); assert.equal(c.expires, fresh.expires);
    assert.equal(c.available, null, "no update offered");
    assert.equal(b.file("state/update-feed-published.stable"), `${fresh.published}\n`, "the new signing is the box's floor");
    // The nightly run and an operator's apply: up to date, nothing fetched, stopped, backed up or switched.
    writeFileSync(path.join(b.fake, "calls"), "");
    r = await b.run(["update", "--auto"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    r = await b.run(["update", "--apply", "1.2.0"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /up to date: 1\.2\.0 is the newest release on the stable channel/);
    assert.equal(b.release(), "releases/1.2.0");
    assert.doesNotMatch(b.calls(), /compose (stop|build|up)|BK_TARGET/, "nothing reinstalled");
    assert.deepEqual(readdirSync(path.join(b.home, "releases")), ["1.2.0"]);
    // From its live address (as k would), the key comes from this checkout — which trusts the project's
    // key, not this test's: refused, after the feed was read.
    // (Run without blocking: the feed's server is in this process.)
    const viaUrl = await new Promise((resolve) => execFile(process.execPath, [path.join(root, "tools/release.mjs"), "resign", "--feed", `http://127.0.0.1:${b.port}/stable.json`,
      "--key", keyFileOf(b.home), "--out", path.join(b.home, "again2")], { encoding: "utf8" }, (err, stdout, stderr) => resolve({ status: err ? err.code : 0, stdout, stderr })));
    assert.notEqual(viaUrl.status, 0);
    assert.match(viaUrl.stderr, /the signing key is not the one this release trusts: .*install\/release-key\.pub in this checkout is ed25519:/);
    assert.ok(!existsSync(path.join(b.home, "again2")));
    // The feed signed before it (still valid, published earlier) is now a replay, never a read.
    writeFileSync(feed, JSON.stringify(signFeed({ ...fresh, published: "2026-06-01T00:00:00Z", expires: "2099-01-01T00:00:00Z" }, KEY.pem)));
    r = await b.run(["update", "--check"]);
    assert.notEqual(r.status, 0);
    assert.match(b.json("results/update-feed.json").error, /a replayed feed/);
    assert.ok(first.length > 0, "vacuity: the release was published before it was signed again");
  } finally { b.close(); }
});

test("an update needs the backup's snapshot id from root's own state; a step-3 refusal leaves no copy of .env", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    // The backup container answers ok but names no snapshot: refuse to switch, start the site again.
    writeFileSync(path.join(b.fake, "bin/docker"), FAKE_DOCKER.replace('"snapshot":"5eed5eed5eed5eed",', ""), { mode: 0o755 });
    let r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    assert.match(b.json("results/update-last.json").message, /gave no snapshot id, so nothing was changed/);
    assert.equal(b.release(), "releases/1.1.0"); assert.match(b.calls(), /^compose up -d$/m);
    writeFileSync(path.join(b.fake, "bin/docker"), FAKE_DOCKER, { mode: 0o755 });
    writeFileSync(path.join(b.home, ".env"), `${b.env()}MYSTERY_KEY=1\n`, { mode: 0o600 });
    r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    assert.ok(!existsSync(path.join(b.home, "state/update/env.next")), "the migrated copy of .env is gone after a refusal");
  } finally { b.close(); }
});

// Since task 107 review 2 (L1) a dry run while an update runs stages nothing at all: it says so and stops (75).
test("a dry run while an update is under way says so and stops: the update's release, .env and its copy are untouched", async () => {
  const b = await box();
  let upd = null;
  try {
    b.publish("1.2.0");
    // The real update waits at a barrier while its next release's site is tried (step 5): its
    // release folder is fetched, its .env copy written, its lock held.
    const barrier = `"compose "*"run -d --no-deps --name bb-web-candidate web") touch "$FAKE/at-barrier"; while [ ! -f "$FAKE/go" ]; do sleep 0.1; done ;;\n`;
    writeFileSync(path.join(b.fake, "bin/docker"), FAKE_DOCKER.replace('case "$*" in\n', `case "$*" in\n  ${barrier}`), { mode: 0o755 });
    upd = b.run(["update", "--apply", "1.2.0"]);
    for (let i = 0; i < 300 && !existsSync(path.join(b.fake, "at-barrier")); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(existsSync(path.join(b.fake, "at-barrier")), "the update reached its barrier");
    const next = path.join(b.home, "releases/1.2.0");
    const envNext = b.file("state/update/env.next"), env = b.env(), nextFiles = readdirSync(next).sort();
    assert.ok(envNext.length > 0 && nextFiles.includes("install"));
    const folder = readdirSync(path.join(b.home, "state/update")).sort();
    const dry = await b.run(["update", "--dry-run"]);
    assert.equal(dry.status, 75, `${dry.stdout}\n${dry.stderr}`);
    assert.match(dry.stderr, /an update is running now \(to 1\.2\.0; sudo blackbranch status shows its step\): update --check and --dry-run say nothing until it has finished/);
    assert.doesNotMatch(dry.stdout + dry.stderr, /can be applied/);
    assert.ok(existsSync(path.join(next, "install/blackbranch")), "the update's release folder is still there");
    assert.deepEqual(readdirSync(next).sort(), nextFiles);
    assert.equal(b.file("state/update/env.next"), envNext, "the update's .env copy is its own");
    assert.equal(b.env(), env, ".env untouched");
    assert.deepEqual(readdirSync(path.join(b.home, "state/update")).sort(), folder, "the dry run makes nothing in the update's folder");
    writeFileSync(path.join(b.fake, "go"), "");
    const r = await upd;
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(b.release(), "releases/1.2.0");
    assert.ok(existsSync(path.join(b.home, "release/install/blackbranch")), "the release switched to is whole");
    assert.equal(b.json("results/update-last.json").result, "updated");
  } finally { writeFileSync(path.join(b.fake, "go"), ""); await upd; b.close(); }
});

test("a second update refused by the lock leaves the running update's snapshot record alone", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.home, "state/update.lock"), "");
    writeFileSync(path.join(b.home, "state/backup-snapshot-last"), "5eed5eed5eed5eed\n");
    const holder = execFile("flock", [path.join(b.home, "state/update.lock"), "sleep", "20"]);
    await new Promise((res) => setTimeout(res, 300));
    try {
      const r = await b.run(["update", "--apply", "1.2.0"]);
      assert.notEqual(r.status, 0); assert.match(r.stderr, /an update is already running/);
      assert.equal(b.file("state/backup-snapshot-last"), "5eed5eed5eed5eed\n", "the running update's snapshot id is still there for its rollback");
    } finally { holder.kill(); }
  } finally { b.close(); }
});

// ── install.sh over an existing install ──────────────────────────────────────────────────────
// install.sh run as "root" (a stand-in `id`) against a box made by box(). The test hook
// BB_INSTALL_TEST_STOP=preflight stops it where it would start on the host (section 1), so nothing
// here ever reaches apt, Docker or /usr/local/bin.
const runInstaller = async (b, script, args = [], extraEnv = {}, input = null) => {
  const bin = path.join(b.fake, "root-bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "id"), "#!/bin/sh\necho 0\n", { mode: 0o755 });
  const c = spawn("setsid", input === null ? ["bash", script, ...args] : ["bash", "-s", "--", ...args], { cwd: b.home, stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, BB_HOME: b.home, PATH: `${bin}:/usr/bin:/bin`, ...extraEnv } });
  let stdout = "", stderr = "";
  c.stdout.on("data", (d) => { stdout += d; }); c.stderr.on("data", (d) => { stderr += d; });
  c.stdin.end(input ?? "");
  const status = await ended(c, `install.sh ${args.join(" ")}`);
  return { status, stdout, stderr };
};

test("install.sh over an existing install: the same release re-runs (a repair); another release, an older one or another key is refused before anything changes", async () => {
  const b = await box();
  try {
    const base = `http://127.0.0.1:${b.port}`;
    cut(miniTree(path.join(b.home, "tree-1.2.0"), { stub: STUB("1.2.0") }), b.feedDir, "1.2.0", ["--base-url", base]);
    const unpack = (v) => {
      const x = mkdtempSync(path.join(tmpdir(), "bb-inst-"));
      execFileSync("tar", ["-xzf", path.join(b.feedDir, `blackbranch-${v}.tar.gz`), "-C", x, "--strip-components=1"]);
      return x;
    };
    const B = unpack("1.2.0");
    const env = b.env(), releases = readdirSync(path.join(b.home, "releases")).sort();
    const unchanged = (r, why) => {
      assert.notEqual(r.status, 0, `${why}: refused`);
      assert.doesNotMatch(r.stdout, /Checking the box|Copying the release/, `${why}: refused before the host or the release was touched`);
      assert.match(r.stderr, /nothing was changed/, why);
      assert.equal(b.release(), "releases/1.1.0", `${why}: the release in use is the same`);
      assert.deepEqual(readdirSync(path.join(b.home, "releases")).sort(), releases, `${why}: no release added`);
      assert.equal(b.env(), env, `${why}: .env untouched`);
    };
    try {
      // A newer release's installer: the update is the way (backup, candidate, health, rollback, lock).
      let r = await runInstaller(b, path.join(B, "install/install.sh"), ["--domain", "example.test"]);
      unchanged(r, "a newer installer");
      assert.match(r.stderr, /this box runs release 1\.1\.0; this installer is 1\.2\.0\..*sudo blackbranch update/s);
      // The one-line form of a newer release: refused before it fetches anything.
      r = await runInstaller(b, null, [], { BB_BOOTSTRAP_NO_EXEC: "1" }, readFileSync(path.join(b.feedDir, "install.sh"), "utf8"));
      unchanged(r, "the one-line form of a newer release");
      assert.doesNotMatch(r.stdout, /Fetching release/);
      // An older release's installer.
      const A0 = mkdtempSync(path.join(tmpdir(), "bb-inst-"));
      cpSync(B, A0, { recursive: true }); writeFileSync(path.join(A0, "RELEASE"), "1.0.0\n");
      r = await runInstaller(b, path.join(A0, "install/install.sh"));
      unchanged(r, "an older installer"); assert.match(r.stderr, /never install an older release over a newer one/);
      rmSync(A0, { recursive: true, force: true });
      // The release the box runs: a repair, allowed through.
      const A = path.join(b.home, "releases/1.1.0/install/install.sh");
      r = await runInstaller(b, A, [], { BB_INSTALL_TEST_STOP: "preflight" });
      assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /preflight passed/);
      // …but not with a key other than the one the box trusts.
      const other = path.join(b.home, "other.pub"); writeFileSync(other, `${OTHER.pub}\n`);
      r = await runInstaller(b, A, ["--release-key", other], { BB_INSTALL_TEST_STOP: "preflight" });
      unchanged(r, "another key"); assert.match(r.stderr, /this box already trusts another release key/);
      r = await runInstaller(b, path.join(B, "install/install.sh"), ["--release-key", other]);
      unchanged(r, "a newer installer with another key");
    } finally { rmSync(B, { recursive: true, force: true }); }
  } finally { b.close(); }
});

test("install.sh shares the updater's lock: a repair while an update runs says so and stops; a release moved under it is never switched back", async () => {
  const b = await box();
  try {
    // A repair of the running release, with `chown root:` stood in (it needs root).
    mkdirSync(path.join(b.fake, "root-bin"), { recursive: true });
    writeFileSync(path.join(b.fake, "root-bin/chown"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const A = path.join(b.home, "releases/1.1.0/install/install.sh");
    // An update holds the lock: the installer waits a bounded time, then stops before its first check.
    writeFileSync(path.join(b.home, "state/update.lock"), "");
    // -o: the lock is flock's own, not its sleep's, so killing the holder releases it.
    const holder = execFile("flock", ["-o", path.join(b.home, "state/update.lock"), "sleep", "20"]);
    await new Promise((res) => setTimeout(res, 300));
    try {
      const r = await runInstaller(b, A, [], { BB_INSTALL_TEST_STOP: "preflight", BB_INSTALL_LOCK_WAIT: "1" });
      assert.notEqual(r.status, 0, "refused while the update holds the lock");
      assert.match(r.stderr, /blackbranch update is running/);
      assert.doesNotMatch(r.stdout, /preflight passed/);
    } finally { holder.kill(); }
    await new Promise((res) => setTimeout(res, 300));
    // A release moved by something that does not take the lock, between the first check and the
    // switch (the hold hook pauses the installer there): refused, the pointer left where it was moved.
    b.installRelease("1.2.0");
    const fifo = path.join(b.home, "hold");
    execFileSync("mkfifo", [fifo]);
    const running = runInstaller(b, A, [], { BB_INSTALL_TEST_STOP: "env", BB_INSTALL_TEST_HOLD: fifo });
    let fd = null;
    for (let i = 0; i < 200 && fd === null; i++) {   // the installer opens the FIFO once it reaches the hold
      try { fd = openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK); } catch { await new Promise((res) => setTimeout(res, 50)); }
    }
    if (fd === null) { const r = await running; assert.fail(`the installer never reached the hold before the pointer switch (exit ${r.status}):\n${r.stdout}\n${r.stderr}`); }
    rmSync(path.join(b.home, "release")); symlinkSync("releases/1.2.0", path.join(b.home, "release"));
    writeSync(fd, "go\n"); closeSync(fd);
    const r = await running;
    assert.notEqual(r.status, 0, "refused");
    assert.match(r.stderr, /the release this box runs changed while this installer ran \(1\.1\.0 → 1\.2\.0\)/);
    assert.equal(b.release(), "releases/1.2.0", "the newer release is not switched back to the older one");
  } finally { b.close(); }
});

test("a dashboard tunnel's token never rides on the command line: read from a file (or typed), checked, written to .env", async () => {
  const b = await box();
  const fresh = mkdtempSync(path.join(tmpdir(), "bb-fresh-"));
  try {
    mkdirSync(path.join(b.fake, "root-bin"), { recursive: true });
    writeFileSync(path.join(b.fake, "root-bin/chown"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const tree = miniTree(path.join(b.home, "tree-token"));
    const token = `eyJ${"a1B2".repeat(40)}`;
    const install = (...args) => runInstaller(b, path.join(tree, "install/install.sh"), ["--domain", "site.test", "--mode", "tunnel", ...args],
      { BB_HOME: fresh, BB_INSTALL_TEST_STOP: "env" });
    // The old form — the token as an argument, readable in `ps` and kept in sudo's log — is refused.
    let r = await install("--tunnel-token", token);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--tunnel-token takes no value: a token on the command line is visible to every account on the box/);
    assert.ok(!existsSync(path.join(fresh, ".env")));
    // Not a token (a line break, a quote): refused before .env is written.
    const bad = path.join(b.home, "bad-token");
    writeFileSync(bad, 'abc" X=1\n');
    r = await install("--tunnel-token-file", bad);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /is not a Cloudflare tunnel token/);
    assert.ok(!existsSync(path.join(fresh, ".env")));
    const file = path.join(b.home, "token");
    writeFileSync(file, `${token}\n`, { mode: 0o600 });
    r = await install("--tunnel-token-file", file);
    assert.equal(r.status, 0, r.stderr);
    assert.match(readFileSync(path.join(fresh, ".env"), "utf8"), new RegExp(`^CLOUDFLARE_TUNNEL_TOKEN=${token}$`, "m"));
    // Install verification pass, item 8b: a token given again on a re-run was silently ignored once
    // .env existed — a wrong token could only be fixed by editing .env by hand. Given explicitly, it
    // replaces the old one (checked the same way), and the installer says so.
    const envOf = () => readFileSync(path.join(fresh, ".env"), "utf8");
    const token2 = `eyJ${"z9Y8".repeat(40)}`;
    writeFileSync(file, `${token2}\n`, { mode: 0o600 });
    r = await install("--tunnel-token-file", file);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /tunnel token replaced in .*\.env/);
    assert.match(envOf(), new RegExp(`^CLOUDFLARE_TUNNEL_TOKEN=${token2}$`, "m"));
    assert.doesNotMatch(envOf(), new RegExp(token), "the old token is gone");
    assert.doesNotMatch(r.stdout + r.stderr, new RegExp(token2), "the token is never printed");
    // The same token again: nothing to do, said.
    r = await install("--tunnel-token-file", file);
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /tunnel token unchanged/);
    // Not a token: refused, .env as it was.
    const before = envOf();
    r = await install("--tunnel-token-file", bad);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /is not a Cloudflare tunnel token/);
    assert.equal(envOf(), before);
    // No token given: kept.
    r = await install();
    assert.equal(r.status, 0, r.stderr); assert.equal(envOf(), before);
    // A box whose tunnel was made by signing in (no token in .env) — R1.6: after a move whose old
    // tunnel was deleted this was a dead end, refused. Now the dashboard tunnel takes over: the token
    // is written, and the signed-in tunnel's config is set aside so the token's is written instead.
    writeFileSync(path.join(fresh, ".env"), before.replace(/^CLOUDFLARE_TUNNEL_TOKEN=.*$/m, "CLOUDFLARE_TUNNEL_TOKEN="), { mode: 0o600 });
    mkdirSync(path.join(fresh, "cloudflared"), { recursive: true });
    writeFileSync(path.join(fresh, "cloudflared/config.yml"), "tunnel: 11111111-2222-3333-4444-555555555555\ncredentials-file: /etc/cloudflared/11111111-2222-3333-4444-555555555555.json\n");
    r = await install("--tunnel-token-file", file);
    assert.equal(r.status, 0, r.stderr);
    assert.match(envOf(), new RegExp(`^CLOUDFLARE_TUNNEL_TOKEN=${token2}$`, "m"));
    assert.match(r.stdout, /the tunnel made by signing in is replaced by the dashboard tunnel whose token you gave/);
    assert.ok(!existsSync(path.join(fresh, "cloudflared/config.yml")), "the signed-in tunnel's config is set aside");
    assert.equal(readdirSync(path.join(fresh, "cloudflared")).filter((f) => f.startsWith("config.yml.signed-in-")).length, 1, "kept beside it, not deleted");
  } finally { rmSync(fresh, { recursive: true, force: true }); b.close(); }
  for (const doc of [read("README.md"), readFileSync(path.join(root, "docs/public/install.md"), "utf8")]) {
    assert.doesNotMatch(doc, /--tunnel-token <token>/, "the docs never show the token as an argument");
    assert.match(doc, /--tunnel-token-file/);
  }
  // The roles' passwords reach psql from its environment (\getenv), never its command line.
  const init = read("postgres/init-databases.sh");
  assert.doesNotMatch(init, /-v [a-z_]+_pw=/);
  for (const [v, e] of [["stream_pw", "STREAM_DB_PASSWORD"], ["synapse_pw", "SYNAPSE_DB_PASSWORD"], ["mas_pw", "MAS_DB_PASSWORD"]]) {
    assert.match(init, new RegExp(`\\n\\\\getenv ${v} ${e}\\n`));
  }
});

test("a secret the generator could not make stops the installer: .env is never written with an empty one", async () => {
  const b = await box();
  const fresh = mkdtempSync(path.join(tmpdir(), "bb-fresh-"));
  try {
    const bin = path.join(b.fake, "root-bin");
    mkdirSync(bin, { recursive: true });
    // root's chown, logged: what the installer hands to whom.
    writeFileSync(path.join(bin, "chown"), `#!/bin/sh\necho "$*" >> "${b.fake}/chown-calls"\nexit 0\n`, { mode: 0o755 });
    // openssl fails on its fifth call (one secret part-way down the list), as a broken RNG or a full /tmp would.
    writeFileSync(path.join(bin, "openssl"), `#!/bin/sh\nn=$(cat "${b.fake}/openssl-n" 2>/dev/null || echo 0); n=$((n + 1)); echo $n > "${b.fake}/openssl-n"\n[ "$n" -ge 5 ] && exit 1\nexec /usr/bin/openssl "$@"\n`, { mode: 0o755 });
    const tree = miniTree(path.join(b.home, "tree-rng"));
    const r = await runInstaller(b, path.join(tree, "install/install.sh"), ["--domain", "site.test", "--mode", "direct"],
      { BB_HOME: fresh, BB_INSTALL_TEST_STOP: "env" });
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(r.stderr, /could not generate .* — nothing was written/);
    assert.ok(!existsSync(path.join(fresh, ".env")), "no .env with an empty secret");
    assert.deepEqual(readdirSync(fresh).filter((f) => f.startsWith(".env")), [], "no half-written copy");
    assert.ok(!existsSync(path.join(fresh, "state/recovery-sheet-due")), "no install, so no recovery sheet due");
    // A generator that works: every secret is there, at its full length. (And the box already has an
    // account with Synapse's uid: said, since that uid owns the homeserver's config.)
    rmSync(path.join(bin, "openssl"));
    writeFileSync(path.join(bin, "getent"), '#!/bin/sh\n[ "$1 $2" = "passwd 991" ] && { echo "casey:x:991:991::/home/casey:/bin/sh"; exit 0; }\n[ "$1 $2" = "passwd 1000" ] && { echo "robin:x:1000:1000::/home/robin:/bin/sh"; exit 0; }\nexit 2\n', { mode: 0o755 });
    const ok = await runInstaller(b, path.join(tree, "install/install.sh"), ["--domain", "site.test", "--mode", "direct"],
      { BB_HOME: fresh, BB_INSTALL_TEST_STOP: "env" });
    assert.equal(ok.status, 0, ok.stderr);
    const env = readFileSync(path.join(fresh, ".env"), "utf8");
    for (const [k, n] of [["POSTGRES_PASSWORD", 48], ["AUTH_SECRET", 64], ["BACKUP_PASSPHRASE", 48], ["SYNAPSE_FORM_SECRET", 64]]) {
      assert.match(env, new RegExp(`^${k}=[0-9a-f]{${n}}$`, "m"), k);
    }
    assert.match(env, /^MATRIX_OAUTH_CLIENT_ID=[0-9A-Z]{26}$/m);
    // A new install's recovery sheet is due (root's own record); a re-run over it never makes it due again.
    assert.ok(existsSync(path.join(fresh, "state/recovery-sheet-due")), "the new install's sheet is due");
    rmSync(path.join(fresh, "state/recovery-sheet-due"));
    const again = await runInstaller(b, path.join(tree, "install/install.sh"), ["--domain", "site.test", "--mode", "direct"],
      { BB_HOME: fresh, BB_INSTALL_TEST_STOP: "env" });
    assert.equal(again.status, 0, again.stderr);
    assert.ok(!existsSync(path.join(fresh, "state/recovery-sheet-due")), "an existing install's sheet is not made due again");
    assert.match(ok.stdout, /the host account casey has uid 991, the one Synapse runs as/);
    // uid 1000, on most hosts the first person's account, is no service's on a new install: the site, stream-api
    // and stream-ingest have their own account (task 97), and so does the Discord bridge (task 107).
    assert.doesNotMatch(ok.stdout, /robin has uid 1000/);
    assert.match(env, /^BB_APP_UID=60790$/m, "a new install's services have their own account");
    // The install's home is root's and its group's alone: an account that shares a service's uid cannot
    // walk into it (the tunnel's credentials, the site's drop box, the recovery sheet).
    assert.equal(statSync(fresh).mode & 0o777, 0o750, "the install's home is 750");
    // ... and its group is root's, even for a home that existed before with another group.
    assert.match(readFileSync(path.join(b.fake, "chown-calls"), "utf8"), new RegExp(`^root:root ${fresh.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m"));
    assert.match(read("blackbranch"), /\n {2}if \[ "\$\(id -u\)" = 0 \]; then chown root:root "\$BB_HOME"; fi\n {2}chmod 750 "\$BB_HOME"\n/, "`up` puts the group back on a box made before");
    assert.doesNotMatch(ok.stdout, /uid 65532/, "only the uids that are taken");
  } finally { rmSync(fresh, { recursive: true, force: true }); b.close(); }
});

test("install.sh stops when the release copy refuses a private file: no release selected, no partial copy left, nothing written", async () => {
  const b = await box();
  const fresh = mkdtempSync(path.join(tmpdir(), "bb-fresh-"));
  try {
    mkdirSync(path.join(b.fake, "root-bin"), { recursive: true });
    writeFileSync(path.join(b.fake, "root-bin/chown"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    // A file the copy's selection lets through and the forbidden list refuses (a pattern this tree's
    // list holds; nested agent folders the copy now leaves out before the list sees them).
    const tree = miniTree(path.join(b.home, "tree-leaky"));
    appendFileSync(path.join(tree, "install/release-forbidden.txt"), "^stream-api/private-notes\\.txt$\n");
    writeFileSync(path.join(tree, "stream-api/private-notes.txt"), "private\n");
    const r = await runInstaller(b, path.join(tree, "install/install.sh"), ["--domain", "example.test", "--mode", "tunnel"],
      { BB_HOME: fresh, BB_INSTALL_TEST_STOP: "env" });
    assert.notEqual(r.status, 0, `refused:\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stderr, /private files in the release:\nstream-api\/private-notes\.txt/);
    assert.ok(!existsSync(path.join(fresh, "release")), "no release selected");
    assert.ok(!existsSync(path.join(fresh, "releases/local")), "the partial copy this run made is removed");
    assert.ok(!existsSync(path.join(fresh, ".env")), "stopped before .env");
  } finally { rmSync(fresh, { recursive: true, force: true }); b.close(); }
});

// A stand-in cloudflared (as `docker run … cloudflare/cloudflared … tunnel <cmd>`), its account in
// $FAKE/cf: the tunnels made (cf/tunnels: "<name> <uuid>"), the routes (cf/routes), the names whose
// route fails (cf/route-fail: one per line — a record the name already has).
const FAKE_CLOUDFLARED = `#!/usr/bin/env bash
echo "$*" >> "$FAKE/cf/calls"
dir=""; prev=""; for a in "$@"; do [ "$prev" = -v ] && dir="\${a%%:*}"; prev="$a"; done
while [ $# -gt 0 ] && [ "$1" != tunnel ]; do shift; done; shift
case "$1" in
  login) echo "cert" > "$dir/cert.pem" ;;
  list) n="$3"; u=$(awk -v n="$n" '$1 == n { print $2 }' "$FAKE/cf/tunnels" 2>/dev/null)
        if [ -n "$u" ]; then printf '[{"id":"%s","name":"%s","connections":[]}]\\n' "$u" "$n"; else echo '[]'; fi ;;
  create) n="$2"
          if grep -q "^$n " "$FAKE/cf/tunnels" 2>/dev/null; then echo "failed to create tunnel: tunnel with name already exists" >&2; exit 1; fi
          u=$(cat /proc/sys/kernel/random/uuid); echo "$n $u" >> "$FAKE/cf/tunnels"; echo '{"creds":1}' > "$dir/$u.json"
          echo "Created tunnel $n with id $u" ;;
  route) h="$4"
         if grep -qx "$h" "$FAKE/cf/route-fail" 2>/dev/null; then echo "Failed to add route: code: 1003, reason: An A, AAAA, or CNAME record with that host already exists." >&2; exit 1; fi
         echo "$h" >> "$FAKE/cf/routes"; echo "Added CNAME $h which will route to this tunnel" ;;
  *) exit 2 ;;
esac
`;

test("install verification pass: direct mode with a name that does not lead to this box says so plainly, and still finishes", async () => {
  const b = await box();
  const fresh = mkdtempSync(path.join(tmpdir(), "bb-fresh-"));
  try {
    const bin = path.join(b.fake, "root-bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, "chown"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    // This box's own addresses (TEST-NET ranges), and what each name resolves to (fake/dns: "<name> <address>").
    // Docker's default bridge (a private address, assembled here: the tree holds no literal one).
    const bridge = [172, 17, 0, 1].join(".");
    writeFileSync(path.join(bin, "ip"), `#!/bin/sh\necho '2: eth0    inet 198.51.100.7/24 brd 198.51.100.255 scope global eth0'\necho '2: eth0    inet6 2001:db8::7/64 scope global'\necho '3: docker0    inet ${bridge}/16 scope global docker0'\n`, { mode: 0o755 });
    writeFileSync(path.join(bin, "getent"), `#!/bin/sh\nawk -v n="$2" '$1 == n { print $2 "  STREAM " n }' "${b.fake}/dns"\n`, { mode: 0o755 });
    const tree = miniTree(path.join(b.home, "tree-direct"));
    const install = (...args) => runInstaller(b, path.join(tree, "install/install.sh"), ["--domain", "site.test", "--mode", "direct", ...args],
      { BB_HOME: fresh, BB_INSTALL_TEST_STOP: "front-door" });
    // Every name on this box: no warning.
    writeFileSync(path.join(b.fake, "dns"), "site.test 198.51.100.7\napi.site.test 198.51.100.7\nmatrix.site.test 2001:db8::7\n");
    let r = await install();
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /not an address of this server/);
    // Before: a name pointing elsewhere passed ("site.test → 203.0.113.9"), the install finished
    // "healthy" and printed a setup link that could not open. Now it is said, and the install goes on.
    writeFileSync(path.join(b.fake, "dns"), "site.test 203.0.113.9\napi.site.test 198.51.100.7\nmatrix.site.test 203.0.113.9\n");
    r = await install();
    assert.equal(r.status, 0, `still finishes:\n${r.stderr}`);
    assert.match(r.stderr, /site\.test and matrix\.site\.test resolve to 203\.0\.113\.9, which is not an address of this server \(198\.51\.100\.7 2001:db8::7\)/);
    assert.match(r.stderr, /certificates will not issue and the setup link will not open/);
    assert.match(r.stderr, /router that forwards ports 80 and 443/, "the one case where that is fine is named");
    // --skip-dns-check skips this too (the operator said the names are not ready yet).
    r = await install("--skip-dns-check");
    assert.equal(r.status, 0); assert.doesNotMatch(r.stderr, /not an address of this server/);
  } finally { rmSync(fresh, { recursive: true, force: true }); b.close(); }
  // Said again at the very end, beside the setup link, where it is read.
  assert.match(read("install.sh"), /\n\[ -z "\$NAME_WARNING" \] \|\| printf '\\n   ⚠ %s\\n\\n' "\$NAME_WARNING" >&2\n# The one setup link/);
});

test("tunnel mode: a route that fails stops the installer before config.yml; the re-run uses the same tunnel and routes every name", async () => {
  const b = await box();
  const fresh = mkdtempSync(path.join(tmpdir(), "bb-fresh-"));
  try {
    const bin = path.join(b.fake, "root-bin"), cf = path.join(b.fake, "cf");
    mkdirSync(bin, { recursive: true }); mkdirSync(cf);
    writeFileSync(path.join(bin, "chown"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(path.join(bin, "docker"), FAKE_CLOUDFLARED, { mode: 0o755 });
    const tree = miniTree(path.join(b.home, "tree-tunnel"));
    const install = () => runInstaller(b, path.join(tree, "install/install.sh"), ["--domain", "site.test", "--mode", "tunnel"],
      { BB_HOME: fresh, BB_INSTALL_TEST_STOP: "front-door", FAKE: b.fake });
    const cfdir = path.join(fresh, "cloudflared"), config = path.join(cfdir, "config.yml");
    // The bare domain already has a record: its route fails.
    writeFileSync(path.join(cf, "route-fail"), "site.test\n");
    let r = await install();
    assert.notEqual(r.status, 0, `stopped:\n${r.stdout}`);
    assert.match(r.stderr, /routing site\.test to the tunnel failed: .*record with that host already exists.*remove it in Cloudflare's dashboard, then run this again/s);
    assert.ok(!existsSync(config), "config.yml is not written while a route is missing");
    const tunnels = () => readFileSync(path.join(cf, "tunnels"), "utf8").trim().split("\n");
    assert.equal(tunnels().length, 1);
    // The record removed: the re-run finds the tunnel it made (a second create would fail on its name) and routes all three.
    rmSync(path.join(cf, "route-fail"));
    r = await install();
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /using the tunnel an earlier run made \(blackbranch-site\.test\)/);
    assert.equal(tunnels().length, 1, "one tunnel, made once");
    assert.deepEqual(readFileSync(path.join(cf, "routes"), "utf8").trim().split("\n"), ["site.test", "api.site.test", "matrix.site.test"]);
    const uuid = tunnels()[0].split(" ")[1];
    assert.equal(readFileSync(config, "utf8"), `tunnel: ${uuid}\ncredentials-file: /etc/cloudflared/${uuid}.json\nno-autoupdate: true\ningress:\n  - service: http://caddy:80\n`);
    // The account-wide sign-in certificate is gone once the routes are in: the running tunnel needs
    // only its own credentials, and this folder is mounted into cloudflared and backed up.
    assert.ok(!existsSync(path.join(cfdir, "cert.pem")), "cert.pem removed after the routes");
    assert.ok(existsSync(path.join(cfdir, `${uuid}.json`)), "the tunnel's own credentials stay");
    // Configured: a third run changes nothing — but takes away a certificate an older install left.
    const calls = readFileSync(path.join(cf, "calls"), "utf8");
    writeFileSync(path.join(cfdir, "cert.pem"), "left by an older installer\n");
    r = await install();
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /tunnel already configured/);
    assert.equal(readFileSync(path.join(cf, "calls"), "utf8"), calls);
    assert.ok(!existsSync(path.join(cfdir, "cert.pem")));
    assert.match(read("backup/run.sh"), /--exclude \/bb\/home\/cloudflared\/cert\.pem/, "and a backup never takes one");
    // A tunnel of that name whose credentials are not on this box: said, never a second tunnel.
    rmSync(config); rmSync(path.join(cfdir, `${uuid}.json`));
    r = await install();
    assert.notEqual(r.status, 0); assert.match(r.stderr, /the tunnel blackbranch-site\.test exists in Cloudflare, but its credentials are not on this server/);
    // R1.6: that is exactly what a move looks like. The refusal names the way through, and --moving
    // takes it: no sign-in, no tunnel made, nothing written for one — the restore brings the site's own.
    assert.match(r.stderr, /Moving the site here from another server\? Run this again with --moving: the restore brings the tunnel back/);
    const before = readFileSync(path.join(cf, "calls"), "utf8");
    r = await runInstaller(b, path.join(tree, "install/install.sh"), ["--domain", "site.test", "--mode", "tunnel", "--moving"],
      { BB_HOME: fresh, BB_INSTALL_TEST_STOP: "front-door", FAKE: b.fake });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /moving: no tunnel is made here — the restore brings back the site's own tunnel/);
    assert.equal(readFileSync(path.join(cf, "calls"), "utf8"), before, "no Cloudflare call at all");
    assert.ok(!existsSync(config), "no tunnel config: the snapshot's goes here");
    assert.equal(tunnels().length, 1);
  } finally { rmSync(fresh, { recursive: true, force: true }); b.close(); }
  // A move starts nothing and prints no setup link: the restore does the rest (and starts the site).
  const inst = read("install.sh");
  const moving = inst.indexOf('if [ "$MOVING" = 1 ]; then\n  exec 9>&-'), up = inst.indexOf("/usr/local/bin/blackbranch up");
  assert.ok(moving > 0 && moving < up, "the move's stop comes before `up`");
  assert.match(inst.slice(moving, up), /sudo blackbranch restore latest --with-env/);
  assert.match(inst.slice(moving, up), /\n {2}exit 0\nfi\n/);
});

// Every path's type, mode, size and mtime, then every file's content hash: equal means the tree is
// byte-for-byte (and stat-for-stat) what it was.
const treeState = (dir) => execFileSync("bash", ["-c",
  'cd "$1" && find . -printf "%p %y %m %s %T@\\n" | LC_ALL=C sort && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum', "_", dir], { encoding: "utf8" });

test("a refused repair of the selected release leaves it byte-for-byte as it was, the pointer where it was, no copy beside it", async () => {
  const b = await box();
  const src = mkdtempSync(path.join(tmpdir(), "bb-repair-"));
  try {
    mkdirSync(path.join(b.fake, "root-bin"), { recursive: true });
    writeFileSync(path.join(b.fake, "root-bin/chown"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const rel = path.join(b.home, "releases/1.1.0");
    const before = treeState(rel), listing = readdirSync(path.join(b.home, "releases")).sort();
    // The same release (so a repair), changed AND carrying a file the forbidden list refuses.
    cpSync(rel, src, { recursive: true });
    writeFileSync(path.join(src, "stream-api/index.js"), "// replaced\n");
    appendFileSync(path.join(src, "install/release-forbidden.txt"), "^stream-api/private-notes\\.txt$\n");
    writeFileSync(path.join(src, "stream-api/private-notes.txt"), "private\n");
    const r = await runInstaller(b, path.join(src, "install/install.sh"), [], { BB_INSTALL_TEST_STOP: "env" });
    assert.notEqual(r.status, 0, `refused:\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /Copying the release \(1\.1\.0\)/, "it got as far as the copy");
    assert.match(r.stderr, /private files in the release:\nstream-api\/private-notes\.txt/);
    assert.match(r.stderr, /no release was selected; .*releases\/1\.1\.0 is as it was/);
    assert.equal(treeState(rel), before, "neither the replacement source nor the private file reached the release in use");
    assert.equal(b.release(), "releases/1.1.0", "the pointer is unchanged");
    assert.deepEqual(readdirSync(path.join(b.home, "releases")).sort(), listing, "no staging copy left beside it");
  } finally { rmSync(src, { recursive: true, force: true }); b.close(); }
});

test("an interrupted release copy leaves the destination as it was or complete, never half; the next run cleans up and succeeds", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-copy-"));
  try {
    const script = path.join(here, "release-copy.sh");
    const tree = miniTree(path.join(work, "tree"));
    const releases = path.join(work, "releases"), dest = path.join(releases, "1.1.0");
    execFileSync("bash", [script, tree, dest]);
    writeFileSync(path.join(dest, "RELEASE"), "1.1.0\n");   // outside the selection: a copy keeps it
    const before = treeState(dest);
    writeFileSync(path.join(tree, "stream-api/index.js"), "// next\n");
    // Stand-ins that do the real work, then kill the copy at one point: rsync once it has copied
    // part of the tree, mv right after the old release was moved aside (before the new one is in).
    const fake = path.join(work, "fake");
    mkdirSync(fake);
    writeFileSync(path.join(fake, "rsync"), '#!/bin/bash\nPATH=/usr/bin:/bin rsync --exclude=/stream-api/ "$@"\nkill -KILL $PPID\n', { mode: 0o755 });
    writeFileSync(path.join(fake, "mv"), '#!/bin/bash\nPATH=/usr/bin:/bin mv "$@"; rc=$?\n[ "$2" = "$FAKE_MV_AT" ] && kill -"$FAKE_MV_SIG" $PPID\nexit $rc\n', { mode: 0o755 });
    // A copy killed with SIGKILL cannot remove its own temp file (its change list): its temp folder is
    // this test's, so the file goes with `work` and not into the machine's /tmp on every run.
    const tmp = path.join(work, "tmp");
    mkdirSync(tmp);
    const copy = (env = {}, withFakes = true) => spawnSync("bash", [script, tree, dest], { encoding: "utf8",
      env: { ...process.env, TMPDIR: tmp, PATH: withFakes ? `${fake}:/usr/bin:/bin` : process.env.PATH, ...env } });
    const others = () => readdirSync(releases).filter((f) => f !== "1.1.0");
    // 1. Killed mid-copy (SIGKILL: no trap runs). The release is untouched; a hidden staging folder may remain.
    let r = copy({ FAKE_MV_AT: "-" });
    assert.notEqual(r.status, 0, "the copy died");
    assert.equal(treeState(dest), before, "killed mid-copy: the release is as it was");
    assert.ok(others().every((f) => f.startsWith(".")), `nothing that looks like a release: ${others()}`);
    rmSync(path.join(fake, "rsync"));
    // 2. Terminated between the two renames: the exit trap puts the old release back.
    r = copy({ FAKE_MV_AT: dest, FAKE_MV_SIG: "TERM" });
    assert.notEqual(r.status, 0, "the copy was terminated");
    assert.equal(treeState(dest), before, "terminated mid-swap: the old release is back");
    assert.deepEqual(others(), [], "the trap cleaned up");
    // 3. Killed between the two renames (no trap): the old release waits beside it, under a hidden
    // name, and the next run puts it back before it copies.
    r = copy({ FAKE_MV_AT: dest, FAKE_MV_SIG: "KILL" });
    assert.notEqual(r.status, 0, "the copy was killed");
    assert.ok(!existsSync(dest), "the one window a directory swap has: between two renames");
    assert.ok(others().length > 0 && others().every((f) => f.startsWith(".")));
    r = copy({ FAKE_MV_AT: "-" }, false);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^1 file\(s\) changed\n$/, "counted against the release that was put back");
    assert.equal(readFileSync(path.join(dest, "stream-api/index.js"), "utf8"), "// next\n");
    assert.equal(readFileSync(path.join(dest, "RELEASE"), "utf8"), "1.1.0\n");
    assert.deepEqual(others(), [], "no leftovers after a good run");
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("a repair copy counts the real changes against the release it replaces, and swaps in only once complete", () => {
  const work = mkdtempSync(path.join(tmpdir(), "bb-copy-"));
  try {
    const script = path.join(here, "release-copy.sh");
    const tree = miniTree(path.join(work, "tree"));
    const dest = path.join(work, "releases/1.1.0");
    const first = execFileSync("bash", [script, tree, dest], { encoding: "utf8" });
    assert.match(first, /^[1-9]\d* file\(s\) changed\n$/, "a new copy counts every file");
    assert.equal(execFileSync("bash", [script, tree, dest], { encoding: "utf8" }), "0 file(s) changed\n", "an unchanged repair changes nothing");
    // One file changed, one removed: two changes. While rsync runs, the release in use still holds the
    // old content (the copy goes into a staging folder, not into it).
    writeFileSync(path.join(tree, "stream-api/index.js"), "// next\n");
    rmSync(path.join(tree, "migrations/baseline/seed.sql"));
    const fake = path.join(work, "fake"); mkdirSync(fake);
    writeFileSync(path.join(fake, "rsync"), `#!/bin/bash\nPATH=/usr/bin:/bin rsync "$@"; rc=$?\ncat ${JSON.stringify(path.join(dest, "stream-api/index.js"))} > ${JSON.stringify(path.join(work, "seen"))}\nexit $rc\n`, { mode: 0o755 });
    const r = spawnSync("bash", [script, tree, dest], { encoding: "utf8", env: { ...process.env, PATH: `${fake}:/usr/bin:/bin` } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "2 file(s) changed\n");
    assert.equal(readFileSync(path.join(work, "seen"), "utf8"), "// app\n", "after rsync has run, the release in use still holds the old content");
    assert.equal(readFileSync(path.join(dest, "stream-api/index.js"), "utf8"), "// next\n");
    assert.ok(!existsSync(path.join(dest, "migrations/baseline/seed.sql")));
    assert.deepEqual(readdirSync(path.join(work, "releases")), ["1.1.0"], "no staging folder left");
  } finally { rmSync(work, { recursive: true, force: true }); }
});

test("the beta one-line installer makes a box that follows the beta feed; a box's own channel choice is kept", async () => {
  const b = await box();
  const fresh = mkdtempSync(path.join(tmpdir(), "bb-fresh-"));
  try {
    const base = `http://127.0.0.1:${b.port}`;
    cut(miniTree(path.join(b.home, "tree-beta"), { stub: STUB("1.2.0-beta.1") }), b.feedDir, "1.2.0-beta.1", ["--channel", "beta", "--base-url", base]);
    assert.ok(existsSync(path.join(b.feedDir, "install-beta.sh")) && !existsSync(path.join(b.feedDir, "stable.json")));
    const beta = readFileSync(path.join(b.feedDir, "install-beta.sh"), "utf8");
    assert.match(beta, /^BOOTSTRAP_CHANNEL="beta"$/m, "the beta installer is stamped with its channel");
    const keyFile = path.join(b.home, "key.pub"); writeFileSync(keyFile, `${KEY.pub}\n`);
    // `chown root:` needs root; everything else runs as is. The hook stops after .env (section 4).
    mkdirSync(path.join(b.fake, "root-bin"), { recursive: true });
    writeFileSync(path.join(b.fake, "root-bin/chown"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const install = () => runInstaller(b, null, ["--domain", "example.test", "--mode", "tunnel", "--release-key", keyFile],
      { BB_HOME: fresh, BB_INSTALL_TEST_STOP: "env" }, beta);
    let r = await install();
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const envOf = () => readFileSync(path.join(fresh, ".env"), "utf8");
    assert.match(envOf(), /^BB_UPDATE_CHANNEL=beta$/m);
    assert.match(envOf(), new RegExp(`^BB_UPDATE_FEED=${base.replace(/[.:/]/g, "\\$&")}$`, "m"));
    // The box's first read of its feed is the beta one (there is no stable feed to read).
    mkdirSync(path.join(fresh, "results"));   // section 5's, which the hook stops before
    r = await b.run(["update", "--check"], { BB_HOME: fresh });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const feed = JSON.parse(readFileSync(path.join(fresh, "results/update-feed.json"), "utf8"));
    assert.equal(feed.ok, true); assert.equal(feed.channel, "beta"); assert.equal(feed.current, "1.2.0-beta.1");
    // The operator moves the box to stable; the beta installer run again (a repair) keeps that choice.
    writeFileSync(path.join(fresh, ".env"), envOf().replace(/^BB_UPDATE_CHANNEL=beta$/m, "BB_UPDATE_CHANNEL=stable"));
    r = await install();
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(envOf(), /^BB_UPDATE_CHANNEL=stable$/m, "the box's own choice is kept");
    assert.match(r.stdout, /this box follows the stable channel/);
  } finally { rmSync(fresh, { recursive: true, force: true }); b.close(); }
});

test("an update cut off without finishing says so, instead of 'running' for ever", async () => {
  const b = await box();
  try {
    writeFileSync(path.join(b.home, "results/update-state.json"), `${JSON.stringify({ v: 1, state: "running", from: "1.1.0", to: "1.2.0", step: 7, steps: 8, words: "switching", since: "2026-10-11T00:00:00Z", at: "2026-10-11T00:01:00Z" })}\n`);
    const r = await b.run(["status"]);
    assert.match(r.stdout, /\n {2}last update {2}\S+: the update to 1\.2\.0 STOPPED WITHOUT FINISHING — the update to 1\.2\.0 stopped at step 7 of 8 without finishing/);
    assert.doesNotMatch(r.stdout, /UPDATING/);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "interrupted"); assert.match(last.message, /stopped at step 7 of 8 without finishing/);
    assert.equal(b.json("results/update-state.json").state, "idle");
  } finally { b.close(); }
});

test("the replay floor is the channel's own: switching channel reads the other channel's feed, and each keeps its floor", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    let r = await b.run(["update", "--check"]);
    assert.equal(r.status, 0, r.stderr);
    const feed = JSON.parse(readFileSync(path.join(b.feedDir, "stable.json"), "utf8"));
    const m = JSON.parse(Buffer.from(feed.payload, "base64").toString("utf8"));
    // The beta channel last published before stable did: not a replay of anything this box read on beta.
    writeFileSync(path.join(b.feedDir, "beta.json"), JSON.stringify(signFeed({ ...m, channel: "beta", published: "2026-01-01T00:00:00Z" }, KEY.pem)));
    r = await b.run(["update", "--channel", "beta"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(b.json("results/update-feed.json").ok, true);
    assert.equal(b.json("results/update-feed.json").channel, "beta");
    // Back on stable, an older stable feed is still a replay: stable's floor was kept.
    writeFileSync(path.join(b.feedDir, "stable.json"), JSON.stringify(signFeed({ ...m, published: "2026-01-01T00:00:00Z" }, KEY.pem)));
    r = await b.run(["update", "--channel", "stable"]);
    assert.notEqual(r.status, 0);
    assert.match(b.json("results/update-feed.json").error, /a replayed feed/);
  } finally { b.close(); }
  // A box from before: its one floor is the channel it is on.
  const c = await box();
  try {
    c.publish("1.2.0");
    writeFileSync(path.join(c.home, "state/update-feed-published"), "2099-01-01T00:00:00Z\n");
    const r = await c.run(["update", "--check"]);
    assert.notEqual(r.status, 0);
    assert.match(c.json("results/update-feed.json").error, /before 2099-01-01T00:00:00Z\): a replayed feed/);
    assert.ok(existsSync(path.join(c.home, "state/update-feed-published.stable")));
  } finally { c.close(); }
  // A box from before whose first command switches channel: its one floor is the channel it WAS on,
  // never the one it switches to — beta's own (older) feed is not a replay of stable's.
  const d = await box();
  try {
    d.publish("1.2.0");
    const feed = JSON.parse(readFileSync(path.join(d.feedDir, "stable.json"), "utf8"));
    const m = JSON.parse(Buffer.from(feed.payload, "base64").toString("utf8"));
    writeFileSync(path.join(d.feedDir, "beta.json"), JSON.stringify(signFeed({ ...m, channel: "beta", published: "2026-01-01T00:00:00Z" }, KEY.pem)));
    writeFileSync(path.join(d.home, "state/update-feed-published"), "2026-06-01T00:00:00Z\n");
    const r = await d.run(["update", "--channel", "beta"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(d.json("results/update-feed.json").ok, true, "beta's feed is read, not refused as replayed");
    assert.equal(readFileSync(path.join(d.home, "state/update-feed-published.stable"), "utf8"), "2026-06-01T00:00:00Z\n", "stable keeps its floor");
    assert.equal(readFileSync(path.join(d.home, "state/update-feed-published.beta"), "utf8"), "2026-01-01T00:00:00Z\n", "beta's floor is beta's own");
    assert.ok(!existsSync(path.join(d.home, "state/update-feed-published")));
  } finally { d.close(); }
});

// The stand-in step is hanging: its pid is written. Wait for that, then stop the update as systemd would.
async function stopMidStep(b, run) {
  const pidFile = path.join(b.fake, "hang.pid");
  for (let i = 0; i < 600 && !existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(existsSync(pidFile), "the step never started");
  run.child.kill("SIGTERM");
  const r = await run.done;
  try { process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL"); } catch { /* already gone */ }
  return r;
}

// Alerts (round 11, ops item 3): an update that went back, could not go back cleanly, or stopped
// before it finished reaches the operator's channel (here an email command); one that passes does not.
async function alertBox() {
  const b = await box();
  const mail = path.join(b.home, "mail.txt");
  writeFileSync(path.join(b.home, ".env"), b.env().replace(/^BB_ALERT_EMAIL_COMMAND=.*$/m, `BB_ALERT_EMAIL_COMMAND='cat >> ${mail}'`), { mode: 0o600 });
  b.publish("1.2.0");
  return { ...b, mail: () => b.file("mail.txt") };
}
test("alerts: an update rolled back, one whose going back failed and one stopped before it finished each reach the channel; one that passes sends nothing", async () => {
  let b = await alertBox();
  try {
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    assert.equal(b.json("results/update-last.json").result, "rolled-back");
    assert.match(b.mail(), /^Subject: \[Black Branch\] example\.test: the update to 1\.2\.0 was rolled back\n/);
    assert.match(b.mail(), /The update to 1\.2\.0 failed its health check\. The server went back to 1\.1\.0, with its data from just before the update, and the site runs\./);
    assert.equal((b.mail().match(/^Subject:/gm) ?? []).length, 1, "sent once");
  } finally { b.close(); }
  b = await alertBox();
  try {
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1"); writeFileSync(path.join(b.fake, "restore-1.1.0"), "1");
    await b.run(["update", "--apply", "1.2.0"]);
    assert.equal(b.json("results/update-last.json").result, "rollback-failed");
    assert.match(b.mail(), /^Subject: \[Black Branch\] example\.test: the update to 1\.2\.0 failed and going back did not finish\n/);
    assert.match(b.mail(), /run: sudo blackbranch status, then sudo blackbranch update --reconcile/);
  } finally { b.close(); }
  b = await alertBox();
  try {
    writeFileSync(path.join(b.fake, "backup-hang"), "");
    await stopMidStep(b, b.spawnRun(["update", "--apply", "1.2.0"]));
    assert.equal(b.json("results/update-last.json").result, "interrupted");
    assert.match(b.mail(), /^Subject: \[Black Branch\] example\.test: the update to 1\.2\.0 stopped before it finished\n/);
  } finally { b.close(); }
  b = await alertBox();
  try {
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(b.json("results/update-last.json").result, "updated");
    assert.equal(b.mail(), "", "an update that passed sent an alert");
  } finally { b.close(); }
});

// fake/bin/df: a 40 GB disk with <gb> GB free, wherever it is asked.
const disk40 = (b, gb) => writeFileSync(path.join(b.fake, "bin/df"), `#!/usr/bin/env bash
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/fake 41943040 0 ${Math.round(gb * 1048576)} 0% /"
`, { mode: 0o755 });
const mails = (b) => (b.mail().match(/^Subject:/gm) ?? []).length;
test("alerts: a security release refused for lack of room reaches the channel with the room needed and found, once — again for another reason and for a newer release", async () => {
  const b = await alertBox();
  try {
    b.publish("1.2.0", { security: true });
    disk40(b, 6.5);
    const need7 = { BB_UPDATE_MIN_FREE_GB: "7" };
    let r = await b.run(["update", "--auto"], need7);
    assert.notEqual(r.status, 0);
    assert.equal(b.json("results/update-last.json").result, "not-applied");
    assert.match(b.mail(), /^Subject: \[Black Branch\] example\.test: the update to 1\.2\.0 was not installed\n/);
    assert.match(b.mail(), /\nThe update to 1\.2\.0 was not installed: there is not enough free disk space where Docker keeps its data \(it needs about 7 GB, and 6 GB is free\)\. The server stays on 1\.1\.0\.\nSee why on the server: sudo blackbranch status\n/);
    disk40(b, 5.5); // the next night, with less room still: the same reason
    r = await b.run(["update", "--auto"], need7);
    assert.notEqual(r.status, 0); assert.match(b.json("results/update-last.json").message, /^only 5 GB free/, "vacuity: it was refused again");
    assert.equal(mails(b), 1, "the same release and reason is told once");
    // Room now, but the backup before the update fails: another reason. The site comes back.
    disk40(b, 30); writeFileSync(path.join(b.fake, "backup-fails"), "");
    await b.run(["update", "--auto"], need7);
    assert.equal(mails(b), 2); assert.match(b.mail(), /was not installed: the backup before it did not succeed\. The server stays on 1\.1\.0\./);
    rmSync(path.join(b.fake, "backup-fails"));
    b.publish("1.3.0", { security: true }); disk40(b, 6.5);
    await b.run(["update", "--auto"], need7);
    assert.equal(mails(b), 3); assert.match(b.mail(), /the update to 1\.3\.0 was not installed\n/);
  } finally { b.close(); }
});

test("alerts: a refused update that could not be told is told the next night; a key's name in the reason never leaves the server", async () => {
  const b = await alertBox();
  try {
    b.publish("1.2.0", { security: true });
    const env = b.env();
    writeFileSync(path.join(b.home, ".env"), `${env.replace(/^BB_ALERT_EMAIL_COMMAND=.*$/m, "BB_ALERT_EMAIL_COMMAND=false")}MYSTERY_KEY=1\n`, { mode: 0o600 });
    await b.run(["update", "--auto"]);
    assert.match(b.json("results/update-last.json").message, /MYSTERY_KEY/); assert.equal(mails(b), 0);
    writeFileSync(path.join(b.home, ".env"), `${env}MYSTERY_KEY=1\n`, { mode: 0o600 });
    await b.run(["update", "--auto"]);
    assert.equal(mails(b), 1); assert.match(b.mail(), /was not installed: it cannot start with this server's \.env\./);
    assert.doesNotMatch(b.mail(), /MYSTERY/);
  } finally { b.close(); }
});

test("alerts: a security release this server cannot take as a normal update is told once by the timer; a feature release waiting is not", async () => {
  const b = await alertBox();
  try {
    await b.run(["update", "--auto"], { FAKE_PG: "170004" });
    assert.equal(mails(b), 0, "a feature release only waits");
    b.publish("1.3.0", { security: true });
    for (let i = 0; i < 2; i++) await b.run(["update", "--auto"], { FAKE_PG: "170004" });
    assert.equal(mails(b), 1);
    assert.match(b.mail(), /The update to 1\.3\.0 was not installed: this server cannot take this release as a normal update\. The server stays on 1\.1\.0\./);
  } finally { b.close(); }
});

test("the Doctor's disk row is red while a waiting update needs more room than is free, by the updater's own number", async () => {
  const b = await box();
  try {
    disk40(b, 6.5);
    const row = async () => (await b.run(["doctor"], { BB_DOCTOR_NODE: process.execPath })).stdout.split("\n").find((l) => l.includes("Disk: at least"));
    assert.match(await row(), /\[ok +\] .*16 % free/, "no update waits");
    b.publish("1.2.0");
    await b.run(["update", "--check"], { BB_UPDATE_MIN_FREE_GB: "7" });
    assert.equal(b.json("results/update-feed.json").available.needGb, 7);
    assert.match(await row(), /\[FAIL\] .*16 % free where the install lives; the update to 1\.2\.0 needs about 7 GB where Docker keeps its data, and 6 GB is free/);
    disk40(b, 7.2);
    assert.match(await row(), /\[ok +\] /, "room enough");
  } finally { b.close(); }
});

test("an update stopped while the site is down for its backup starts the site again, and says so", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "backup-hang"), "");
    const before = b.env();
    const r = await stopMidStep(b, b.spawnRun(["update", "--apply", "1.2.0"]));
    assert.notEqual(r.status, 0, r.stdout);
    const calls = b.calls();
    const stop = calls.search(/^compose stop web stream-ingest stream-api mas synapse$/m);
    const up = calls.search(/^compose up -d$/m);
    assert.ok(stop >= 0, "the update got as far as stopping the site");
    assert.ok(up > stop, `the site was started again after the stop:\n${calls}`);
    assert.equal(b.release(), "releases/1.1.0"); assert.equal(b.env(), before, "nothing switched");
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "interrupted"); assert.match(last.message, /stopped before it switched; 1\.1\.0 was started again/);
    assert.equal(b.json("results/update-state.json").state, "idle");
    assert.ok(!existsSync(path.join(b.home, "state/update/progress")), "nothing left for a reconcile to redo");
  } finally { b.close(); }
});

test("an update stopped after switching goes back to the previous release and its data, and says so", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "up-hang"), "");
    const before = b.env();
    const r = await stopMidStep(b, b.spawnRun(["update", "--apply", "1.2.0"]));
    assert.notEqual(r.status, 0, r.stdout);
    assert.equal(b.release(), "releases/1.1.0", "the previous release is back");
    assert.equal(b.env(), before, ".env is exactly as it was");
    assert.deepEqual(b.stub().trim().split("\n"), ["1.2.0 render --check", "1.2.0 up", "1.1.0 restore 5eed5eed5eed5eed --yes", "1.1.0 health"]);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "rolled-back"); assert.match(last.message, /was stopped before it finished/);
    assert.ok(!existsSync(path.join(b.home, "state/update/progress")));
  } finally { b.close(); }
});

test("an update that stops on an error while the site is down starts the site again, and says so (not 'running' until the next boot)", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "block-progress"), "");
    const before = b.env();
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0, r.stdout);
    const calls = b.calls();
    const stop = calls.search(/^compose stop web stream-ingest stream-api mas synapse$/m);
    const up = calls.search(/^compose up -d$/m);
    assert.ok(stop >= 0, "the update got as far as stopping the site");
    assert.ok(up > stop, `the site was started again after the stop:\n${calls}`);
    assert.equal(b.release(), "releases/1.1.0"); assert.equal(b.env(), before, "nothing switched");
    assert.doesNotMatch(b.stub(), /restore/, "nothing switched, so no data is restored");
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "interrupted"); assert.match(last.message, /stopped on an error \(exit \d+\) before it switched; 1\.1\.0 was started again/);
    assert.equal(b.json("results/update-state.json").state, "idle");
    assert.ok(!existsSync(path.join(b.home, "state/update/progress")), "nothing left for a reconcile to redo");
  } finally { b.close(); }
});

test("an update that stops on an error after switching goes back to the previous release and its data", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "lose-env-next"), "");
    const before = b.env();
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0, r.stdout);
    assert.equal(b.release(), "releases/1.1.0", "the previous release is back");
    assert.equal(b.env(), before, ".env is exactly as it was");
    assert.doesNotMatch(b.stub(), /^1\.2\.0 up$/m, "the next release never started on the old .env");
    assert.match(b.stub(), /^1\.1\.0 restore 5eed5eed5eed5eed --yes$/m);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "rolled-back"); assert.match(last.message, /could not put \.env in place/);
    assert.equal(b.json("results/update-state.json").state, "idle");
    assert.ok(!existsSync(path.join(b.home, "state/update/progress")));
  } finally { b.close(); }
});

test("an update cut off by a power loss: the next update command starts the stopped site again, or finishes going back", async () => {
  // At the stop step: the site is down (restart: unless-stopped keeps it down across a reboot).
  let b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.home, "results/update-state.json"), `${JSON.stringify({ v: 1, state: "running", from: "1.1.0", to: "1.2.0", step: 6, steps: 8, words: "stopping the site and backing up", since: "2026-10-11T00:00:00Z", at: "2026-10-11T00:01:00Z" })}\n`);
    mkdirSync(path.join(b.home, "state/update"), { recursive: true });
    writeFileSync(path.join(b.home, "state/update/progress"), "phase=stopped\nprev=\nsnap=\n");
    const r = await b.run(["update", "--reconcile"]); // --check only looks (task 107 item 3)
    assert.equal(r.status, 0, r.stderr);
    assert.match(b.calls(), /^compose up -d$/m, "the stopped site is started again");
    assert.equal(b.json("results/update-last.json").result, "interrupted");
    assert.match(b.json("results/update-last.json").message, /1\.1\.0 was started again/);
    assert.equal(b.json("results/update-state.json").state, "idle");
    assert.ok(!existsSync(path.join(b.home, "state/update/progress")));
  } finally { b.close(); }
  // After the switch: release/ already names the new version, so "up to date" would hide it — go back.
  b = await box();
  try {
    b.installRelease("1.2.0");
    rmSync(path.join(b.home, "release")); symlinkSync("releases/1.2.0", path.join(b.home, "release"));
    const before = b.env();
    writeFileSync(path.join(b.home, ".env"), before.replace(/^BB_RELEASE=.*$/m, "BB_RELEASE=1.2.0"), { mode: 0o600 });
    mkdirSync(path.join(b.home, "state/update"), { recursive: true });
    writeFileSync(path.join(b.home, "state/update/env.before"), before, { mode: 0o600 });
    writeFileSync(path.join(b.home, "state/update/progress"), "phase=switched\nprev=releases/1.1.0\nsnap=5eed5eed5eed5eed\n");
    writeFileSync(path.join(b.home, "results/update-state.json"), `${JSON.stringify({ v: 1, state: "running", from: "1.1.0", to: "1.2.0", step: 7, steps: 8, words: "switching", since: "2026-10-11T00:00:00Z", at: "2026-10-11T00:01:00Z" })}\n`);
    // `status` only reads: it says what a reconcile would do and changes nothing.
    const st = await b.run(["status"]);
    assert.match(st.stdout, /blackbranch update --reconcile/);
    assert.equal(b.release(), "releases/1.2.0");
    const r = await b.run(["update", "--reconcile"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(b.release(), "releases/1.1.0");
    assert.equal(b.env(), before);
    assert.match(b.stub(), /^1\.1\.0 restore 5eed5eed5eed5eed --yes$/m);
    assert.equal(b.json("results/update-last.json").result, "rolled-back");
    assert.equal(b.json("results/update-state.json").state, "idle");
  } finally { b.close(); }
  // The boot unit runs the reconcile; the update units give the cleanup time and the signal.
  const boot = read("systemd/blackbranch-reconcile.service");
  assert.match(boot, /\nExecStart=\/usr\/local\/bin\/blackbranch update --reconcile\n/); assert.match(boot, /\nWantedBy=multi-user\.target\n/);
  assert.match(boot, /\nAfter=docker\.service network-online\.target\n/);
  for (const u of ["blackbranch-update@.service", "blackbranch-update.service"]) {
    assert.match(read(`systemd/${u}`), /\nKillMode=mixed\n/, u); assert.match(read(`systemd/${u}`), /\nTimeoutStopSec=\d+min\n/, u);
  }
  assert.match(read("blackbranch"), /\nBUNDLE_UNITS=\([^)]*blackbranch-reconcile\.service/);
});

// ── when putting the box back itself fails ───────────────────────────────────────────────────
// The site stopped for the backup is only "started again" once compose started it AND every
// service is healthy. Until then the record says the site is DOWN, and the progress marker stays,
// so the boot unit (and the next update command) try again.
const FAILED_RESTART = /starting 1\.1\.0 again FAILED \([^)]+\): the site is down/;
const progress = (b) => b.file("state/update/progress");

test("an update stopped while the site is down, whose restart fails: the record says the site is down, and the marker stays for the reconcile", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "backup-hang"), "");
    writeFileSync(path.join(b.fake, "up-fails"), "");
    const r = await stopMidStep(b, b.spawnRun(["update", "--apply", "1.2.0"]));
    assert.notEqual(r.status, 0, r.stdout);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "interrupted"); assert.equal(last.ok, false);
    assert.match(last.message, FAILED_RESTART);
    assert.doesNotMatch(last.message, /was started again/, "never reported as started when it was not");
    assert.match(progress(b), /^phase=stopped$/m, "the marker stays for the boot's reconcile");
    assert.equal(b.json("results/update-state.json").state, "idle");
    assert.equal((b.calls().match(/^compose up -d$/gm) ?? []).length, 1, "put back once, not again by the exit trap");
    // The cause goes away; the boot unit's reconcile starts the site and only then clears the marker.
    rmSync(path.join(b.fake, "up-fails"));
    const rc = await b.run(["update", "--reconcile"]);
    assert.equal(rc.status, 0, `${rc.stdout}\n${rc.stderr}`);
    assert.match(b.json("results/update-last.json").message, /1\.1\.0 was started again/);
    assert.equal(progress(b), "", "cleared once the site is up and healthy");
  } finally { b.close(); }
});

test("an update that stops on an error while the site is down, whose services do not come back healthy: not reported as started", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "block-progress"), "");
    writeFileSync(path.join(b.fake, "unhealthy-after-backup"), "");
    const r = await b.run(["update", "--apply", "1.2.0"], { BB_HEALTH_WAIT: "1" });
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(b.calls(), /^compose up -d$/m, "it tried");
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "interrupted"); assert.match(last.message, FAILED_RESTART);
    // Named (install verification pass, item 9c): which services, in which state.
    assert.match(last.message, /not every service became healthy: postgres:unhealthy .*web:unhealthy/);
    assert.match(progress(b), /^phase=stopped$/m);
    assert.match(r.stderr, /the site is down/, "said on the terminal too");
  } finally { b.close(); }
});

test("a backup that fails and a site that will not start again: 'site down', never 'nothing was changed' alone", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "backup-fails"), "");
    writeFileSync(path.join(b.fake, "up-fails"), "");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0, r.stdout);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "interrupted"); assert.match(last.message, FAILED_RESTART);
    assert.match(last.message, /the backup before the update failed/);
    assert.match(progress(b), /^phase=stopped$/m);
    assert.equal(b.release(), "releases/1.1.0");
  } finally { b.close(); }
});

test("a reconcile whose restart fails keeps the marker, says so, and fails the boot unit; an update will not start on top of it", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.home, "results/update-state.json"), `${JSON.stringify({ v: 1, state: "running", from: "1.1.0", to: "1.2.0", step: 6, steps: 8, words: "stopping the site and backing up", since: "2026-10-11T00:00:00Z", at: "2026-10-11T00:01:00Z" })}\n`);
    mkdirSync(path.join(b.home, "state/update"), { recursive: true });
    writeFileSync(path.join(b.home, "state/update/progress"), "phase=stopped\nprev=\nsnap=\n");
    writeFileSync(path.join(b.fake, "up-fails"), "");
    let r = await b.run(["update", "--reconcile"]);
    assert.notEqual(r.status, 0, "the boot unit shows failed");
    assert.match(b.json("results/update-last.json").message, FAILED_RESTART);
    assert.match(progress(b), /^phase=stopped$/m);
    r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(b.calls(), /^compose stop /m, "no update starts while the last one's site is still down");
    assert.equal(b.release(), "releases/1.1.0");
    // `status` reads, retries the start, and still prints the rest.
    r = await b.run(["status"]);
    assert.match(r.stdout, /SERVICE/);
  } finally { b.close(); }
});

test("an update whose release is healthy but whose clean-up afterwards fails is recorded as updated, never as 'not applied'", async () => {
  const b = await box();
  const locked = () => path.join(b.home, "releases/1.0.0/locked");
  try {
    b.installRelease("1.0.0");
    mkdirSync(locked()); writeFileSync(path.join(locked(), "f"), "x"); execFileSync("chmod", ["555", locked()]);
    b.publish("1.2.0");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(b.release(), "releases/1.2.0");
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "updated"); assert.equal(last.ok, true);
    assert.match(last.message, /dropping older releases did not finish/);
    assert.equal(b.json("results/update-state.json").state, "idle");
    assert.ok(!existsSync(path.join(b.home, "state/update/env.before")), "no copy of .env is left behind");
  } finally { try { execFileSync("chmod", ["755", locked()]); } catch { /* gone */ } b.close(); }
});

test(".env migration 002: a box from before gets caddy's address beside cloudflared's, in its own subnet", () => {
  const home = mkdtempSync(path.join(tmpdir(), "bb-envm2-"));
  try {
    const f = path.join(home, ".env");
    const run = () => spawnSync("bash", [path.join(here, "migrations/002-caddy-address.sh")], { encoding: "utf8", env: { PATH: "/usr/bin:/bin", BB_ENV_FILE: f } });
    for (const [cf, want] of [["198.51.100.250", "198.51.100.249"], ["172.29.83.250", "172.29.83.249"], ["", "172.29.83.249"]]) {
      writeFileSync(f, `BB_SUBNET=x\n${cf ? `BB_CLOUDFLARED_IP=${cf}\n` : ""}`, { mode: 0o600 });
      const r = run(); assert.equal(r.status, 0, r.stderr);
      assert.match(readFileSync(f, "utf8"), new RegExp(`^BB_CADDY_IP=${want.replace(/\./g, "\\.")}$`, "m"), cf);
    }
    writeFileSync(f, "BB_CLOUDFLARED_IP=198.51.100.250\nBB_CADDY_IP=198.51.100.7\n", { mode: 0o600 });
    assert.equal(run().status, 0);
    assert.equal(readFileSync(f, "utf8"), "BB_CLOUDFLARED_IP=198.51.100.250\nBB_CADDY_IP=198.51.100.7\n", "a box's own choice is kept");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test(".env migrations: run in number order, each once; the dry run touches only its copy", () => {
  const home = mkdtempSync(path.join(tmpdir(), "bb-envm-"));
  try {
    const rel = path.join(home, "rel");
    mkdirSync(path.join(rel, "install/migrations"), { recursive: true });
    cpSync(path.join(here, "migrations/lib.sh"), path.join(rel, "install/migrations/lib.sh"));
    cpSync(path.join(here, "migrations/001-update-channel.sh"), path.join(rel, "install/migrations/001-update-channel.sh"));
    writeFileSync(path.join(rel, "install/migrations/002-r.sh"), '. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"\nenvm_rename OLD_NAME NEW_NAME\nenvm_drop GONE\n');
    writeFileSync(path.join(rel, "install/migrations/010-a.sh"), '. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"\nenvm_add ADDED "x y"\nenvm_add NEW_NAME ignored\n');
    writeFileSync(path.join(home, ".env"), 'BB_DOMAIN=example.test\nOLD_NAME="kept value"\nGONE=1\n', { mode: 0o600 });
    const bb = (...a) => spawnSync("bash", ["-c", `. <(sed -n '/^env_migrations() {/,/^}/p;/^env_get() {/,/^}/p;/^env_quote() {/p;/^replace_file() {/,/^}/p;/^env_set() {/,/^}/p;/^env_file_get() {/p;/^env_file_set() {/p' "$1") && env_migrations "$2" "$3"`, "_", path.join(here, "blackbranch"), ...a],
      { encoding: "utf8", env: { ...process.env, BB_HOME: home, ENV_FILE: path.join(home, ".env") } });
    let r = bb(rel, path.join(home, ".env"));
    assert.equal(r.status, 0, r.stderr); assert.equal(r.stdout.trim(), "3");
    const env = readFileSync(path.join(home, ".env"), "utf8");
    assert.match(env, /^NEW_NAME="kept value"$/m, "a rename keeps the value as written"); assert.doesNotMatch(env, /^OLD_NAME=|^GONE=/m);
    assert.match(env, /^ADDED=x y$/m); assert.match(env, /^BB_UPDATE_CHANNEL=stable$/m); assert.match(env, /^BB_ENV_VERSION="10"$/m);
    assert.equal(statSync(path.join(home, ".env")).mode & 0o777, 0o600);
    r = bb(rel, path.join(home, ".env"));
    assert.equal(r.stdout.trim(), "0", "each runs once");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

// A homeserver, an account server, a site and stream-api's socket in one small server: what the
// probes ask of each, answered the way the real ones answer (or not, per `mode`).
async function probeServer(mode = {}) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url.split("?")[0]}`);
    const send = (code, body, headers = {}) => { res.writeHead(code, { "Content-Type": "application/json", ...headers }); res.end(body ? JSON.stringify(body) : ""); };
    if (req.method === "POST" && req.url === "/api/auth/mas-initiate") return send(200, { authorizationUrl: `${base}/auth/authorize?client_id=c&redirect_uri=x` });
    if (req.url.startsWith("/auth/authorize")) return mode.authorize ? send(mode.authorize, { error: "invalid_redirect_uri" }) : send(303, null, { Location: "/auth/login" });
    if (req.url === "/_matrix/client/v3/account/whoami") return req.headers.authorization === "Bearer mct_good" && !mode.whoami ? send(200, { user_id: "@op:example.test" }) : send(401, { errcode: "M_UNKNOWN_TOKEN" });
    if (req.url === "/_matrix/client/v3/logout") return send(200, {});
    send(404, {});
  });
  server.on("upgrade", (req, socket) => {
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    if (mode.silentSocket) return;
    const payload = Buffer.from(JSON.stringify({ type: "timerState" }));
    socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
  });
  await new Promise((r) => standIn(server).listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const probe = (stdin) => new Promise((resolve) => {
    const c = execFile(process.execPath, [path.join(here, "update/probe.mjs")], {
      encoding: "utf8", timeout: 30_000,
      env: { ...process.env, BB_PROBE_WS: `${base.replace("http", "ws")}/`, BB_PROBE_SITE: base, MATRIX_OAUTH_ISSUER: `${base}/auth/`, MATRIX_HOMESERVER_URL: base, BB_PROBE_WAIT_MS: "1500" },
    }, (err, stdout) => resolve({ status: err ? err.code : 0, out: JSON.parse(stdout) }));
    c.stdin.end(stdin);
  });
  return { probe, seen, base, close: () => server.close() };
}

test("the probes: a WebSocket frame, the site's sign-in start accepted by the account server, a token it issued working — each failing on its own", async () => {
  let s = await probeServer();
  try {
    const r = await s.probe("mct_good @op:example.test\n");
    assert.equal(r.status, 0, JSON.stringify(r.out));
    assert.deepEqual(Object.fromEntries(Object.entries(r.out).map(([k, v]) => [k, v.ok])), { ws: true, signin: true, whoami: true });
    assert.equal(r.out.ws.detail, "a timerState frame on connect");
    assert.ok(s.seen.includes("POST /_matrix/client/v3/logout"), "the token is ended after use");
    const none = await s.probe("\n");
    assert.equal(none.status, 0); assert.equal(none.out.whoami.ok, null, "no account yet: not checked, not failed");
  } finally { s.close(); }
  for (const [mode, key, says] of [[{ silentSocket: true }, "ws", /no frame within 1\.5 s/], [{ authorize: 400 }, "signin", /answered the site's sign-in request with 400/], [{ whoami: true }, "whoami", /refused by the homeserver \(401\)/]]) {
    s = await probeServer(mode);
    try {
      const r = await s.probe("mct_good @op:example.test\n");
      assert.equal(r.status, 1, key); assert.equal(r.out[key].ok, false, key); assert.match(r.out[key].detail, says);
      for (const other of ["ws", "signin", "whoami"].filter((k) => k !== key)) assert.equal(r.out[other].ok, true, `${key}'s failure left ${other} alone`);
    } finally { s.close(); }
  }
});

test("blackbranch health: the release's own doctor verdict and probes, one BBHEALTH line; red when the router does not answer", async () => {
  const b = await box();
  const s = await probeServer();
  try {
    const site = path.join(b.fake, "site.json");
    writeFileSync(site, JSON.stringify({ v: 1, at: "2026-10-11T00:00:00Z", db: { reachable: true, version: 144, baseline: true, vector: "0.8.0" },
      matrix: { versions: 200, mas: 200, issuer: true, wellKnownClient: true, wellKnownServer: true, federation: { switch: false, reachable: false } },
      secrets: { missing: [], token: "none", stored: { total: 0, unreadable: 0 } }, modules: [], skipped: [], heldOn: [] }));
    const r = await b.run(["health"], { BB_DOCTOR_NODE: process.execPath, BB_DOCTOR_SITE_FACTS: site, BB_PROBE_NODE: process.execPath, BB_PROBE_WAIT_MS: "1000" });
    assert.notEqual(r.status, 0);
    const line = r.stdout.split("\n").find((l) => l.startsWith("BBHEALTH "));
    assert.ok(line, r.stdout);
    const h = JSON.parse(line.slice(9));
    assert.equal(h.ok, false); assert.ok(h.failed.includes("door.answers"), "this box's router does not answer here");
    assert.match(r.stdout, /\[FAIL\] The site, api\. and matrix\. answer by name/);
  } finally { s.close(); b.close(); }
});

// R1.1 — a direct-mode box behind a home router with no NAT hairpin: its public names do not reach
// it from inside. A stand-in curl answers 200 only when it is pointed at this box's own port 443
// (--resolve <name>:443:127.0.0.1) and verifies the real certificate (no -k, no lab CA); asked by
// the public name it gets nothing, as such a box does.
const NO_HAIRPIN_CURL = `#!/usr/bin/env bash
case "$*" in *example.test*) ;; *) exec /usr/bin/curl "$@" ;; esac   # the update feed: the real curl
echo "curl $*" >> "$FAKE/curl-calls"
box=0; for a in "$@"; do case "$a" in *:443:127.0.0.1) box=1 ;; -k|--insecure|--cacert) box=0; break ;; esac; done
if [ "$box" = 1 ]; then printf 200; exit 0; fi
printf 000; exit 7
`;
const healthySite = (b) => {
  const site = path.join(b.fake, "site.json");
  writeFileSync(site, JSON.stringify({ v: 1, at: "2026-10-11T00:00:00Z", db: { reachable: true, version: DOCTOR.SCHEMA_VERSION, baseline: true, vector: "0.8.0" },
    matrix: { versions: 200, mas: 200, issuer: true, wellKnownClient: true, wellKnownServer: true, federation: { switch: false, reachable: false } },
    secrets: { missing: [], token: "none", stored: { total: 0, unreadable: 0 } }, modules: [], skipped: [], heldOn: [] }));
  return site;
};
// A direct-mode box whose config renders (MAS's key is 32 bytes of hex), rendered once — so the
// doctor's "rendered files match" row is judged on real files, as on a box.
const renderedDirect = async (b) => {
  writeFileSync(path.join(b.home, ".env"), b.env().replace(/^MAS_ENCRYPTION_SECRET=.*$/m, `MAS_ENCRYPTION_SECRET=${"e".repeat(64)}`), { mode: 0o600 });
  writeFileSync(path.join(b.home, "matrix/mas-keys.yaml"), "  keys:\n  - key: |\n      -----BEGIN EC PRIVATE KEY-----\n      test-only\n      -----END EC PRIVATE KEY-----\n", { mode: 0o600 });
  const r = await b.run(["render"]);
  assert.equal(r.status, 0, r.stderr);
  // No certificate to read here (the certificates row is the doctor's, not the update's): say so at once.
  writeFileSync(path.join(b.fake, "bin/openssl"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  // The public names do not resolve here at all — the brief's case: they do not lead to this box.
  writeFileSync(path.join(b.fake, "bin/getent"), "#!/bin/sh\nexit 2\n", { mode: 0o755 });
};
const probeEnv = (s) => ({ BB_PROBE_NODE: process.execPath, BB_PROBE_WAIT_MS: "1500", BB_PROBE_WS: `${s.base.replace("http", "ws")}/`, BB_PROBE_SITE: s.base,
  MATRIX_OAUTH_ISSUER: `${s.base}/auth/`, MATRIX_HOMESERVER_URL: s.base });

test("direct mode without a NAT hairpin: blackbranch health asks caddy on this box by name and passes; the public names are not asked", async () => {
  const b = await box({ tls: "direct" });
  const s = await probeServer();
  try {
    writeFileSync(path.join(b.fake, "bin/curl"), NO_HAIRPIN_CURL, { mode: 0o755 });
    await renderedDirect(b);
    const r = await b.run(["health"], { BB_DOCTOR_NODE: process.execPath, BB_DOCTOR_SITE_FACTS: healthySite(b), ...probeEnv(s) });
    const line = r.stdout.split("\n").find((l) => l.startsWith("BBHEALTH "));
    assert.ok(line, r.stdout + r.stderr);
    const h = JSON.parse(line.slice(9));
    assert.deepEqual(h.failed, [], r.stdout);
    assert.equal(h.ok, true, r.stdout);
    assert.equal(r.status, 0);
    const curls = b.file("fake/curl-calls").trim().split("\n");
    assert.equal(curls.length, 3, "one request per name, all to the box itself");
    for (const c of curls) {
      assert.match(c, /--resolve (api\.|matrix\.)?example\.test:443:127\.0\.0\.1 /, c);
      assert.doesNotMatch(c, / -k | --cacert /, "the real certificate is verified");
    }
    // The doctor (not the update) also asks by the public names, and says so as a warning.
    const d = await b.run(["doctor"], { BB_DOCTOR_NODE: process.execPath, BB_DOCTOR_SITE_FACTS: healthySite(b) });
    assert.match(d.stdout, /\[ok {2}\] The site, api\. and matrix\. answer by name — all three answer \(asked at this box's own router\)/, d.stdout);
    assert.match(d.stdout, /\[warn\] Reachable from outside by the public names — the site, api\. and matrix\. did not answer this box by their public names/);
    assert.equal(b.file("fake/curl-calls").trim().split("\n").filter((c) => !c.includes(":443:127.0.0.1")).length, 3, "the doctor asked each public name once");
  } finally { s.close(); b.close(); }
});

test("an update on a direct-mode box whose public names do not reach it completes: the next release's real health check passes", async () => {
  const b = await box({ tls: "direct" });
  const s = await probeServer();
  try {
    writeFileSync(path.join(b.fake, "bin/curl"), NO_HAIRPIN_CURL, { mode: 0o755 });
    await renderedDirect(b);
    // The next release's command: the stub for everything but its health check, which is this repo's own.
    b.publish("1.2.0", { stub: STUB("1.2.0").replace('case "$1" in\n  health)', `case "$1" in\n  health) exec bash ${JSON.stringify(path.join(here, "blackbranch"))} health ;;\n  health-stub)`) });
    const r = await b.run(["update", "--apply", "1.2.0"], { BB_DOCTOR_NODE: process.execPath, BB_DOCTOR_SITE_FACTS: healthySite(b), ...probeEnv(s) });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(b.release(), "releases/1.2.0");
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "updated", JSON.stringify(last));
    assert.equal(last.health.ok, true);
    assert.deepEqual(last.health.failed, []);
    assert.ok(b.file("fake/curl-calls").trim().split("\n").every((c) => c.includes(":443:127.0.0.1")), "the update never asked by the public names");
  } finally { s.close(); b.close(); }
});

// The owner's security review: a chat reader that RAN before an update and has FAILED after it fails
// the update's health check (a browser missing from the new image, say), and the box goes back. A
// reader already failed before never blocks; one still starting is waited for; no answer before the
// update means nothing to compare.
const readers = (r) => JSON.stringify({ answered: true, ok: Object.values(r).every((x) => x.state === "running"),
  readers: Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { state: v.state, since: null, error: v.error ?? "" }])) });
const updateWithReaders = async (lines, extra = {}) => {
  const b = await box();
  b.publish("1.2.0");
  if (lines) writeFileSync(path.join(b.fake, "readers"), `${lines.join("\n")}\n`);
  const r = await b.run(["update", "--apply", "1.2.0"], { BB_READERS_POLL: "0", BB_READERS_WAIT: "30", ...extra });
  return { b, r, last: b.json("results/update-last.json"), asked: b.file("fake/readers-asked").split("\n").filter(Boolean).length };
};

test("chat readers: a reader running before the update and failed after it rolls the update back, and the reason names the reader", async () => {
  const { b, r, last } = await updateWithReaders([
    readers({ twitch: { state: "running" }, youtube: { state: "running" } }),
    readers({ twitch: { state: "running" }, youtube: { state: "failed", error: "browserType.launch: Executable doesn't exist" } }),
  ]);
  try {
    assert.notEqual(r.status, 0, r.stdout);
    assert.equal(last.result, "rolled-back", JSON.stringify(last));
    assert.match(last.message, /failed its health check: a chat reader that ran before the update failed after it — YouTube: browserType\.launch: Executable doesn't exist/);
    assert.doesNotMatch(last.message, /Twitch/, "the reader that still runs is not blamed");
    assert.equal(last.health.ok, false); assert.match(last.health.failed[0], /YouTube: browserType\.launch/);
    assert.equal(b.release(), "releases/1.1.0", "back on the release before");
  } finally { b.close(); }
});

test("chat readers: a reader failed before the update and after it does not block — the update completes", async () => {
  const { b, r, last } = await updateWithReaders([
    readers({ twitch: { state: "running" }, kick: { state: "failed", error: "Forbidden" } }),
    readers({ twitch: { state: "running" }, kick: { state: "failed", error: "Forbidden" } }),
  ]);
  try {
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(last.result, "updated"); assert.equal(b.release(), "releases/1.2.0");
    assert.match(r.stderr, /chat readers: every one that ran before the update runs \(twitch\)/);
  } finally { b.close(); }
  // Nor does one the settings no longer switch on (off after the update).
  const off = await updateWithReaders([readers({ youtube: { state: "running" } }), readers({ youtube: { state: "off" } })]);
  try { assert.equal(off.last.result, "updated", JSON.stringify(off.last)); } finally { off.b.close(); }
});

test("chat readers: a reader still starting after the update is waited for within its start period, then judged", async () => {
  // Starting twice, then running: waited for, and the update completes.
  const ok = await updateWithReaders([
    readers({ youtube: { state: "running" } }),
    readers({ youtube: { state: "starting" } }), readers({ youtube: { state: "starting" } }), readers({ youtube: { state: "running" } }),
  ]);
  try {
    assert.equal(ok.last.result, "updated", JSON.stringify(ok.last));
    assert.equal(ok.asked, 4, "asked before, then until the reader left `starting`");
  } finally { ok.b.close(); }
  // Starting, then failed: the wait ends on the verdict, which rolls back.
  const bad = await updateWithReaders([
    readers({ youtube: { state: "running" } }), readers({ youtube: { state: "starting" } }), readers({ youtube: { state: "failed", error: "the chat page did not load" } }),
  ]);
  try {
    assert.equal(bad.last.result, "rolled-back");
    assert.match(bad.last.message, /YouTube: the chat page did not load/);
  } finally { bad.b.close(); }
});

test("chat readers: stream-ingest not answering before the update skips the comparison, says so, and the update completes", async () => {
  const { b, r, last } = await updateWithReaders(null);
  try {
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(last.result, "updated");
    assert.match(r.stderr, /chat readers: stream-ingest did not answer before the update — nothing to compare, not checked/);
  } finally { b.close(); }
  // `blackbranch health` alone has no before: it never compares readers (its host facts do not ask them).
  assert.match(read("blackbranch"), /\n {2}if \[ "\$\{1:-\}" = health \]; then printf '"ingest":null,"tts":null,"setup":null,'\n/);
  assert.doesNotMatch(read("blackbranch").slice(read("blackbranch").indexOf("cmd_health() {"), read("blackbranch").indexOf("cmd=\"${1:-}\"")), /readers_check/);
});

// The owner's reviewer: a reader regression is judged once, and the nightly timer never retried a
// rolled-back version — so one platform blip during the nightly update skipped that release for
// good. Now the reason is recorded, and a release whose ONLY failure was a reader is tried again,
// three nights in all; a real health failure keeps the old rule.
const RUNNING = readers({ youtube: { state: "running" } });
const FAILED = readers({ youtube: { state: "failed", error: "the chat page did not load" } });
const night = (b, lines) => {
  if (lines) writeFileSync(path.join(b.fake, "readers"), `${lines.join("\n")}\n`);
  return b.run(["update", "--auto"], { BB_READERS_POLL: "0", BB_READERS_WAIT: "5" });
};

test("reader retry: a reader blip during the nightly update rolls back as reader-regression; the next night's --auto retries it and succeeds", async () => {
  const b = await box();
  try {
    b.publish("1.2.0", { security: true });
    let r = await night(b, [RUNNING, FAILED]);
    let last = b.json("results/update-last.json");
    assert.equal(last.result, "rolled-back", `${r.stdout}\n${r.stderr}`);
    assert.equal(last.reason, "reader-regression"); assert.equal(last.attempts, 1);
    assert.match(last.message, /YouTube: the chat page did not load/, "the reader is named");
    assert.equal(b.release(), "releases/1.1.0");
    // The platform is back the next night.
    r = await night(b, [RUNNING, RUNNING]);
    assert.match(r.stdout, /1\.2\.0 went back last time only because a chat reader failed: trying it again \(attempt 2 of 3\)/);
    last = b.json("results/update-last.json");
    assert.equal(last.result, "updated", `${r.stdout}\n${r.stderr}`); assert.equal(b.release(), "releases/1.2.0");
  } finally { b.close(); }
});

test("reader retry: a reader that fails every night is rolled back each night, then parked after 3 attempts with the reason in blackbranch status", async () => {
  const b = await box();
  try {
    b.publish("1.2.0", { security: true });
    for (const n of [1, 2, 3]) {
      await night(b, [RUNNING, FAILED]);
      const last = b.json("results/update-last.json");
      assert.equal(last.result, "rolled-back"); assert.equal(last.reason, "reader-regression"); assert.equal(last.attempts, n, `night ${n}`);
    }
    const stops = (b.calls().match(/^compose stop web stream-ingest stream-api mas synapse$/gm) ?? []).length;
    const r = await night(b, [RUNNING, FAILED]);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /1\.2\.0 is parked: 3 nights in a row a chat reader that ran before it failed after it — the timer does not try it again/);
    assert.equal((b.calls().match(/^compose stop web stream-ingest stream-api mas synapse$/gm) ?? []).length, stops, "the fourth night changes nothing");
    assert.equal(b.json("results/update-last.json").attempts, 3);
    const st = await b.run(["status"]);
    assert.match(st.stdout, /1\.2\.0 FAILED .*YouTube: the chat page did not load.* — PARKED after 3 attempts, each failed only by a chat reader: the timer does not try it again/);
  } finally { b.close(); }
});

test("reader retry: a health failure that is not a reader is not retried by the timer, as before", async () => {
  const b = await box();
  try {
    b.publish("1.2.0", { security: true });
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1");
    await night(b, [RUNNING, RUNNING]);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "rolled-back"); assert.equal(last.reason, "health"); assert.equal(last.attempts, 1);
    const stops = (b.calls().match(/^compose stop web stream-ingest stream-api mas synapse$/gm) ?? []).length;
    rmSync(path.join(b.fake, "health-1.2.0"));
    const r = await night(b, [RUNNING, RUNNING]);
    assert.match(r.stdout, /1\.2\.0 failed its health check here before: the timer does not try it again/);
    assert.equal((b.calls().match(/^compose stop web stream-ingest stream-api mas synapse$/gm) ?? []).length, stops, "not tried again");
  } finally { b.close(); }
});

test("reader retry: the attempt count survives a host restart — it lives in results/update-last.json", async () => {
  const b = await box();
  try {
    b.publish("1.2.0", { security: true });
    await night(b, [RUNNING, FAILED]);
    await night(b, [RUNNING, FAILED]);
    assert.equal(b.json("results/update-last.json").attempts, 2);
    // A reboot: the boot unit's reconcile runs, and nothing of the update's own working state is left.
    const rc = await b.run(["update", "--reconcile"]);
    assert.equal(rc.status, 0, rc.stderr);
    rmSync(path.join(b.home, "state/update"), { recursive: true, force: true });
    assert.equal(b.json("results/update-last.json").attempts, 2, "the reconcile kept the count");
    await night(b, [RUNNING, FAILED]);
    assert.equal(b.json("results/update-last.json").attempts, 3, "counted on from the results file");
    const r = await night(b, [RUNNING, FAILED]);
    assert.match(r.stdout, /is parked: 3 nights in a row/);
  } finally { b.close(); }
});

// ── the front door (task 72) ─────────────────────────────────────────────────────────────────
// While an update runs, the router answers "Updating" (503) to everyone: what a visitor or a webhook
// wrote then was erased by a rollback (proved on a real install: Ko-fi notices answered 200, chat
// lines and a sign-up made after the switch were gone after going back). The stand-ins record the
// door as each call found it (fake/door-seen: "<open|closed> <who> <call>").
const doorSeen = (b) => b.file("fake/door-seen").trim().split("\n").filter(Boolean);
const doorAt = (b, re) => {
  const lines = doorSeen(b); const i = lines.findIndex((l) => re.test(l.replace(/^(open|closed) /, "")));
  assert.ok(i >= 0, `no call ${re}:\n${lines.join("\n")}`);
  return { state: lines[i].split(" ")[0], i, lines };
};
const doorClosed = (b) => existsSync(path.join(b.home, "door/closed"));

test("the front door: closed before the site stops for its backup, open only after the last check has passed", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "readers"), '{"answered":true,"ok":true,"readers":{"twitch":{"state":"running","since":null,"error":""}}}\n');
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    // Open while nothing live changed (the release fetched, built, its site tried beside the running one).
    assert.equal(doorAt(b, /^docker compose --project-directory .* run -d --no-deps --name bb-web-candidate web$/).state, "open");
    // Closed from the stop on: the stop, the backup, the new release's start and both health checks, both restarts.
    const stop = doorAt(b, /^docker compose stop web stream-ingest stream-api mas synapse$/);
    assert.equal(stop.state, "closed", "the door is closed BEFORE the site stops (and before the backup is taken)");
    assert.equal(doorAt(b, /^docker compose run --rm --no-deps -T -e BK_TARGET/).state, "closed");
    // Everything from the stop to the last check: the chat readers, compared after the second health check.
    const last = stop.lines.findLastIndex((l) => / docker compose exec -T stream-ingest node /.test(l));
    assert.ok(last > stop.lines.findLastIndex((l) => / 1\.2\.0 health$/.test(l)), "vacuity: the readers were asked after the last health check");
    for (const l of stop.lines.slice(stop.i, last + 1)) assert.match(l, /^closed /, `a call after the stop ran with the door open: ${l}`);
    assert.equal(stop.lines.filter((l) => /^closed 1\.2\.0 health$/.test(l)).length, 2, "both health checks ran behind the closed door");
    assert.equal(stop.lines.filter((l) => /^closed docker compose restart stream-api stream-ingest web$/.test(l)).length, 2, "both restarts too");
    assert.ok(!doorClosed(b), "the door is open after a good update");
    assert.ok(!existsSync(path.join(b.home, "door/key")), "and that update's key is gone with it");
    // A key of its own for each update: both health checks of this one had the same; the next update another.
    const keys = () => b.file("fake/door-keys").trim().split("\n");
    assert.equal(keys().length, 2); assert.match(keys()[0], /^[0-9a-f]{64}$/); assert.equal(keys()[1], keys()[0]);
    b.publish("1.3.0");
    assert.equal((await b.run(["update", "--apply", "1.3.0"])).status, 0);
    assert.equal(keys().length, 4); assert.match(keys()[2], /^[0-9a-f]{64}$/); assert.notEqual(keys()[2], keys()[0], "a new key for the next update");
    assert.ok(!existsSync(path.join(b.home, "door/key")));
    assert.match(r.stdout, /the front door is closed: visitors and webhooks get "Updating — back in a moment" \(503\)/);
    assert.match(r.stdout, /Updated: 1\.1\.0 → 1\.2\.0 \(backup 5eed5eed made before it\); the site is open again/);
    assert.match((await b.run(["status"])).stdout, /\n {2}front door {3}open\n/);
  } finally { b.close(); }
});

// ── the money journal (task 79) ──────────────────────────────────────────────────────────────
// While the door is closed, stream-api and the site keep every verified money event in
// money-journal/<service>/ (outside the snapshot) and apply it once the door opens — when the marker
// door/journal says this updater's release reads their lines. The router lets the four signed money
// webhooks through only while door/money-pass is there: written once the services run and keep,
// removed before anything stops them.
const moneySeen = (b) => b.file("fake/money-seen").trim().split("\n").filter(Boolean);
const moneyAt = (b, re, from = 0) => {
  const lines = moneySeen(b); const i = lines.findIndex((l, k) => k >= from && re.test(l.replace(/^(no)?pass \[[^\]]*\] /, "")));
  assert.ok(i >= 0, `no call ${re}:\n${lines.join("\n")}`);
  return { line: lines[i], i, lines };
};
// ── the services' own account (task 97) ────────────────────────────────────────────────────────
test("the services' own account: the new release's up is told the way back gives the folders back; nothing else is", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.deepEqual(b.file("fake/owner-env").trim().split("\n"), ["1.2.0 render returns=", "1.2.0 up returns=1", "1.2.0 health returns=", "1.2.0 health returns="]);
    assert.doesNotMatch(b.calls(), /--user 0:0 --entrypoint sh/, "a good update gives nothing back");
  } finally { b.close(); }
});

test("🔴 the services' own account on a rollback: the folders go back to the account the release before runs them as, BEFORE its restore starts anything — 1000 for a box from before", async () => {
  for (const before of [true, false]) {
    const b = await box();
    try {
      // The box from before: no stamp, its .env 1000 — or a release older still (0.1.0-preview.5): no key
      // at all, and the next release's .env migration 008 gives the copy 1000.
      writeFileSync(path.join(b.home, ".env"), before ? b.env().replace(/^BB_APP_UID=60790$/m, "BB_APP_UID=1000")
        : b.env().replace(/^BB_APP_UID=60790\n/m, "").replace(/^BB_BRIDGE_UID=60793\n/m, "").replace(/^BB_ENV_VERSION=\d+$/m, "BB_ENV_VERSION=7"), { mode: 0o600 });
      assert.equal(/^BB_APP_UID=60790$/m.test(b.env()), false, "vacuity: the box is one from before");
      for (const d of ["money-journal/stream-api", "money-journal/web", "money-status/stream-api", "money-status/web", "requests"]) mkdirSync(path.join(b.home, d), { recursive: true });
      b.publish("1.2.0");
      writeFileSync(path.join(b.fake, "move-on-up-1.2.0"), "");
      writeFileSync(path.join(b.fake, "health-1.2.0"), "1");
      const r = await b.run(["update", "--apply", "1.2.0"]);
      assert.notEqual(r.status, 0);
      assert.match(r.stdout, /ROLLED BACK/);
      const seen = b.file("fake/door-seen").split("\n");
      const give = seen.findIndex((l) => / docker compose run --rm --no-deps -T --user 0:0 --entrypoint sh .* stream-api -c .* sh 1000 1 \/data /.test(l));
      const giveWeb = seen.findIndex((l) => / docker compose run --rm --no-deps -T --user 0:0 --entrypoint sh .*web -c .* sh 1000 1 \/app\/\.next\/cache$/.test(l));
      const restore = seen.findIndex((l) => / 1\.1\.0 restore 5eed5eed5eed5eed --yes$/.test(l));
      assert.ok(give >= 0 && giveWeb >= 0, `the folders given back whole:\n${seen.join("\n")}`);
      assert.ok(give < restore && giveWeb < restore, "before the release gone back to starts anything");
      for (const d of ["money-journal/stream-api", "money-journal/web", "money-status/stream-api", "money-status/web", "requests"]) assert.ok(seen[give].includes(`/bb-own/${d}`), d);
      assert.equal(b.file("state/app-owner").trim(), "1000");
      assert.equal(/^BB_APP_UID=/m.test(b.env()), before, ".env exactly as before");
    } finally { b.close(); }
  }
});

test("the services' own account on a rollback: an owner one-shot the stopped forward move left running is removed BEFORE the give-back starts", async () => {
  const b = await box();
  try {
    writeFileSync(path.join(b.home, ".env"), b.env().replace(/^BB_APP_UID=60790$/m, "BB_APP_UID=1000"), { mode: 0o600 });
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "move-on-up-1.2.0"), "");
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1");
    writeFileSync(path.join(b.fake, "bin/docker"), FAKE_DOCKER.replace('case "$*" in\n', 'case "$*" in\n  "ps -aq --filter label=com.docker.compose.project="*"com.docker.compose.service=stream-api --filter label=com.blackbranch.owner-move=1") echo left-api ;;\n'), { mode: 0o755 });
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    const c = b.calls();
    const rm = c.search(/^rm -fv left-api$/m), give = c.search(/^compose run --rm --no-deps -T --user 0:0 --entrypoint sh --label com\.blackbranch\.owner-move=1 .* sh 1000 1 /m);
    assert.ok(rm >= 0 && give > rm, `the leftover removed before the give-back:\n${c}`);
  } finally { b.close(); }
});

test("the services' own account on a rollback whose folders cannot be given back: nothing of the release before starts on them; ROLLBACK FAILED, and the one command does it all again", async () => {
  const b = await box({ envExtra: "" });
  try {
    writeFileSync(path.join(b.home, ".env"), b.env().replace(/^BB_APP_UID=60790$/m, "BB_APP_UID=1000"), { mode: 0o600 });
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "move-on-up-1.2.0"), "");
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1");
    // The one-shot fails (the stand-in Docker answers it with an error).
    writeFileSync(path.join(b.fake, "bin/docker"), FAKE_DOCKER.replace('case "$*" in\n', 'case "$*" in\n  "compose run --rm --no-deps -T --user 0:0 --entrypoint sh"*) echo "chown: Read-only file system" >&2; exit 1 ;;\n'), { mode: 0o755 });
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /ROLLBACK FAILED: 1\.2\.0 failed its health check, and restoring snapshot 5eed5eed could not start: the services' folders could not be given back to the account 1\.1\.0 runs them as/);
    assert.doesNotMatch(b.stub(), /1\.1\.0 restore/, "the release before never started on folders it cannot write");
    assert.equal(b.json("results/update-last.json").result, "rollback-failed");
    assert.match(b.file("state/app-owner"), /^moving 1000$/m, "unknown: the next way back gives them whole");
    assert.match(b.file("state/update/progress"), /^phase=switched$/m, "the one command goes back from the start");
  } finally { b.close(); }
});

test("the money journal: the marker from the door's closing to its opening, the folders made; the webhooks' pass only while the new release runs, off around each restart", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "readers"), '{"answered":true,"ok":true,"readers":{"twitch":{"state":"running","since":null,"error":""}}}\n');
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    // Before the door: no marker. From the stop on: the marker says this release reads format 1.
    assert.match(moneyAt(b, /run -d --no-deps --name bb-web-candidate web$/).line, /^nopass \[\] /);
    const stop = moneyAt(b, /^docker compose stop web stream-ingest stream-api mas synapse$/);
    assert.match(stop.line, /^nopass \[reads=1,\] /, "the marker is there before the site stops; the pass is not (the services are stopping)");
    assert.match(moneyAt(b, /^docker compose run --rm --no-deps -T -e BK_TARGET/).line, /^nopass \[reads=1,\] /, "no pass during the backup: its apps are stopped");
    assert.match(moneyAt(b, /^1\.2\.0 up$/).line, /^nopass \[reads=1,\] /, "no pass while the new release starts");
    const h1 = moneyAt(b, /^1\.2\.0 health$/);
    assert.match(h1.line, /^pass \[reads=1,\] /, "the new release runs: its money webhooks pass the door and are kept");
    for (const l of h1.lines.filter((x) => / compose restart stream-api stream-ingest web$/.test(x))) assert.match(l, /^nopass \[reads=1,\] /, `a restart with the pass on: ${l}`);
    assert.equal(h1.lines.filter((x) => / compose restart stream-api stream-ingest web$/.test(x)).length, 2, "vacuity: both restarts were seen");
    assert.match(moneyAt(b, /^1\.2\.0 health$/, h1.i + 1).line, /^pass \[reads=1,\] /, "the pass is back on after the restarts");
    // The door open: neither file is left.
    assert.ok(!existsSync(path.join(b.home, "door/journal")) && !existsSync(path.join(b.home, "door/money-pass")));
    // The journal keys (should-fix 2): made once, a 64-hex key per service, the file 440, its folder 750.
    const keys = {};
    for (const svc of ["stream-api", "web"]) {
      const f = path.join(b.home, "money-key", svc, "key");
      assert.match(readFileSync(f, "utf8"), /^[0-9a-f]{64}$/, `money-key/${svc}/key`);
      assert.equal(statSync(f).mode & 0o777, 0o440);
      assert.equal(statSync(path.dirname(f)).mode & 0o777, 0o750);
      keys[svc] = readFileSync(f, "utf8");
    }
    assert.notEqual(keys["stream-api"], keys.web, "each service its own key");
    writeFileSync(path.join(b.fake, "keys-before"), JSON.stringify(keys));
    for (const top of ["money-journal", "money-status"]) {
      for (const svc of ["stream-api", "web"]) {
        const st = statSync(path.join(b.home, top, svc));
        assert.ok(st.isDirectory() && (st.mode & 0o777) === 0o700, `${top}/${svc} is a folder, mode 700`);
      }
    }
    assert.match((await b.run(["status"])).stdout, /\n {2}money kept {3}none kept\n/);
  } finally { b.close(); }
});

test("the money journal in `blackbranch status`: none kept; all applied, each once; some still waiting, with what to run; kept while the door is closed", async () => {
  const b = await box();
  const put = (svc, o, journal = false) => {
    mkdirSync(path.join(b.home, "money-journal", svc), { recursive: true });
    mkdirSync(path.join(b.home, "money-status", svc), { recursive: true });
    writeFileSync(path.join(b.home, "money-status", svc, "status.json"), JSON.stringify(o) + "\n");
    const j = path.join(b.home, "money-journal", svc, "journal.jsonl");
    if (journal) writeFileSync(j, '\n{"v":1,"id":"a","ingress":"kofi","key":"kofi:1","at":"x","fields":{}}\n'); else rmSync(j, { force: true });
  };
  const line = async () => ((await b.run(["status"])).stdout.match(/\n {2}money kept {3}([^\n]*)\n/) ?? [])[1];
  try {
    assert.equal(await line(), "none kept");
    put("stream-api", { v: 1, writer: "stream-api", kept: 3, applied: 3, waiting: 0, torn: 0, firstAt: "2026-11-19T01:00:00.000Z", lastAt: "2026-11-19T01:01:30.000Z", reasons: [], doneAt: "2026-11-19T01:02:00.000Z" });
    put("web", { v: 1, writer: "web", kept: 2, applied: 2, waiting: 0, torn: 0, firstAt: "2026-11-19T01:00:10.000Z", lastAt: "2026-11-19T01:01:00.000Z", reasons: [], doneAt: "2026-11-19T01:02:00.000Z" });
    assert.match(await line(), /^5 payment event\(s\) arrived during the last update \(until 2026-11-19T01:01:00\.000Z\): all 5 applied, each once$/);
    put("web", { v: 1, writer: "web", kept: 2, applied: 1, waiting: 1, torn: 0, firstAt: "x", lastAt: "2026-11-19T01:01:00.000Z", reasons: ["1 not applied yet: ECONNREFUSED"], doneAt: null }, true);
    assert.match(await line(), /^1 payment event\(s\) kept during the last update are WAITING to be applied \(the site tries again every few seconds; 4 of 5 applied\)\. If this stays: sudo blackbranch logs stream-api, sudo blackbranch logs web$/);
    mkdirSync(path.join(b.home, "door"), { recursive: true });
    writeFileSync(path.join(b.home, "door/closed"), "since=2026-11-19T01:00:00Z\n");
    assert.match(await line(), /^1 kept so far while the front door is closed — applied once it opens$/);
  } finally { b.close(); }
});

test("`blackbranch status` (second review): lines needing a person only while their journal is there; marks resolved in a finished update said once as history; an unusable key said with what to run", async () => {
  const b = await box();
  const put = (svc, o, journal = false) => {
    mkdirSync(path.join(b.home, "money-journal", svc), { recursive: true });
    mkdirSync(path.join(b.home, "money-status", svc), { recursive: true });
    writeFileSync(path.join(b.home, "money-status", svc, "status.json"), JSON.stringify(o) + "\n");
    const j = path.join(b.home, "money-journal", svc, "journal.jsonl");
    if (journal) writeFileSync(j, "\n{}\n"); else rmSync(j, { force: true });
  };
  const out = async () => (await b.run(["status"])).stdout;
  const line = (o, name) => (o.match(new RegExp(`\\n {2}${name} +([^\\n]*)\\n`)) ?? [])[1];
  try {
    assert.equal(line(await out(), "money key"), "usable");
    // Resolved: the journal finished, two marks were not believed — history, no file to look at.
    put("stream-api", { v: 1, kept: 3, applied: 3, waiting: 0, notOurs: 0, forgedMarks: 0, forgedMarksResolved: 2, markHeld: 0, lastAt: "2026-11-19T01:00:00.000Z", doneAt: "2026-11-19T01:05:00.000Z" });
    const done = line(await out(), "money kept");
    assert.equal(done, '3 payment event(s) arrived during the last update (until 2026-11-19T01:00:00.000Z): all 3 applied, each once (2 "applied" mark(s) were not believed during the last update; every payment was still applied once)');
    assert.doesNotMatch(done, /remove|look at|never applied/);
    // Actionable: a held line still on disk.
    put("stream-api", { v: 1, kept: 3, applied: 2, waiting: 1, notOurs: 0, forgedMarks: 1, markHeld: 1, lastAt: "2026-11-19T01:00:00.000Z", doneAt: null }, true);
    assert.match(line(await out(), "money kept"), /^1 line\(s\) in the money journal need a person: .*\(look at .*\/<service>\/journal\.jsonl\)$/);
    // An unusable key.
    put("stream-api", { v: 1, kept: 0, applied: 0, waiting: 0, doneAt: "x" });
    mkdirSync(path.join(b.home, "money-status", "web"), { recursive: true });
    writeFileSync(path.join(b.home, "money-status", "web", "key.json"), JSON.stringify({ v: 1, writer: "web", ok: false, problem: "missing" }) + "\n");
    assert.equal(line(await out(), "money key"), "NOT usable for web (missing): payments that arrive during the next update will be REFUSED (their senders send them again) until it is. Run: sudo blackbranch render, then sudo blackbranch restart stream-api and sudo blackbranch restart web");
  } finally { b.close(); }
});

test("the money journal on a rollback: the pass is off before the way back stops anything, and the marker stays until the door opens", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1");
    assert.notEqual((await b.run(["update", "--apply", "1.2.0"])).status, 0);
    assert.match(moneyAt(b, /^1\.2\.0 health$/).line, /^pass \[reads=1,\] /);
    const back = moneyAt(b, /^1\.1\.0 restore 5eed5eed5eed5eed --yes$/);
    assert.match(back.line, /^nopass \[reads=1,\] /, "the restore runs with the marker (the old release replays) and no pass (its apps are stopped)");
    const stops = back.lines.slice(0, back.i).filter((l) => /compose stop web stream-ingest stream-api mas synapse$/.test(l));
    assert.equal(stops.length, 2, "vacuity: the update's stop and the way back's");
    assert.match(stops[1], /^nopass /, "the way back's stop runs with the pass off");
    assert.ok(!existsSync(path.join(b.home, "door/journal")) && !existsSync(path.join(b.home, "door/money-pass")), "gone once the door opened onto the old release");
    // The release the update went back to checks the lines with the SAME key: the keys are not in the
    // snapshot and the way back never touches them (a newer release's lines stay provable).
    const before = readFileSync(path.join(b.home, "money-key", "stream-api", "key"), "utf8");
    assert.match(before, /^[0-9a-f]{64}$/);
    b.publish("1.3.0");
    writeFileSync(path.join(b.fake, "health-1.3.0"), "1");
    await b.run(["update", "--apply", "1.3.0"]);
    assert.equal(readFileSync(path.join(b.home, "money-key", "stream-api", "key"), "utf8"), before, "a second update and its way back left the key as it was");
  } finally { b.close(); }
});

test("the money journal: when its folders cannot be made there is no marker (nothing is held; the webhooks get the door's 503), and the update still runs", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "readers"), '{"answered":true,"ok":true,"readers":{"twitch":{"state":"running","since":null,"error":""}}}\n');
    rmSync(path.join(b.home, "money-journal"), { recursive: true, force: true });
    writeFileSync(path.join(b.home, "money-journal"), "a file where the folder should be\n");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    // The new release's own `up` renders (and would make the folders); the stub does not, so the
    // update itself never had them.
    assert.match(moneyAt(b, /^docker compose stop web stream-ingest stream-api mas synapse$/).line, /^nopass \[\] /);
    assert.match(moneyAt(b, /^1\.2\.0 health$/).line, /^nopass \[\] /, "no marker: no pass either");
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  } finally { b.close(); }
});

test("the front door on a rollback: closed through the restore and the old release's health check, open once it passed", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    assert.equal(doorAt(b, /^1\.2\.0 health$/).state, "closed");
    assert.equal(doorAt(b, /^1\.1\.0 restore 5eed5eed5eed5eed --yes$/).state, "closed", "the snapshot is restored behind the closed door");
    assert.equal(doorAt(b, /^1\.1\.0 health$/).state, "closed", "and the old release checked before anyone comes back in");
    assert.ok(!doorClosed(b), "back on the old release, healthy: the door is open");
    assert.match(r.stdout, /ROLLED BACK: 1\.2\.0 failed its health check; back on 1\.1\.0 with its data from just before the update — its health check passed, and the site is open again/);
    assert.equal(b.json("results/update-last.json").result, "rolled-back");
  } finally { b.close(); }
});

test("retry: a rollback whose old release is not healthy keeps the door closed and says the one command; it opens once every service runs", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1"); writeFileSync(path.join(b.fake, "health-1.1.0"), "1");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    assert.ok(doorClosed(b), "never opened onto a release that failed its own check");
    assert.match(r.stdout, /ROLLED BACK, BUT NOT HEALTHY: back on 1\.1\.0, and the site stays closed \("Updating"\); blackbranch doctor says what is wrong, then: sudo blackbranch update --reconcile/);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "rollback-failed"); assert.match(last.message, /visitors see the Updating page until it is fixed/);
    let st = await b.run(["status"]);
    assert.match(st.stdout, /front door {3}CLOSED since \S+, and no update is running — visitors see "Updating"\. Run: sudo blackbranch update --reconcile/);
    assert.ok(doorClosed(b), "`status` only reads: the door stays as it is");
    // Not every service is healthy yet: the command says so and the door stays closed.
    writeFileSync(path.join(b.fake, "unhealthy"), "");
    let rc = await b.run(["update", "--reconcile"], { BB_HEALTH_WAIT: "1" });
    assert.notEqual(rc.status, 0);
    assert.match(rc.stderr, /the front door is closed and no update is running, but not every service is healthy .*: it stays closed/);
    assert.ok(doorClosed(b));
    // Fixed: the same command opens it.
    rmSync(path.join(b.fake, "unhealthy"));
    rc = await b.run(["update", "--reconcile"]);
    assert.equal(rc.status, 0, rc.stderr);
    assert.match(rc.stdout, /the front door was closed with no update running: every service is healthy, so it is open again/);
    assert.ok(!doorClosed(b));
    st = await b.run(["status"]);
    assert.match(st.stdout, /\n {2}front door {3}open\n/);
  } finally { b.close(); }
});

test("retry: a restore that fails keeps the switch's record and the door closed; the one command restores again and opens the site", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1"); writeFileSync(path.join(b.fake, "restore-1.1.0"), "1");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /ROLLBACK FAILED: 1\.2\.0 failed its health check, and restoring snapshot 5eed5eed did not finish \(blackbranch restore said why, above\) — run: sudo blackbranch update --reconcile \(it restores the snapshot again\)/);
    assert.ok(doorClosed(b), "data half put back: the door stays closed");
    assert.match(b.file("state/update/progress"), /^phase=switched$/m, "the way back is kept for the one command");
    assert.ok(existsSync(path.join(b.home, "state/update/env.before")));
    rmSync(path.join(b.fake, "restore-1.1.0")); rmSync(path.join(b.fake, "stub-calls"));
    const rc = await b.run(["update", "--reconcile"]);
    assert.equal(rc.status, 0, `${rc.stdout}\n${rc.stderr}`);
    assert.deepEqual(b.stub().trim().split("\n"), ["1.1.0 restore 5eed5eed5eed5eed --yes", "1.1.0 health"]);
    assert.ok(!doorClosed(b));
    assert.equal(b.json("results/update-last.json").result, "rolled-back");
    assert.ok(!existsSync(path.join(b.home, "state/update/progress")));
  } finally { b.close(); }
});

// kill -9 of the update (a power loss looks the same to the box): no trap runs. The door must be left
// CLOSED — never open onto a half-updated site — and the one command must finish the way back and open it.
async function killMidStep(b, run) {
  const pidFile = path.join(b.fake, "hang.pid");
  for (let i = 0; i < 600 && !existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(existsSync(pidFile), "the step never started");
  run.child.kill("SIGKILL");
  // The hung step goes too (a power loss takes everything), so the dead update's pipes close.
  await new Promise((r) => setTimeout(r, 200));
  try { process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL"); } catch { /* already gone */ }
  const r = await run.done;
  rmSync(pidFile, { force: true });
  return r;
}

test("restart: an update killed (kill -9) during its backup leaves the door closed; the one command starts the site again and opens it — and a second run changes nothing", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "backup-hang"), "");
    const r = await killMidStep(b, b.spawnRun(["update", "--apply", "1.2.0"]));
    assert.equal(r.signal, "SIGKILL");
    assert.ok(doorClosed(b), "killed with the site stopped: the door stays closed");
    rmSync(path.join(b.fake, "backup-hang"));
    const st = await b.run(["status"]);
    assert.match(st.stdout, /front door {3}open\n/, "status's own reconcile (record) starts the stopped site and opens it, as it always started it");
    // From a fresh kill, the documented command does the same.
    writeFileSync(path.join(b.fake, "backup-hang"), "");
    await killMidStep(b, b.spawnRun(["update", "--apply", "1.2.0"]));
    rmSync(path.join(b.fake, "backup-hang"));
    assert.ok(doorClosed(b));
    const rc = await b.run(["update", "--reconcile"]);
    assert.equal(rc.status, 0, rc.stderr);
    assert.ok(!doorClosed(b));
    assert.equal(b.json("results/update-last.json").result, "interrupted");
    assert.equal(b.release(), "releases/1.1.0");
    // The restart of the restart: the same command again finds nothing to do and leaves the door open.
    const calls = b.calls();
    const again = await b.run(["update", "--reconcile"]);
    assert.equal(again.status, 0, again.stderr);
    assert.equal(b.calls(), calls, "a second reconcile runs no docker command");
    assert.ok(!doorClosed(b));
  } finally { b.close(); }
});

test("restart: an update killed (kill -9) after switching leaves the door closed; the one command goes back to the old release and its data, then opens it", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "up-hang"), "");
    const before = b.env();
    await killMidStep(b, b.spawnRun(["update", "--apply", "1.2.0"]));
    rmSync(path.join(b.fake, "up-hang"));
    assert.ok(doorClosed(b), "the new release half started: the door stays closed");
    assert.equal(b.release(), "releases/1.2.0", "cut off after the switch");
    const rc = await b.run(["update", "--reconcile"]);
    assert.equal(rc.status, 0, `${rc.stdout}\n${rc.stderr}`);
    assert.equal(b.release(), "releases/1.1.0"); assert.equal(b.env(), before);
    assert.equal(doorAt(b, /^1\.1\.0 restore 5eed5eed5eed5eed --yes$/).state, "closed");
    assert.ok(!doorClosed(b), "open once the old release is back and healthy");
    assert.equal(b.json("results/update-last.json").result, "rolled-back");
  } finally { b.close(); }
});

// Found on a real kill -9 of the command alone (task 72's rig): the step it had started (the new
// release's `up`) ran on and held the update's lock for ~30 s; the command said nothing and exited 0.
test("restart: the one command, run while an update still holds its lock, says so and touches nothing; once it is free, it finishes the job", async () => {
  const b = await box();
  try {
    mkdirSync(path.join(b.home, "state/update"), { recursive: true });
    mkdirSync(path.join(b.home, "door"), { recursive: true }); writeFileSync(path.join(b.home, "door/closed"), "since=x\n");
    writeFileSync(path.join(b.home, "state/update/progress"), "phase=stopped\nprev=\nsnap=\n");
    writeFileSync(path.join(b.home, "results/update-state.json"), `${JSON.stringify({ v: 1, state: "running", from: "1.1.0", to: "1.2.0", step: 7, steps: 8, words: "x", since: "2026-11-11T00:00:00Z", at: "2026-11-11T00:00:00Z" })}\n`);
    const holder = spawn("flock", [path.join(b.home, "state/update.lock"), "sleep", "30"], { stdio: "ignore", detached: true });
    for (let i = 0; i < 100 && !existsSync(path.join(b.home, "state/update.lock")); i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 200));
    try {
      const r = await b.run(["update", "--reconcile"]);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /an update is still running \(blackbranch status shows its step\): there is nothing to finish yet — run sudo blackbranch update --reconcile again once it has stopped/);
      assert.doesNotMatch(b.calls(), /^compose up -d$/m, "nothing was started under a running update");
      assert.ok(doorClosed(b));
    } finally { const gone = new Promise((r) => holder.on("close", r)); process.kill(-holder.pid, "SIGKILL"); await gone; }
    const r = await b.run(["update", "--reconcile"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(b.calls(), /^compose up -d$/m); assert.ok(!doorClosed(b), "lock free: the site started again and the door open");
  } finally { b.close(); }
});

// The way back's restore IS the recovery (the reviewer, on 8a885afa): a clock on it stopped a big
// restore half-way, and every retry met the same clock. It has none now; a long one is said, a stuck one
// is stopped only by a person, and the one command restores again from the start.
test("the way back's restore has no deadline: slower than every limit, it still finishes and opens the door — and the owner is told it is long", async () => {
  const b = await alertBox();
  try {
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1");
    writeFileSync(path.join(b.fake, "restore-takes"), "4");
    const lim = { BB_UPDATE_DEADLINE_BACKUP: "1", BB_UPDATE_DEADLINE_START: "1", BB_UPDATE_DEADLINE_CHECK: "1", BB_UPDATE_DEADLINE_RESTART: "1", BB_UPDATE_DEADLINE_RESTORE: "1", BB_UPDATE_RESTORE_NOTICE: "2" };
    const r = await b.run(["update", "--apply", "1.2.0"], lim);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /ROLLED BACK: 1\.2\.0 failed its health check; back on 1\.1\.0 .* and the site is open again/);
    assert.match(b.stub(), /^1\.1\.0 restore 5eed5eed5eed5eed --yes$/m); assert.match(b.stub(), /^1\.1\.0 health$/m);
    assert.ok(!doorClosed(b)); assert.equal(b.json("results/update-last.json").result, "rolled-back");
    assert.match(b.mail(), /going back after the update to 1\.2\.0 is taking long/);
    assert.match(b.mail(), /restoring snapshot 5eed5eed has run for 0 min \(2 s\); it is NOT stopped .* stop it \(Ctrl-C where it runs, or: sudo systemctl stop 'blackbranch-update\*' blackbranch-reconcile\), then sudo blackbranch update --reconcile restores it again from the start/);
    assert.equal((b.mail().match(/^Subject: .*taking long/gm) ?? []).length, 1, "told once, not every notice");
  } finally { b.close(); }
});

test("retry: a stuck restore on the way back, stopped by a person, ends with the switch kept and the one command named; that command restores again and opens the site", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1"); writeFileSync(path.join(b.fake, "restore-hang"), "");
    const r = await stopMidStep(b, b.spawnRun(["update", "--apply", "1.2.0"]));
    assert.equal(r.status, 143);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "rollback-failed");
    assert.match(last.message, /going back to 1\.1\.0 was stopped before its data was restored: visitors see the Updating page — run sudo blackbranch update --reconcile, which restores snapshot 5eed5eed again/);
    assert.match(r.stderr, /run: sudo blackbranch update --reconcile/);
    assert.match(b.file("state/update/progress"), /^phase=switched$/m, "the switch's record stays");
    assert.ok(existsSync(path.join(b.home, "state/update/env.before")));
    assert.ok(doorClosed(b));
    assert.equal((b.stub().match(/ restore /g) ?? []).length, 1, "a stop asked for is a stop: the restore is not started again from inside the update");
    rmSync(path.join(b.fake, "restore-hang"));
    const rc = await b.run(["update", "--reconcile"]);
    assert.equal(rc.status, 0, `${rc.stdout}\n${rc.stderr}`);
    assert.equal(b.release(), "releases/1.1.0"); assert.ok(!doorClosed(b));
    assert.equal(b.json("results/update-last.json").result, "rolled-back");
  } finally { b.close(); }
});

// A way back ENTERED by a stop (the reviewer, on 7a6d09b5): the stop handler ignores TERM/INT/HUP, and
// an ignore is inherited by every child — so the restore and the health check it started could be
// neither stopped again nor cut by their deadline. The way back re-arms the handler before them.
const waitFor = async (cond, what, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (cond()) return; await new Promise((r) => setTimeout(r, 50)); }
  assert.fail(`timed out waiting for ${what}`);
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("restart: stopped during the switch, the update goes back; a SECOND stop during that way back's stuck restore ends it, with the switch kept and the one command named", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "up-hang"), ""); writeFileSync(path.join(b.fake, "restore-hang"), "");
    const run = b.spawnRun(["update", "--apply", "1.2.0"]);
    const pidf = path.join(b.fake, "hang.pid");
    await waitFor(() => existsSync(pidf), "the new release's start to hang");
    const upPid = Number(readFileSync(pidf, "utf8")); rmSync(pidf);
    run.child.kill("SIGTERM");                                   // the first stop: the update goes back
    await waitFor(() => existsSync(pidf) && / restore /.test(b.stub()), "the way back's restore to start");
    const restorePid = Number(readFileSync(pidf, "utf8"));
    run.child.kill("SIGTERM");                                   // the second stop, during that restore
    const t0 = Date.now(); const r = await run.done;
    assert.ok(Date.now() - t0 < 20_000, "the second stop ended it (it did not wait out the stuck restore)");
    assert.equal(r.status, 143);
    assert.equal(alive(restorePid), false, "the stuck restore was stopped, not left running");
    try { process.kill(upPid, "SIGKILL"); } catch { /* gone */ }
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "rollback-failed");
    assert.match(last.message, /was stopped before its data was restored: visitors see the Updating page — run sudo blackbranch update --reconcile, which restores snapshot 5eed5eed again/);
    assert.match(b.file("state/update/progress"), /^phase=switched$/m); assert.ok(doorClosed(b));
    rmSync(path.join(b.fake, "restore-hang")); rmSync(path.join(b.fake, "up-hang"));
    const rc = await b.run(["update", "--reconcile"]);
    assert.equal(rc.status, 0, `${rc.stdout}\n${rc.stderr}`); assert.ok(!doorClosed(b)); assert.equal(b.release(), "releases/1.1.0");
  } finally { b.close(); }
});

test("restart: in a way back entered by a stop, the health check's deadline still fires — the hung check is killed and the update ends", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "up-hang"), ""); writeFileSync(path.join(b.fake, "health-hang-1.1.0"), "");
    const run = b.spawnRun(["update", "--apply", "1.2.0"], { BB_UPDATE_DEADLINE_CHECK: "2" });
    const pidf = path.join(b.fake, "hang.pid");
    await waitFor(() => existsSync(pidf), "the new release's start to hang");
    const upPid = Number(readFileSync(pidf, "utf8")); rmSync(pidf);
    run.child.kill("SIGTERM");
    await waitFor(() => existsSync(pidf) && /^1\.1\.0 health$/m.test(b.stub()), "the way back's health check to hang");
    const checkPid = Number(readFileSync(pidf, "utf8"));
    const r = await run.done;                                     // no second stop: only the deadline can end it
    try { process.kill(upPid, "SIGKILL"); } catch { /* gone */ }
    assert.equal(alive(checkPid), false, "the deadline killed the hung health check");
    assert.equal(r.status, 143, r.stderr);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "rollback-failed"); assert.match(last.message, /its health check failed too/);
    assert.ok(doorClosed(b), "not healthy: the door stays closed for the one command");
  } finally { b.close(); }
});

test("an update started with its stop signals ignored (nohup, a parent that ignores them) starts itself again with them reset, so a stop still reaches it", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "up-hang"), "");
    const child = spawn("bash", ["-c", `trap '' TERM INT HUP; exec bash ${JSON.stringify(path.join(here, "blackbranch"))} update --apply 1.2.0`], {
      env: { ...process.env, BB_HOME: b.home, FAKE: b.fake, PATH: `${path.join(b.fake, "bin")}:/usr/bin:/bin`, BB_UPDATE_NODE: process.execPath,
        BB_BIN_DIR: path.join(b.home, "bin"), BB_SYSTEMD_DIR: path.join(b.home, "systemd"), BB_BACKUP_TARGET_FILE: path.join(b.fake, "target.env"), BB_UPDATE_MIN_FREE_GB: "0" },
    });
    let out = ""; child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; });
    const done = ended(child, "the update under a stop signal", 300_000);
    const pidf = path.join(b.fake, "hang.pid");
    await waitFor(() => existsSync(pidf), "the new release's start to hang");
    const sigIgn = BigInt(`0x${readFileSync(`/proc/${child.pid}/status`, "utf8").match(/^SigIgn:\s*([0-9a-f]+)$/m)[1]}`);
    assert.equal(sigIgn & (1n << 14n), 0n, "the running update does not ignore TERM any more");
    child.kill("SIGTERM");
    const code = await done;
    try { process.kill(Number(readFileSync(pidf, "utf8")), "SIGKILL"); } catch { /* gone */ }
    assert.notEqual(code, 0, out);
    assert.equal(b.json("results/update-last.json").result, "rolled-back", out);
    assert.equal(b.release(), "releases/1.1.0"); assert.ok(!doorClosed(b));
  } finally { b.close(); }
});

// The record must be true at every instant a stop can land (the reviewer, on 793f6e8d). Each window is
// held open by the script's own test hook (BB_TEST_PAUSE_AT) and the update is stopped inside it.
async function stopInWindow(b, point, extra = {}) {
  const pause = path.join(b.fake, `pause-${point}`);
  const run = b.spawnRun(["update", "--apply", "1.2.0"], { BB_TEST_PAUSE_AT: point, BB_TEST_PAUSE_FILE: pause, ...extra });
  await waitFor(() => existsSync(pause), `the update to reach ${point}`, 30_000);
  run.child.kill("SIGTERM");
  return run.done;
}
test("a stop while the record says the site is down keeps the door closed and the record true — never an open door onto a down site, never 'not applied'", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "backup-fails"), ""); writeFileSync(path.join(b.fake, "up-fails"), "");
    const r = await stopInWindow(b, "site-down");
    assert.equal(r.status, 143);
    assert.ok(doorClosed(b), "the site is down: visitors see Updating, not the router's 502");
    assert.match(b.file("state/update/progress"), /^phase=stopped$/m, "the marker stays for the one command");
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "interrupted"); assert.match(last.message, /while the site was down, and starting 1\.1\.0 again FAILED \(docker compose up failed\): the site is down/);
    rmSync(path.join(b.fake, "up-fails"));
    const rc = await b.run(["update", "--reconcile"]);
    assert.equal(rc.status, 0, rc.stderr); assert.ok(!doorClosed(b), `${rc.stdout}\n${rc.stderr}`);
  } finally { b.close(); }
});

test("a stop just after the way back SUCCEEDED leaves it recorded as rolled back, and opens the door", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1");
    const r = await stopInWindow(b, "rollback-done");
    assert.equal(r.status, 143);
    assert.equal(b.json("results/update-last.json").result, "rolled-back", "not rollback-failed, not 'not applied'");
    assert.ok(!doorClosed(b), "healthy on the release from before: the door opens");
    assert.ok(!existsSync(path.join(b.home, "state/update/progress")));
  } finally { b.close(); }
});

test("a stop just after the last check passed leaves the update recorded as updated (never 'not applied'), and opens the door", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    const r = await stopInWindow(b, "apply-done");
    assert.equal(r.status, 143);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "updated"); assert.match(last.message, /1\.1\.0 → 1\.2\.0; the health check passed/);
    assert.equal(b.release(), "releases/1.2.0"); assert.ok(!doorClosed(b));
  } finally { b.close(); }
});

test("an update under nohup survives a hangup (a lost session), and a TERM still stops it", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "up-hang"), "");
    const child = spawn("bash", ["-c", `trap '' HUP; exec bash ${JSON.stringify(path.join(here, "blackbranch"))} update --apply 1.2.0`], {
      env: { ...process.env, BB_HOME: b.home, FAKE: b.fake, PATH: `${path.join(b.fake, "bin")}:/usr/bin:/bin`, BB_UPDATE_NODE: process.execPath,
        BB_BIN_DIR: path.join(b.home, "bin"), BB_SYSTEMD_DIR: path.join(b.home, "systemd"), BB_BACKUP_TARGET_FILE: path.join(b.fake, "target.env"), BB_UPDATE_MIN_FREE_GB: "0" },
    });
    let out = ""; child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; });
    const done = ended(child, "the update under a stop signal", 300_000);
    const pidf = path.join(b.fake, "hang.pid");
    await waitFor(() => existsSync(pidf), "the new release's start to hang");
    const ign = BigInt(`0x${readFileSync(`/proc/${child.pid}/status`, "utf8").match(/^SigIgn:\s*([0-9a-f]+)$/m)[1]}`);
    assert.notEqual(ign & 1n, 0n, "HUP stays ignored, as nohup asked"); assert.equal(ign & (1n << 14n), 0n, "TERM is not ignored");
    child.kill("SIGHUP");
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(alive(child.pid), true, `a hangup did not stop it:\n${out}`);
    assert.equal(b.json("results/update-state.json").state, "running");
    child.kill("SIGTERM");
    const code = await done;
    try { process.kill(Number(readFileSync(pidf, "utf8")), "SIGKILL"); } catch { /* gone */ }
    assert.notEqual(code, 0); assert.equal(b.json("results/update-last.json").result, "rolled-back", out);
  } finally { b.close(); }
});

test("retry: a restore container a stopped way back left running is removed before the one command restores again", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1"); writeFileSync(path.join(b.fake, "restore-hang"), "");
    await stopMidStep(b, b.spawnRun(["update", "--apply", "1.2.0"]));
    rmSync(path.join(b.fake, "restore-hang")); writeFileSync(path.join(b.fake, "leftover-restore"), "");
    const before = doorSeen(b).length;
    const rc = await b.run(["update", "--reconcile"]);
    assert.equal(rc.status, 0, rc.stderr);
    const lines = doorSeen(b).slice(before);
    const rm = lines.findIndex((l) => / docker rm -fv cafe0001$/.test(l)), restore = lines.findIndex((l) => / 1\.1\.0 restore 5eed5eed5eed5eed --yes$/.test(l));
    assert.ok(rm >= 0 && restore > rm, `the leftover is removed BEFORE the new restore starts:\n${lines.join("\n")}`);
    assert.match(rc.stdout, /a restore left running by the stopped way back was removed before restoring again/);
    assert.ok(!doorClosed(b));
  } finally { b.close(); }
});

// Every unit that can run a way back (any `blackbranch update`: --apply, --auto and --reconcile all
// finish or take one first) runs it without a clock — a restore of a large media store must never be
// stopped part-way by systemd (the reviewer, on 793f6e8d: the boot unit had TimeoutStartSec=30min).
test("no unit that can run the way back puts a clock on it: no start timeout, no runtime limit", () => {
  const dir = path.join(here, "systemd");
  const units = readdirSync(dir).filter((f) => f.endsWith(".service")).map((f) => ({ f, t: readFileSync(path.join(dir, f), "utf8") }))
    .filter(({ t }) => /^ExecStart=\S*blackbranch update\b/m.test(t));
  assert.ok(units.some(({ f }) => f === "blackbranch-reconcile.service"), `vacuity: the derived list holds the boot unit (${units.map((u) => u.f)})`);
  assert.ok(units.length >= 3, `vacuity: ${units.map((u) => u.f)}`);
  for (const { f, t } of units) {
    assert.match(t, /^Type=oneshot$/m, `${f}: a oneshot has no start timeout unless one is set`);
    const start = t.match(/^TimeoutStartSec=(.*)$/m)?.[1];
    assert.ok(start === undefined || start === "infinity", `${f}: TimeoutStartSec=${start} would stop the way back's restore`);
    assert.doesNotMatch(t, /^TimeoutSec=/m, `${f}: TimeoutSec= sets the start timeout too`);
    assert.doesNotMatch(t, /^RuntimeMaxSec=/m, `${f}: a runtime limit would stop the way back`);
  }
  // The script's own entry to the way back is only through `blackbranch update` (the units above).
  const bb = read("blackbranch");
  assert.match(bb, /\n {2}update\) {11}cmd_update "\$@" ;;\n/);
});

test("a stop during the way back's health check (after the restore) says so — not 'not applied' — and keeps the door closed until the one command finds every service running", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1"); writeFileSync(path.join(b.fake, "health-hang-1.1.0"), "");
    const r = await stopMidStep(b, b.spawnRun(["update", "--apply", "1.2.0"]));
    assert.equal(r.status, 143);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "rollback-failed", "not 'not-applied': the release and the data had been switched and put back");
    assert.match(last.message, /going back was stopped during the health check that follows the restore: the box is back on 1\.1\.0 with its data/);
    assert.ok(doorClosed(b)); assert.equal(b.release(), "releases/1.1.0");
    assert.ok(!existsSync(path.join(b.home, "state/update/progress")), "restored: nothing to go back to again");
    rmSync(path.join(b.fake, "health-hang-1.1.0"));
    const rc = await b.run(["update", "--reconcile"]);
    assert.equal(rc.status, 0, rc.stderr); assert.ok(!doorClosed(b));
  } finally { b.close(); }
});

test("every wait has a deadline: a backup that never ends is stopped and the site comes back; a start that never ends goes back — the door never stays closed", async () => {
  let b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "backup-hang"), "");
    const t0 = Date.now();
    const r = await b.run(["update", "--apply", "1.2.0"], { BB_UPDATE_DEADLINE_BACKUP: "2" });
    assert.notEqual(r.status, 0);
    assert.ok(Date.now() - t0 < 30_000, "stopped at its deadline, not the hang's minute");
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "not-applied"); assert.match(last.message, /the backup before the update did not finish within 2 s, so it was stopped and nothing was changed/);
    assert.match(b.calls(), /^compose up -d$/m, "the stopped site was started again");
    assert.ok(!doorClosed(b)); assert.equal(b.release(), "releases/1.1.0");
    const pid = Number(b.file("fake/hang.pid"));
    let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
    assert.equal(alive, false, "the hung backup's process is gone");
  } finally { b.close(); }
  b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "up-hang"), "");
    const r = await b.run(["update", "--apply", "1.2.0"], { BB_UPDATE_DEADLINE_START: "2" });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /ROLLED BACK: 1\.2\.0 did not start within 2 s; back on 1\.1\.0/);
    assert.equal(b.release(), "releases/1.1.0"); assert.ok(!doorClosed(b));
  } finally { b.close(); }
});

test("a door left closed with no update running is named by status and by the daily check, with the one command", async () => {
  const b = await box();
  try {
    mkdirSync(path.join(b.home, "door"), { recursive: true });
    writeFileSync(path.join(b.home, "door/closed"), "since=2026-11-11T01:02:03Z\nto=1.2.0\n");
    const st = await b.run(["status"]);
    assert.match(st.stdout, /front door {3}CLOSED since 2026-11-11T01:02:03Z, and no update is running — visitors see "Updating"\. Run: sudo blackbranch update --reconcile/);
    const al = await b.run(["alerts", "check"]);
    assert.match(`${al.stdout}\n${al.stderr}`, /The site has shown "Updating — back in a moment" since 2026-11-11T01:02:03Z, and no update is running: visitors cannot get in\. On the server, run: sudo blackbranch update --reconcile/);
  } finally { b.close(); }
});

test("the update's own checks pass the closed door: the probes get its key on stdin, the site's doctor facts too", () => {
  const bb = read("blackbranch");
  assert.match(bb, /probe=\$\(printf '%s %s %s\\n' "\$\{token:--\}" "\$\{owner:--\}" "\$\(door_key \| grep \. \|\| echo -\)" \| health_probe\)/);
  assert.match(bb, /compose exec -T web node -e "\$DOCTOR_FETCH_JS" <<< "\$\(door_key\)"/);
  assert.match(bb, /dh=\$\(door_header\); \[ -z "\$dh" \] \|\| hdr=\(-H @-\)/);
  const probe = read("update/probe.mjs");
  assert.match(probe, /if \(\/\^\[0-9a-f\]\{64\}\$\/\.test\(key\)\) door = \{ "X-Blackbranch-Door": key \};/);
  assert.match(probe, /fetch\(url, \{ redirect: "manual", headers: door,/); assert.match(probe, /const auth = \{ Authorization: `Bearer \$\{token\}`, \.\.\.door \};/);
});

test("the probe sends the door's key to the account server and the homeserver only when it was handed one", async () => {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url} ${req.headers["x-blackbranch-door"] ?? "-"}`);
    if (req.url.startsWith("/api/auth/mas-initiate")) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ authorizationUrl: `http://127.0.0.1:${server.address().port}/auth/authorize` })); return; }
    if (req.url.startsWith("/auth/authorize")) { res.writeHead(303, { location: "/x" }); res.end(); return; }
    if (req.url.includes("whoami")) { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ user_id: "@a:example.test" })); return; }
    res.writeHead(200); res.end("{}");
  });
  await new Promise((r) => standIn(server).listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const run = async (stdin) => {
    const c = spawn(process.execPath, [path.join(here, "update/probe.mjs")], { env: { ...process.env, BB_PROBE_WS: "ws://127.0.0.1:1/", BB_PROBE_SITE: base, MATRIX_OAUTH_ISSUER: `${base}/auth/`, MATRIX_HOMESERVER_URL: base, BB_PROBE_WAIT_MS: "2000" } });
    let out = ""; c.stdout.on("data", (d) => { out += d; }); c.stdin.end(stdin);
    await ended(c, "the update's probe", 60_000);
    return out;
  };
  try {
    const key = "ab".repeat(32);
    await run(`mct_tok @a:example.test ${key}\n`);
    const withKey = seen.splice(0);
    assert.ok(withKey.some((l) => l.startsWith("GET /auth/authorize") && l.endsWith(key)), withKey.join("\n"));
    assert.ok(withKey.some((l) => l.includes("whoami") && l.endsWith(key))); assert.ok(withKey.some((l) => l.includes("logout") && l.endsWith(key)));
    assert.ok(withKey.some((l) => l.startsWith("POST /api/auth/mas-initiate") && l.endsWith(" -")), "the site's own address inside the box needs no key");
    await run("- - -\n");
    assert.ok(seen.length > 0 && seen.every((l) => l.endsWith(" -")), "no key handed over: none sent");
  } finally { server.close(); }
});

// Source scan (positive and ordering asserts; the one negative — nothing between the marker and the
// door — is guarded by the function's own END, matched last).
test("update_apply: nothing after the backup's marker runs before the door is closed; the door opens only after the last check", () => {
  const bb = read("blackbranch");
  const start = bb.indexOf("\nupdate_apply() {"); assert.ok(start >= 0, "update_apply is in the script");
  const fn = bb.slice(start, bb.indexOf("\n}\n", start) + 3);
  const at = (needle) => { const i = fn.indexOf(needle); assert.ok(i >= 0, `update_apply has no ${needle}`); return i; };
  const marker = at("\n  u_progress stopped\n"), close = at("\n  if ! door_close; then"), stop = at("\n  compose stop web stream-ingest stream-api mas synapse");
  const backup = at("bb_backup"), up = at('"$BIN_DIR/blackbranch" up'), lastCheck = at("readers_check \"$readers_before\""), open = at("\n  door_open ||");
  const prune = at("update_prune \"${prev#releases/}\"");
  assert.ok(marker < close && close < stop && stop < backup && backup < up && up < lastCheck && lastCheck < open && open < prune,
    "marker → door closed → stop → backup → start → last check → door open → clean-up");
  assert.equal(fn.slice(marker + "\n  u_progress stopped\n".length, close).trim(), "", "nothing runs between the marker and closing the door");
  assert.equal((fn.match(/door_open/g) ?? []).length, 1, "update_apply opens the door in one place");
  // The END of the scanned function: a short read (the function cut off) fails here, not passes.
  assert.match(fn, /\n {2}say "Updated: \$U_FROM → \$U_VERSION \(backup \$\{snap:0:8\} made before it\); the site is open again"\n\}\n$/);
});

test("vacuity anchors: the updater's files end where they should", () => {
  assert.match(read("update/release.mjs"), /\nif \(process\.argv\[1\] && isMain\(\)\) process\.exit\(cli\(\)\);\n$/);
  assert.match(read("update/probe.mjs"), /process\.exit\(Object\.values\(result\)\.some\(\(r\) => r\.ok === false\) \? 1 : 0\);\n$/);
  assert.match(read("release-copy.sh"), /file\(s\) changed"\n$/);
  assert.match(read("blackbranch"), /\n {2}update\) {11}cmd_update "\$@" ;;\n/);
});

// ── task 97, after the second review: the move and the update locks, with real processes and real flock ──
// The move in `up` runs under its own lock (state/app-owner.lock, fd 5: the kernel drops it with the process,
// so nothing goes stale); an update takes its own lock exactly as before this task, then waits for a move in
// flight. `update_running` never waits for or reports `up`.
// The stand-in keeps whether the three run (a stop or removal of them, a start of the site), as Compose does:
// \`compose ps -q <one of the three>\` lists it only while it runs. A one-shot holds while fake/oneshot-hold is
// there (the test lets it go: no clock decides the order), or sleeps fake/oneshot-sleep seconds.
const ownerDocker = (extra = "") => FAKE_DOCKER.replace('case "$*" in\n', `case "$*" in
  "compose stop web stream-ingest stream-api"*|"compose rm -f web stream-ingest stream-api"*) : > "$FAKE/three-stopped" ;;
esac
case "$*" in "compose up -d"|"compose up -d "*web*|"compose up -d "*stream-*) rm -f "$FAKE/three-stopped" ;; esac
case "$*" in
  *"--user 0:0 --entrypoint sh"*) echo "oneshot-start $(date +%s%N)" >> "$FAKE/calls"; s=$(cat "$FAKE/oneshot-sleep" 2>/dev/null || true); echo $$ > "$FAKE/oneshot.pid"; [ -z "$s" ] || sleep "$s"; while [ -f "$FAKE/oneshot-hold" ]; do sleep 0.05; done; echo "oneshot-end $(date +%s%N)" >> "$FAKE/calls"; exit 0 ;;
  "compose ps -q web"|"compose ps -q stream-ingest"|"compose ps -q stream-api") if [ -f "$FAKE/ps-fails" ]; then echo "Cannot connect to the Docker daemon" >&2; exit 1; fi; [ -f "$FAKE/three-stopped" ] || echo "id-\${@: -1}" ;;
  *"run -d --no-deps --name bb-web-candidate web") if [ -f "$FAKE/candidate-fails" ]; then echo "the candidate did not start" >&2; exit 1; fi ;;
${extra}`);
// A box from before (its .env says 1000, no stamp), the release in use this checkout's install/ (its up is real).
async function moveBox() {
  const b = await box();
  writeFileSync(path.join(b.home, ".env"), b.env().replace(/^BB_APP_UID=60790$/m, "BB_APP_UID=1000"), { mode: 0o600 });
  for (const d of ["money-journal/stream-api", "money-journal/web", "money-status/stream-api", "money-status/web", "requests"]) mkdirSync(path.join(b.home, d), { recursive: true });
  rmSync(path.join(b.home, "releases/1.1.0/install"), { recursive: true, force: true });
  symlinkSync(here, path.join(b.home, "releases/1.1.0/install"));
  writeFileSync(path.join(b.fake, "bin/docker"), ownerDocker(), { mode: 0o755 });
  return b;
}
const waitUntil = async (f, ms = 20_000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error("waited too long"); await new Promise((r) => setTimeout(r, 50)); } };
function hold(file) { // a process that holds a flock on <file> until killed
  const p = spawn("flock", [file, "sleep", "120"], { stdio: "ignore", detached: true });
  return p;
}
const killGroup = (p) => { try { process.kill(-p.pid, "SIGKILL"); } catch { /* gone */ } };

test("🔴 B1: a mark left by an earlier build and a running update: status answers at once, and a second update is refused at once ('already running'), as before this task", async () => {
  const b = await box();
  const lock = path.join(b.home, "state/update.lock");
  writeFileSync(path.join(b.home, "state/update.lock.up"), "4242\n"); // an earlier build's mark, its up long gone
  const h = hold(lock);
  try {
    await waitUntil(() => spawnSync("flock", ["-n", lock, "true"]).status !== 0);
    let t = Date.now();
    const st = spawnSync("bash", [path.join(here, "blackbranch"), "status"], { encoding: "utf8", timeout: 20_000,
      env: { ...process.env, BB_HOME: b.home, FAKE: b.fake, PATH: `${path.join(b.fake, "bin")}:/usr/bin:/bin` } });
    assert.notEqual(st.error?.code, "ETIMEDOUT", "status waited");
    assert.ok(Date.now() - t < 15_000, `status took ${Date.now() - t} ms`);
    b.publish("1.2.0");
    t = Date.now();
    const r = spawnSync("bash", [path.join(here, "blackbranch"), "update", "--apply", "1.2.0"], { encoding: "utf8", timeout: 30_000,
      env: { ...process.env, BB_HOME: b.home, FAKE: b.fake, PATH: `${path.join(b.fake, "bin")}:/usr/bin:/bin`, BB_UPDATE_NODE: process.execPath,
        BB_BIN_DIR: path.join(b.home, "bin"), BB_SYSTEMD_DIR: path.join(b.home, "systemd"), BB_UPDATE_MIN_FREE_GB: "0" } });
    assert.notEqual(r.error?.code, "ETIMEDOUT", "the second update waited");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /an update is already running/);
    assert.ok(Date.now() - t < 20_000);
  } finally { killGroup(h); b.close(); }
});

test("🔴 B1: up killed (SIGKILL) in the middle of its move, then an update: it starts at once — nothing waits — and the box ends with every folder one owner's", async () => {
  const b = await moveBox();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "oneshot-sleep"), "60");
    const up = spawn("bash", [path.join(here, "blackbranch"), "up"], { stdio: "ignore", detached: true,
      env: { ...process.env, BB_HOME: b.home, FAKE: b.fake, PATH: `${path.join(b.fake, "bin")}:/usr/bin:/bin`, BB_BIN_DIR: path.join(b.home, "bin"), BB_SYSTEMD_DIR: path.join(b.home, "systemd"), BB_HEALTH_WAIT: "1" } });
    await waitUntil(() => existsSync(path.join(b.fake, "oneshot.pid")));
    killGroup(up);
    rmSync(path.join(b.fake, "oneshot-sleep"));
    assert.match(b.file("state/app-owner"), /^moving 60790$/m, "vacuity: killed part-way through the move");
    const t = Date.now();
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.ok(Date.now() - t < 60_000);
    assert.doesNotMatch(r.stdout + r.stderr, /waiting:/, "nothing waited for the killed up");
    // The cut-off move was given whole by the update before anything else, and the update's own up moved the
    // box: one owner, the one .env names.
    assert.match(b.calls(), / sh 1000 1 \/data /, "the cut-off move given back whole first");
    assert.equal(b.file("state/app-owner").trim(), (b.env().match(/^BB_APP_UID="?(\d+)"?$/m) ?? [])[1]);
  } finally { b.close(); }
});

test("🔴 B1: an update started while up is moving the folders is kept out until the move is whole, and says what it waits for", async () => {
  const b = await moveBox();
  try {
    b.publish("1.2.0");
    // up's one-shot holds until this test has SEEN the update waiting for it: the order is made, not timed.
    writeFileSync(path.join(b.fake, "oneshot-hold"), "");
    const up = spawn("bash", [path.join(here, "blackbranch"), "up"], { stdio: "ignore", detached: true,
      env: { ...process.env, BB_HOME: b.home, FAKE: b.fake, PATH: `${path.join(b.fake, "bin")}:/usr/bin:/bin`, BB_BIN_DIR: path.join(b.home, "bin"), BB_SYSTEMD_DIR: path.join(b.home, "systemd"), BB_HEALTH_WAIT: "1" } });
    try {
      await waitUntil(() => existsSync(path.join(b.fake, "oneshot.pid")));
      const u = b.spawnRun(["update", "--apply", "1.2.0"]);
      let seen = "";
      u.child.stdout.on("data", (d) => { seen += d; }); u.child.stderr.on("data", (d) => { seen += d; });
      await waitUntil(() => /waiting: /.test(seen), 120_000);
      assert.doesNotMatch(seen, /\[1\/8\]/, "nothing of the update ran before its wait");
      assert.ok(existsSync(path.join(b.fake, "oneshot-hold")) && !b.calls().includes("oneshot-end"), "vacuity: up's move is still under way");
      rmSync(path.join(b.fake, "oneshot-hold"));
      const r = await u.done;
      assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
      const out = r.stdout + r.stderr;
      assert.match(out, /waiting: sudo blackbranch up is running \(it checks the services' folders, then starts them\)/);
      // Kept out of every step until up's move was whole: the wait comes before the update's first step.
      assert.ok(out.indexOf("waiting:") < out.indexOf("[1/8]"), out);
      const c = b.calls();
      const stop = c.indexOf("compose stop web stream-ingest stream-api mas synapse");
      const firstMoveEnd = c.indexOf("oneshot-end");
      assert.ok(firstMoveEnd >= 0 && stop > firstMoveEnd, "the update's stop came after up's one-shot ended");
      assert.match(b.file("state/app-owner"), /^60790$/m, "up's move finished whole before the update went on");
    } finally { killGroup(up); }
  } finally { b.close(); }
});

test("🔴 S1: up run by hand while this release's update goes back: it refuses with words that say so; the give-back one-shot is untouched, nothing chowns, nothing starts", async () => {
  const b = await moveBox();
  const holders = [];
  try {
    writeFileSync(path.join(b.home, "state/app-owner"), "moving 1000\n");
    mkdirSync(path.join(b.home, "state/update"), { recursive: true });
    writeFileSync(path.join(b.home, "state/update/progress"), "phase=switched\nprev=releases/1.1.0\nsnap=5eed5eed5eed5eed\n");
    // The updater of this release, in its way back: it holds the update lock and its own lock; its give-back
    // one-shot runs (the stand-in lists it).
    // Its give-back holds the move's own lock while its one-shot runs (app_owner_back).
    const held = ["state/update.lock", "state/update.owner.lock", "state/app-owner.lock"].map((f) => path.join(b.home, f));
    for (const f of held) holders.push(hold(f));
    await waitUntil(() => held.every((f) => spawnSync("flock", ["-n", f, "true"]).status !== 0));
    const envBefore = readFileSync(path.join(b.home, ".env"), "utf8");
    const binFile = path.join(b.home, "bin/blackbranch");
    const binBefore = existsSync(binFile) ? readFileSync(binFile, "utf8") : null;
    const t0 = Date.now();
    writeFileSync(path.join(b.fake, "bin/docker"), ownerDocker('  "ps -aq --filter label=com.docker.compose.project="*"owner-move=1") echo giveback-1 ;;\n'), { mode: 0o755 });
    const r = spawnSync("bash", [path.join(here, "blackbranch"), "up"], { encoding: "utf8", timeout: 60_000,
      env: { ...process.env, BB_HOME: b.home, FAKE: b.fake, PATH: `${path.join(b.fake, "bin")}:/usr/bin:/bin`, BB_BIN_DIR: path.join(b.home, "bin"), BB_SYSTEMD_DIR: path.join(b.home, "systemd"), BB_HEALTH_WAIT: "1" } });
    assert.notEqual(r.error?.code, "ETIMEDOUT", "up waited for the give-back instead of refusing");
    assert.ok(Date.now() - t0 < 15_000, `refused at once, not after a wait (${Date.now() - t0} ms)`);
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stdout + r.stderr, /waiting:/);
    assert.match(r.stderr, /an update is running, going back, or being finished after it was cut off/);
    assert.match(r.stderr, /run sudo blackbranch up again once it has finished/);
    // Refused before it touches anything: no .env migration, no host files installed, no image looked at.
    assert.equal(readFileSync(path.join(b.home, ".env"), "utf8"), envBefore);
    assert.doesNotMatch(r.stdout + r.stderr, /images:|updated |\.env: /);
    assert.equal(existsSync(binFile) ? readFileSync(binFile, "utf8") : null, binBefore, "no host command installed");
    const c = b.calls();
    assert.doesNotMatch(c, /^rm -fv? giveback-1/m, "the updater's give-back one-shot is untouched");
    assert.doesNotMatch(c, /oneshot-start/, "nothing chowns");
    assert.doesNotMatch(c, /^compose (up|stop|rm)/m, "nothing starts or stops");
  } finally { for (const h of holders) killGroup(h); b.close(); }
});

test("🔴 S3: a reconcile's put-back over an unfinished move gives every folder to .env's account BEFORE starting the site again (the give path, run)", async () => {
  const b = await moveBox();
  try {
    // An update stopped the site for its backup, a move of the folders was cut off, and the box went down.
    writeFileSync(path.join(b.home, "state/app-owner"), "moving 60790\n");
    mkdirSync(path.join(b.home, "state/update"), { recursive: true });
    writeFileSync(path.join(b.home, "state/update/progress"), "phase=stopped\nprev=\nsnap=\n");
    writeFileSync(path.join(b.home, "results/update-state.json"), '{"state":"running","step":6,"from":"1.1.0","to":"1.2.0","since":"2026-11-20T00:00:00Z"}\n');
    const r = await b.run(["update", "--reconcile"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    const c = b.calls();
    const stop = c.indexOf("compose stop web stream-ingest stream-api\n"), rm = c.indexOf("compose rm -f web stream-ingest stream-api\n");
    const give = c.search(/oneshot-start/), start = c.indexOf("compose up -d\n");
    assert.ok(stop >= 0 && rm > stop && give > rm && start > give, `stop, remove, give, then start:\n${c}`);
    assert.match(c, / sh 1000 1 \/data /, "whole, to the account .env names");
    assert.equal(b.file("state/app-owner").trim(), "1000");
  } finally { b.close(); }
});

// ── task 97, after the third review ─────────────────────────────────────────────────────────────
const runBB = (b, args, extra = {}, timeout = 60_000) => spawnSync("bash", [path.join(here, "blackbranch"), ...args], { encoding: "utf8", timeout,
  env: { ...process.env, BB_HOME: b.home, FAKE: b.fake, PATH: `${path.join(b.fake, "bin")}:/usr/bin:/bin`, BB_UPDATE_NODE: process.execPath,
    BB_BIN_DIR: path.join(b.home, "bin"), BB_SYSTEMD_DIR: path.join(b.home, "systemd"), BB_BACKUP_TARGET_FILE: path.join(b.fake, "target.env"),
    BB_UPDATE_MIN_FREE_GB: "0", BB_HEALTH_WAIT: "1", ...extra } });
// An update that stopped the site and could not start it again left its record (u_down: phase=stopped).
function leaveRecord(b) {
  mkdirSync(path.join(b.home, "state/update"), { recursive: true });
  writeFileSync(path.join(b.home, "state/update/progress"), "phase=stopped\nprev=\nsnap=\n");
  writeFileSync(path.join(b.home, "results/update-state.json"), '{"state":"running","step":6,"from":"1.1.0","to":"1.2.0","since":"2026-11-20T00:00:00Z"}\n');
}

test("🔴 third review 1: with an update's record left over and up holding the move's lock, status and update --check do not wait, change nothing and say what is true", async () => {
  const b = await moveBox();
  const ownerLock = path.join(b.home, "state/app-owner.lock");
  const h = hold(ownerLock);
  try {
    b.publish("1.2.0");
    leaveRecord(b);
    await waitUntil(() => spawnSync("flock", ["-n", ownerLock, "true"]).status !== 0);
    for (const args of [["status"], ["update", "--check"], ["update", "--dry-run"]]) {
      const t0 = Date.now();
      // Run beside this process (not spawnSync): the feed's server lives in it.
      const r = await b.run(args);
      const out = r.stdout + r.stderr;
      assert.ok(Date.now() - t0 < 15_000, `${args.join(" ")} took ${Date.now() - t0} ms`);
      // status looks at the lock and says what holds it; --check and --dry-run take no lock at all (task 107
      // item 3): they say what is unfinished and the one command.
      if (args[0] === "status") assert.match(out, /sudo blackbranch up is running \(it checks the services' folders, then starts them\): what the last update left unfinished is looked at again once it has finished/, args.join(" "));
      else assert.match(out, /the last update \(to 1\.2\.0\) did not finish: sudo blackbranch update --reconcile finishes it \(nothing was changed now\)/, `${args.join(" ")}:\n${out}`);
      assert.doesNotMatch(out, /waiting:|the update goes on|site is still down|an update is (still )?running/, `${args.join(" ")}:\n${out}`);
      assert.ok(existsSync(path.join(b.home, "state/update/progress")), "the record is left for later");
    }
    assert.doesNotMatch(b.calls(), /^compose (up|stop|rm)/m, "nothing was started or stopped");
  } finally { killGroup(h); b.close(); }
});

test("🔴 third review 1: a command that would CHANGE the box waits for up (bounded), and a wait that runs out has its own true words", async () => {
  const b = await moveBox();
  const ownerLock = path.join(b.home, "state/app-owner.lock");
  const h = hold(ownerLock);
  try {
    b.publish("1.2.0");
    leaveRecord(b);
    await waitUntil(() => spawnSync("flock", ["-n", ownerLock, "true"]).status !== 0);
    for (const args of [["update", "--reconcile"], ["update", "--apply", "1.2.0"]]) {
      const r = await b.run(args, { BB_OWNER_LOCK_WAIT: "2" });
      const out = r.stdout + r.stderr;
      assert.notEqual(r.status, 0, out);
      assert.match(out, /waiting: sudo blackbranch up is running \(it checks the services' folders, then starts them\); what the last update left unfinished is finished once it has/, out);
      assert.match(out, /sudo blackbranch up is running \(it checks the services' folders, then starts them\), and has been for 2 s: nothing was changed — run this again once it has finished/, out);
      assert.doesNotMatch(out, /site is still down|the update goes on|\[1\/8\]/, out);
      assert.ok(existsSync(path.join(b.home, "state/update/progress")), "the record is left for later");
    }
    assert.doesNotMatch(b.calls(), /^compose (up|stop|rm)/m);
  } finally { killGroup(h); b.close(); }
});

test("🔴 third review 1: while a reconcile finishes a cut-off update, a hand-run up is refused with words that say so", async () => {
  const b = await moveBox();
  const holders = [];
  try {
    // The reconcile holds what an updater holds (the update lock, the updater's own lock).
    const held = ["state/update.lock", "state/update.owner.lock"].map((f) => path.join(b.home, f));
    for (const f of held) holders.push(hold(f));
    await waitUntil(() => held.every((f) => spawnSync("flock", ["-n", f, "true"]).status !== 0));
    const r = runBB(b, ["up"], {}, 30_000);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /an update is running, going back, or being finished after it was cut off \(sudo blackbranch status shows which\): nothing was started — run sudo blackbranch up again once it has finished/);
  } finally { for (const h of holders) killGroup(h); b.close(); }
});

// The release in use is this checkout's install/, its host command a wrapper: `restore` skips the data (the
// stand-in has no snapshot to load) and runs this checkout's REAL `up` in its place — what cmd_restore ends
// with — in the restore's own process, with the environment the updater gave it.
function realRestoreRelease(b) {
  const rel = path.join(b.home, "releases/1.1.0/install");
  rmSync(rel, { recursive: true, force: true }); mkdirSync(rel);
  for (const e of readdirSync(here)) if (e !== "blackbranch") symlinkSync(path.join(here, e), path.join(rel, e));
  writeFileSync(path.join(rel, "blackbranch"), `#!/usr/bin/env bash
if [ "$1" = restore ]; then
  { printf 'restore child=%s' "\${BB_UPDATER_CHILD:-}"
    flock -n "$BB_HOME/state/update.lock" true && printf ' update-lock=free' || printf ' update-lock=held'
    flock -n "$BB_HOME/state/update.owner.lock" true && printf ' updater-lock=free\\n' || printf ' updater-lock=held\\n'; } >> "$FAKE/restore-seen"
  exec bash ${JSON.stringify(path.join(here, "blackbranch"))} up
fi
# The health check after the way back is not what this test is about: the stand-in's answer.
if [ "$1" = health ]; then echo 'BBHEALTH {"ok":true,"services":true,"failed":[],"probes":{}}'; exit 0; fi
exec bash ${JSON.stringify(path.join(here, "blackbranch"))} "$@"
`, { mode: 0o755 });
}

test("🔴 third review 2: the way back's restore runs this release's real up under the updater's locks, and it is not refused (BB_UPDATER_CHILD)", async () => {
  const b = await moveBox();
  try {
    realRestoreRelease(b);
    // The real up renders Matrix's config: its secret in the shape render.sh asks for.
    writeFileSync(path.join(b.home, ".env"), b.env().replace(/=f{48}$/gm, `=${"f".repeat(64)}`), { mode: 0o600 });
    writeFileSync(path.join(b.home, "matrix/mas-keys.yaml"), "  keys:\n  - key: |\n      -----BEGIN EC PRIVATE KEY-----\n      test-only\n      -----END EC PRIVATE KEY-----\n", { mode: 0o600 });
    writeFileSync(path.join(b.home, "state/community-name"), "free blackbranch\n");
    // Synapse knows the forum reader (its start would otherwise ask the stand-in database for a minute).
    writeFileSync(path.join(b.fake, "bin/docker"), ownerDocker('  *"psql -U postgres -d synapse"*) cat >/dev/null; echo 1 ;;\n'), { mode: 0o755 });
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "up-1.2.0"), "1"); // 1.2.0's start fails: the update goes back
    const r = await b.run(["update", "--apply", "1.2.0"], { BB_HEALTH_WAIT: "1" });
    const out = r.stdout + r.stderr;
    assert.match(b.file("fake/restore-seen"), /^restore child=1 update-lock=held updater-lock=held$/m, out);
    assert.doesNotMatch(out, /an update is running/, "the restore's own up was refused");
    const last = b.json("results/update-last.json");
    assert.doesNotMatch(last?.message ?? "", /going back failed while restoring/, out);
    assert.equal(last.result, "rolled-back", out);
    assert.ok(!existsSync(path.join(b.home, "door/closed")), "the front door is open again");
    // The real up ran: the restore's start of the site, after the way back's give-back.
    const c = b.calls();
    assert.ok(c.lastIndexOf("compose up -d") > c.lastIndexOf("oneshot-end"), c);
  } finally { b.close(); }
});

test("🔴 third review 4: an update that finds the services' folders unfinished while the three RUN refuses before its trial site: nothing is stopped, the words name the one command", async () => {
  const b = await moveBox();
  try {
    b.publish("1.2.0");
    // .env edited by hand while the site runs: the stamp names another account than .env.
    writeFileSync(path.join(b.home, "state/app-owner"), "60790\n");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "not-applied");
    assert.match(last.message, /stream-api, stream-ingest and the site are running: nothing was stopped or changed — run sudo blackbranch up first \(it gives every folder to the account \.env names\), then the update/);
    const c = b.calls();
    assert.doesNotMatch(c, /^compose (stop|rm -f) web stream-ingest stream-api/m, "nothing stopped");
    assert.doesNotMatch(c, /oneshot-start|bb-web-candidate/, "no give, no trial site");
    assert.ok(!existsSync(path.join(b.home, "door/closed")), "the front door stays open");
  } finally { b.close(); }
});

test("🔴 fourth review 2: Docker cannot say whether the three run: the update refuses before its trial site, stops nothing and gives nothing (an error is never read as 'stopped')", async () => {
  const b = await moveBox();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.home, "state/app-owner"), "moving 60790\n");
    writeFileSync(path.join(b.fake, "ps-fails"), "");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "not-applied");
    assert.match(last.message, /Docker did not say whether stream-api, stream-ingest and the site are running: nothing was stopped or changed — run the update again once Docker answers/);
    const c = b.calls();
    assert.doesNotMatch(c, /^compose (stop|rm -f) web stream-ingest stream-api/m, "nothing stopped");
    assert.doesNotMatch(c, /oneshot-start|bb-web-candidate/, "no give, no trial site");
    assert.equal(b.file("state/app-owner").trim(), "moving 60790", "the stamp is untouched");
    assert.ok(!existsSync(path.join(b.home, "door/closed")), "the front door stays open");
  } finally { b.close(); }
});

test("🔴 third review 4: with the three already stopped (an up cut off part-way) the update gives their folders, and a failed trial site says they are still stopped", async () => {
  const b = await moveBox();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.home, "state/app-owner"), "moving 60790\n");
    writeFileSync(path.join(b.fake, "three-stopped"), "");
    writeFileSync(path.join(b.fake, "candidate-fails"), "");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    // Step 5's own line says what is true with the three stopped: one sentence, nothing about a running site.
    const said = `${r.stdout}\n${r.stderr}`;
    assert.match(said, /\[5\/\d+\] trying 1\.2\.0's site \(stream-api, stream-ingest and the site are stopped: an up was cut off part-way\)$/m);
    assert.doesNotMatch(said, /\[5\/\d+\] .*(beside the running one|keeps running meanwhile)/);
    assert.match(b.calls(), / sh 1000 1 \/data /, "given whole to .env's account");
    assert.equal(b.file("state/app-owner").trim(), "1000");
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "not-applied");
    assert.match(last.message, /1\.2\.0's site did not start with this \.env — stream-api, stream-ingest and the site were already stopped when the update began \(an up cut off part-way\) and still are; their folders were given to uid 1000 first: sudo blackbranch up starts them/);
  } finally { b.close(); }
});

// ── task 107: the update lock's edges (items 3, 4, 5) ──
// A cut-off update's record, a door left closed, a release switched to: `update --check` and `--dry-run` only
// look. They say what is unfinished and the one command; nothing is started, stopped, restored or opened.
test("🔴 task 107 item 3: update --check and --dry-run change nothing, with the lock free, in each unfinished state", async () => {
  const states = {
    "stopped for the backup": (b) => leaveRecord(b),
    "switched and never confirmed": (b) => {
      leaveRecord(b);
      writeFileSync(path.join(b.home, "state/update/progress"), "phase=switched\nprev=releases/1.1.0\nsnap=5eed5eed5eed5eed\n");
      writeFileSync(path.join(b.home, "state/update/env.before"), b.env(), { mode: 0o600 });
    },
    "a door left closed with no record": () => {},
  };
  for (const [name, leave] of Object.entries(states)) {
    const b = await box();
    try {
      b.publish("1.2.0");
      leave(b);
      mkdirSync(path.join(b.home, "door"), { recursive: true });
      writeFileSync(path.join(b.home, "door/closed"), "");
      writeFileSync(path.join(b.home, "door/money-pass"), "");
      const before = { progress: b.file("state/update/progress"), state: b.file("results/update-state.json"), env: b.env(), release: b.release() };
      for (const args of [["update", "--check"], ["update", "--dry-run"]]) {
        const r = await b.run(args);
        const out = r.stdout + r.stderr;
        // After the sentence that says what is unfinished, a reader says nothing that reads as "all is well" (task
        // 107 review L1 and lab): it stops there, with why.
        assert.equal(r.status, 1, `${name}, ${args.join(" ")}:\n${out}`);
        assert.match(out, /update --check and --dry-run stop here: finish the last update first \(sudo blackbranch update --reconcile\), then check again/, `${name}, ${args.join(" ")}:\n${out}`);
        assert.doesNotMatch(out, /is available|up to date|can be applied/, `${name}, ${args.join(" ")}:\n${out}`);
        assert.match(out, /sudo blackbranch update --reconcile/, `${name}, ${args.join(" ")}: names the one command:\n${out}`);
        assert.doesNotMatch(out, /is open again|was started again|going back to|ROLLED BACK/, `${name}, ${args.join(" ")}:\n${out}`);
      }
      assert.doesNotMatch(b.calls(), /^compose (up|stop|rm|run --rm --no-deps -T -e BK_TARGET)/m, `${name}: nothing started, stopped or restored`);
      assert.doesNotMatch(b.stub(), / (up|restore|install-files)\b/, `${name}: no release was asked to start or restore`);
      assert.ok(existsSync(path.join(b.home, "door/closed")), `${name}: the front door is as it was`);
      assert.ok(existsSync(path.join(b.home, "door/money-pass")), `${name}: the money webhooks' pass is as it was`);
      assert.deepEqual({ progress: b.file("state/update/progress"), state: b.file("results/update-state.json"), env: b.env(), release: b.release() }, before, `${name}: every record is as it was`);
    } finally { b.close(); }
  }
});

// The race of item 4, made, not timed: a stand-in flock lets the first look at the update lock see it free, and
// at that instant an update takes the lock and turns its money pass on (door_money_pass on). The reconcile must
// not take that pass away: it decides about the pass only under the lock it holds.
test("🔴 task 107 item 4: an update that takes its lock just after the reconcile's first look keeps its money pass", async () => {
  const b = await box();
  const lock = path.join(b.home, "state/update.lock");
  try {
    leaveRecord(b);
    mkdirSync(path.join(b.home, "door"), { recursive: true });
    writeFileSync(path.join(b.home, "door/closed"), "");
    writeFileSync(lock, "");
    const realFlock = spawnSync("bash", ["-c", "command -v flock"], { encoding: "utf8" }).stdout.trim();
    writeFileSync(path.join(b.fake, "bin/flock"), `#!/usr/bin/env bash
if [ "$1" = -n ] && [ "$2" = "${lock}" ] && [ "$3" = true ] && [ ! -f "$FAKE/raced" ]; then
  : > "$FAKE/raced"
  ${realFlock} -n "$2" true || exit $?
  setsid ${realFlock} "$2" sleep 30 </dev/null >/dev/null 2>&1 & echo $! > "$FAKE/racer.pid"
  while ${realFlock} -n "$2" true; do sleep 0.02; done
  : > "$BB_HOME/door/money-pass"
  exit 0
fi
exec ${realFlock} "$@"
`, { mode: 0o755 });
    const r = await b.run(["update", "--reconcile"]);
    assert.ok(existsSync(path.join(b.fake, "raced")), "vacuity: the race was made");
    assert.ok(existsSync(path.join(b.home, "door/money-pass")), `the running update's pass was kept:\n${r.stdout}${r.stderr}`);
  } finally {
    const pid = Number(b.file("fake/racer.pid").trim());
    if (pid) { try { process.kill(-pid, "SIGKILL"); } catch { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } } }
    b.close();
  }
});

test("🔴 task 107 item 4: with no update running, the reconcile still takes a cut-off update's pass away (under its lock)", async () => {
  const b = await box();
  try {
    leaveRecord(b);
    mkdirSync(path.join(b.home, "door"), { recursive: true });
    writeFileSync(path.join(b.home, "door/closed"), "");
    writeFileSync(path.join(b.home, "door/money-pass"), "");
    await b.run(["update", "--reconcile"]);
    assert.ok(!existsSync(path.join(b.home, "door/money-pass")), "a pass nobody holds is gone");
  } finally { b.close(); }
});

// Item 5: after an up killed part-way the three can be stopped with the move finished (the stamp agrees with
// .env): step 5's line is chosen by whether they run, never by the stamp alone.
test("🔴 task 107 item 5: with the three stopped and their folders finished, step 5 says the site is not running, not that the site keeps running", async () => {
  const b = await moveBox();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.home, ".env"), b.env().replace(/^BB_APP_UID=.*$/m, "BB_APP_UID=60790"), { mode: 0o600 });
    writeFileSync(path.join(b.home, "state/app-owner"), "60790\n");
    writeFileSync(path.join(b.fake, "three-stopped"), "");
    writeFileSync(path.join(b.fake, "candidate-fails"), "");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    const said = `${r.stdout}\n${r.stderr}`;
    assert.match(said, /\[5\/\d+\] trying 1\.2\.0's site \(the site is not running now\)$/m, said);
    assert.doesNotMatch(said, /\[5\/\d+\] .*(beside the running one|keeps running meanwhile)/);
    assert.doesNotMatch(b.calls(), /oneshot-start/, "nothing to give: the folders are finished");
    const last = b.json("results/update-last.json");
    assert.equal(last.result, "not-applied");
    assert.match(last.message, /1\.2\.0's site did not start with this \.env — the site was not running when the update began and still is not: sudo blackbranch up starts it/);
  } finally { b.close(); }
});

test("task 107 item 5: with the three running, step 5 still says the site keeps running meanwhile", async () => {
  const b = await moveBox();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.home, ".env"), b.env().replace(/^BB_APP_UID=.*$/m, "BB_APP_UID=60790"), { mode: 0o600 });
    writeFileSync(path.join(b.home, "state/app-owner"), "60790\n");
    writeFileSync(path.join(b.fake, "candidate-fails"), "");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.match(`${r.stdout}\n${r.stderr}`, /\[5\/\d+\] trying 1\.2\.0's site beside the running one \(the site keeps running meanwhile\)$/m);
  } finally { b.close(); }
});

// ── task 107 item 2: the boot reconcile keeps trying with the front door closed ──
// After a slow boot the services may not be healthy within the reconcile's wait: it failed, the unit stopped,
// and the site stayed closed until a person ran a command. The unit now tries again every few minutes, with no
// start limit; the alert for the same unfinished update is sent once, not at every try.
test("🔴 task 107 item 2: the boot reconcile unit tries again after a failure, without a start limit", () => {
  const unit = read("systemd/blackbranch-reconcile.service");
  const sec = (name) => unit.split(`\n[${name}]\n`)[1]?.split(/\n\[/)[0] ?? "";
  assert.match(sec("Service"), /\nRestart=on-failure\n/);
  assert.match(sec("Service"), /\nRestartSec=5min\n/);
  // ...then less often, up to once an hour (lead, fix round 6).
  assert.match(sec("Service"), /\nRestartSteps=4\n/);
  assert.match(sec("Service"), /\nRestartMaxDelaySec=1h\n/);
  assert.match(sec("Service"), /(^|\n)Type=oneshot\n/);
  assert.match(sec("Unit"), /\nStartLimitIntervalSec=0\n/, "no start limit: a long outage is retried for as long as it lasts");
  assert.match(unit, /\nWantedBy=multi-user\.target\n$/, "vacuity: the unit was read to its end");
});

test("🔴 task 107 item 2: a reconcile that fails again and again (the unit's tries) alerts once for the same unfinished update", async () => {
  const b = await alertBox();
  try {
    leaveRecord(b);
    mkdirSync(path.join(b.home, "door"), { recursive: true });
    writeFileSync(path.join(b.home, "door/closed"), "");
    writeFileSync(path.join(b.fake, "up-fails"), "");
    for (let i = 0; i < 3; i++) {
      const r = await b.run(["update", "--reconcile"]);
      assert.notEqual(r.status, 0, "a failed try exits non-zero, so the unit tries again");
    }
    assert.equal((b.mail().match(/^Subject: .*stopped before it finished/gm) ?? []).length, 1, `one alert for three tries:\n${b.mail()}`);
    assert.ok(existsSync(path.join(b.home, "door/closed")), "the door stays closed while the site is down");
    rmSync(path.join(b.fake, "up-fails"));
    const ok = await b.run(["update", "--reconcile"]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(!existsSync(path.join(b.home, "door/closed")), "the try after the services come up opens the door");
  } finally { b.close(); }
});

// ── task 107 item 1: an up and an update do not run side by side ──
// A hand-run up held the services' lock only through its move: an update started while it was still starting
// services ran beside it. It now holds the lock for its whole run, and the update waits for it (bounded).
test("🔴 task 107 item 1: an update started while a hand-run up is still starting services waits for it, then runs", async () => {
  const b = await moveBox();
  writeFileSync(path.join(b.fake, "bin/docker"), ownerDocker(`  "compose up -d postgres") echo "up-api-start $(date +%s%N)" >> "$FAKE/calls"; while [ -f "$FAKE/up-hold" ]; do sleep 0.05; done; echo "up-api-end $(date +%s%N)" >> "$FAKE/calls" ;;
`), { mode: 0o755 });
  writeFileSync(path.join(b.fake, "up-hold"), "");
  let up;
  try {
    b.publish("1.2.0");
    up = spawn("bash", [path.join(here, "blackbranch"), "up"], { detached: true, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, BB_HOME: b.home, FAKE: b.fake, PATH: `${path.join(b.fake, "bin")}:/usr/bin:/bin`, BB_BIN_DIR: path.join(b.home, "bin"), BB_SYSTEMD_DIR: path.join(b.home, "systemd"), BB_HEALTH_WAIT: "1" } });
    let upSaid = "";
    up.stdout.on("data", (d) => { upSaid += d; }); up.stderr.on("data", (d) => { upSaid += d; });
    const upDone = new Promise((r) => up.once("close", r));
    await waitUntil(() => /up-api-start/.test(b.calls()) || up.exitCode !== null, 60_000);
    assert.match(b.calls(), /up-api-start/, `vacuity: up reached the start of the database:\n${upSaid}`);
    // The move is long done: up is starting the services now.
    assert.match(b.calls(), /oneshot-end/, "vacuity: up's move finished before it started the database");
    const upd = b.spawnRun(["update", "--apply", "1.2.0"]);
    let said = "";
    upd.child.stdout.on("data", (d) => { said += d; }); upd.child.stderr.on("data", (d) => { said += d; });
    await waitUntil(() => /waiting: /.test(said) || /\[1\/8\]/.test(said), 30_000);
    assert.match(said, /waiting: sudo blackbranch up is running \(it checks the services' folders, then starts them\); the update goes on once it has finished/, said);
    assert.doesNotMatch(said, /\[1\/8\]/, "the update has not begun");
    rmSync(path.join(b.fake, "up-hold"));
    await upDone;
    const r = await upd.done;
    const c = b.calls();
    assert.ok(c.indexOf("up-api-end") >= 0 && /\[1\/8\]/.test(r.stdout), r.stdout + r.stderr);
    assert.ok(c.indexOf("up-api-end") < c.indexOf("run -d --no-deps --name bb-web-candidate web"), "the update's first start comes after up's last");
  } finally { try { process.kill(-up.pid, "SIGKILL"); } catch { /* gone */ } b.close(); }
});

// A stopped update ends its up at once. On a box whose first process does not reap (a container), the stop
// waited the full 10 s for its own watchdog's zombie before the up got its TERM, and the up started services
// meanwhile. Run under a subreaper that never reaps, as such a box's first process.
test("🔴 task 107 item 1: a stopped update ends its up at once, even where nothing reaps an orphan", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "up-hang"), "");
    const py = [
      "import ctypes, os, signal, subprocess, sys, time",
      "ctypes.CDLL(None).prctl(36, 1, 0, 0, 0)  # PR_SET_CHILD_SUBREAPER: orphans come here, and are never reaped",
      "p = subprocess.Popen(sys.argv[1:])",
      "hang = os.path.join(os.environ['FAKE'], 'hang.pid'); t0 = time.time()",
      "while not os.path.exists(hang) and time.time() - t0 < 120: time.sleep(0.05)",
      "time.sleep(1.5)",
      "pid = int(open(hang).read())",
      "def alive(x):",
      "    try: return open('/proc/%d/stat' % x).read().rsplit(')', 1)[1].split()[0] != 'Z'",
      "    except OSError: return False",
      "t = time.time(); p.send_signal(signal.SIGTERM)",
      "while alive(pid) and time.time() - t < 40: time.sleep(0.05)",
      "print('up-ended %.2f' % (time.time() - t)); p.wait(); print('updater-ended %.2f %d' % (time.time() - t, p.returncode))",
    ].join("\n");
    const c = spawn("python3", ["-c", py, "bash", path.join(here, "blackbranch"), "update", "--apply", "1.2.0"], { stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, BB_HOME: b.home, FAKE: b.fake, PATH: `${path.join(b.fake, "bin")}:/usr/bin:/bin`, BB_UPDATE_NODE: process.execPath,
        BB_BIN_DIR: path.join(b.home, "bin"), BB_SYSTEMD_DIR: path.join(b.home, "systemd"), BB_BACKUP_TARGET_FILE: path.join(b.fake, "target.env"), BB_LIVE_POLL: "1", BB_UPDATE_MIN_FREE_GB: "0" } });
    let out = "";
    c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { out += d; });
    await ended(c, "the stopped update under a subreaper", 180_000);
    const upEnded = Number(/up-ended ([0-9.]+)/.exec(out)?.[1]);
    assert.ok(Number.isFinite(upEnded), `vacuity: the up was found and watched:\n${out}`);
    assert.ok(upEnded < 3, `the up ran on ${upEnded} s after the update was stopped:\n${out.slice(-3000)}`);
    assert.match(b.stub(), /^1\.1\.0 restore /m, "and the update went back");
  } finally { b.close(); }
});

// What its up started with `docker compose run` outlives a killed client (Compose passes no TERM on): the way
// back removes this project's one-offs that an up started (by their label) before it restores anything.
test("🔴 task 107 item 1: the way back removes a one-off the update's own up left running, before the restore", async () => {
  const b = await box();
  try {
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "bin/docker"), FAKE_DOCKER.replace('case "$*" in\n', `case "$*" in
  "ps -aq --filter label=com.docker.compose.project="*" --filter label=com.blackbranch.up-run") echo upleft01 ;;
`), { mode: 0o755 });
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    const lines = doorSeen(b);
    const rm = lines.findIndex((l) => / docker rm -fv upleft01$/.test(l)), restore = lines.findIndex((l) => / 1\.1\.0 restore 5eed5eed5eed5eed --yes$/.test(l));
    assert.ok(rm >= 0 && restore > rm, `the leftover is removed BEFORE the restore:\n${lines.join("\n")}`);
    assert.match(r.stdout + r.stderr, /a one-off the update's start left running was removed before going back/);
  } finally { b.close(); }
});

test("task 107 item 1: every docker compose run inside up carries its up's label; outside up, none", () => {
  const out = spawnSync("bash", ["-c", `compose() { :; }; . <(sed -n '/^compose() {$/,/^}$/p' "$1"); docker() { echo "docker $*"; }; BB_HOME=/tmp; BB_UP_RUN=4242; compose run --rm -T x a; compose up -d web; BB_UP_RUN=; compose run --rm y`, "bash", path.join(here, "blackbranch")], { encoding: "utf8" });
  assert.equal(out.stdout, "docker compose run --label com.blackbranch.up-run=4242 --rm -T x a\ndocker compose up -d web\ndocker compose run --rm y\n", out.stderr);
  assert.match(read("blackbranch"), /\ncmd_up\(\) \{\n[^]*?\n {2}export BB_UP_RUN="\$\$"\n/, "up sets it for everything it runs");
});

// ── task 107 item 6: the bridge's folder on a rollback ──
// The release gone back to runs the bridge as 1000 (its .env has no BB_BRIDGE_UID): its folder goes back to
// 1000, whole, with the bridge stopped, before that release's restore starts anything.
test("🔴 task 107 item 6: on a rollback the bridge's folder goes back to the account the release before runs it as (1000), before its restore", async () => {
  const b = await box();
  try {
    writeFileSync(path.join(b.home, ".env"), `${b.env().replace(/^BB_BRIDGE_UID=60793\n/m, "").replace(/^BB_ENV_VERSION=\d+$/m, "BB_ENV_VERSION=8").replace(/^COMPOSE_PROFILES=.*$/m, "COMPOSE_PROFILES=tunnel,discord")}DISCORD_BOT_TOKEN=MTAwMDAwMDAwMDAwMDAwMDAw.Gabcde.bot-token-for-the-test_0123\n`, { mode: 0o600 });
    assert.equal(/^BB_BRIDGE_UID=/m.test(b.env()), false, "vacuity: a release from before (no key)");
    writeFileSync(path.join(b.home, "state/app-owner"), "60790\n");
    b.publish("1.2.0");
    writeFileSync(path.join(b.fake, "move-bridge-on-up-1.2.0"), "");
    writeFileSync(path.join(b.fake, "health-1.2.0"), "1");
    const r = await b.run(["update", "--apply", "1.2.0"]);
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /ROLLED BACK/);
    assert.match(b.file("fake/owner-env"), /^1\.2\.0 up returns=1$/m);
    const seen = b.file("fake/door-seen").split("\n");
    const stop = seen.findIndex((l) => / docker compose stop ooye$/.test(l));
    const give = seen.findIndex((l) => / docker compose run --rm --no-deps -T --user 0:0 --entrypoint sh --label com\.blackbranch\.owner-move=1 ooye -c .* sh 1000 1 \/data$/.test(l));
    const restore = seen.findIndex((l) => / 1\.1\.0 restore 5eed5eed5eed5eed --yes$/.test(l));
    assert.ok(stop >= 0 && give > stop && restore > give, `stopped, given back whole, then restored:\n${seen.join("\n")}`);
    assert.equal(b.file("state/bridge-owner").trim(), "1000");
    assert.equal(/^BB_BRIDGE_UID=/m.test(b.env()), false, ".env exactly as before");
  } finally { b.close(); }
});

test("task 107 item 6: this release's updater tells the next release's up that its way back gives the bridge's folder back", () => {
  assert.match(read("blackbranch"), /env BB_APP_OWNER_RETURNS=1 BB_BRIDGE_OWNER_RETURNS=1 "\$BIN_DIR\/blackbranch" up/);
  assert.match(read("install.sh"), /BB_APP_OWNER_RETURNS=1 BB_BRIDGE_OWNER_RETURNS=1 \/usr\/local\/bin\/blackbranch up/);
});

// Review L4: the alert-once record names the update by its start time too: one an older release left behind (it
// clears the progress record without it) must not silence a later cut-off update with the same versions.
test("🔴 task 107 review L4: an alert-once record left by an earlier update does not silence a later one with the same versions", async () => {
  const b = await alertBox();
  try {
    leaveRecord(b);
    mkdirSync(path.join(b.home, "door"), { recursive: true });
    writeFileSync(path.join(b.home, "door/closed"), "");
    writeFileSync(path.join(b.home, "state/update/alerted"), "interrupted 1.1.0 1.2.0\n"); // an earlier update's
    writeFileSync(path.join(b.fake, "up-fails"), "");
    const r = await b.run(["update", "--reconcile"]);
    assert.notEqual(r.status, 0);
    assert.equal((b.mail().match(/^Subject: .*stopped before it finished/gm) ?? []).length, 1, `this update is alerted:\n${b.mail()}`);
    assert.match(b.file("state/update/alerted"), /^interrupted 1\.1\.0 1\.2\.0 2026-11-20T00:00:00Z$/m, "its own key, with its start time");
  } finally { b.close(); }
});

// Review L3: the way back puts the release's own files back before its .env. This release's compose.yaml requires
// keys (BB_BRIDGE_UID, BB_APP_UID) that the .env gone back to may lack; with the files first, a cut-off between
// the two leaves the old files with the new .env (which they read whole), never the reverse.
test("🔴 task 107 review L3: u_rollback puts the release's files back before its .env", () => {
  const src = read("blackbranch");
  const body = src.match(/\nu_rollback\(\) \{[^\n]*\n[\s\S]*?\n\}\n/)?.[0] ?? "";
  const files = body.indexOf('install_files "$BB_HOME/release" >/dev/null'), env = body.indexOf('"$UPDATE_DIR/env.before" "$BB_HOME/.env.back.$$"');
  assert.ok(files > 0 && env > 0, "vacuity: both steps are in the way back");
  assert.ok(files < env, "the files first, then .env");
});

// And the state a cut-off made under the earlier order, by hand: this release's compose.yaml with the old .env (no
// BB_BRIDGE_UID). A stand-in Compose refuses, as Compose does, any call whose compose.yaml needs a variable .env
// lacks. The reconcile still goes back whole: only its first stop meets the window, and nothing after it does.
test("task 107 review L3: a box left with the new compose.yaml and the old .env goes back whole on the reconcile", async () => {
  const b = await box();
  try {
    b.installRelease("1.2.0");
    rmSync(path.join(b.home, "release")); symlinkSync("releases/1.2.0", path.join(b.home, "release"));
    const old = b.env().replace(/^BB_BRIDGE_UID=60793\n/m, "");
    // The release gone back to: a compose.yaml that needs no BB_BRIDGE_UID.
    const oc = path.join(b.home, "releases/1.1.0/install/compose.yaml");
    writeFileSync(oc, readFileSync(oc, "utf8").replace(/^ {4}user: "\$\{BB_BRIDGE_UID[^\n]*\n/m, "").replace(/\$\{BB_BRIDGE_UID:\?[^}]*\}/g, "1000"));
    writeFileSync(path.join(b.home, ".env"), old, { mode: 0o600 });
    mkdirSync(path.join(b.home, "state/update"), { recursive: true });
    writeFileSync(path.join(b.home, "state/update/env.before"), old, { mode: 0o600 });
    writeFileSync(path.join(b.home, "state/update/progress"), "phase=switched\nprev=releases/1.1.0\nsnap=5eed5eed5eed5eed\n");
    writeFileSync(path.join(b.home, "results/update-state.json"), `${JSON.stringify({ v: 1, state: "running", from: "1.1.0", to: "1.2.0", step: 7, steps: 8, words: "switching", since: "2026-11-24T00:00:00Z", at: "2026-11-24T00:01:00Z" })}\n`);
    writeFileSync(path.join(b.fake, "bin/docker"), FAKE_DOCKER.replace('case "$*" in\n', `if [ "$1" = compose ]; then
  for v in $(grep -oE '\\$\\{[A-Z_]+:\\?' "$BB_HOME/compose.yaml" | tr -d '\${:?' | sort -u); do
    grep -q "^$v=" "$BB_HOME/.env" || { echo "required variable $v is missing a value" >&2; echo "REFUSED $*" >> "$FAKE/refused"; exit 1; }
  done
fi
case "$*" in
`), { mode: 0o755 });
    assert.match(readFileSync(path.join(b.home, "compose.yaml"), "utf8"), /BB_BRIDGE_UID:\?/, "vacuity: the box holds the compose file that needs it");
    const r = await b.run(["update", "--reconcile"]);
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.equal(b.release(), "releases/1.1.0");
    assert.equal(b.json("results/update-last.json").result, "rolled-back");
    const refused = b.file("fake/refused").trim().split("\n").filter(Boolean);
    assert.ok(refused.every((l) => /^REFUSED compose stop /.test(l)), `only the first stop met the window:\n${refused.join("\n")}`);
  } finally { b.close(); }
});

// ── task 107 review 2 (L1, L2): an update running NOW, the fourth state beside the three of item 3 ──
// Every file of the box but the stand-ins' own logs: path, mode and content (a link: where it points).
function boxBytes(home) {
  const out = {};
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name), rel = path.relative(home, p);
      if (rel === "fake" || rel === "feed") continue;
      if (e.isSymbolicLink()) out[rel] = `-> ${readlinkSync(p)}`;
      else if (e.isDirectory()) { out[`${rel}/`] = (statSync(p).mode & 0o7777).toString(8); walk(p); }
      else out[rel] = `${(statSync(p).mode & 0o7777).toString(8)} ${createHash("sha256").update(readFileSync(p)).digest("hex")}`;
    }
  };
  walk(home);
  return out;
}
const runningNow = (b) => { // an update in its step 3, holding its lock, its record and its folder as it writes them
  leaveRecord(b);
  writeFileSync(path.join(b.home, "results/update-state.json"), '{"state":"running","step":3,"from":"1.1.0","to":"1.2.0","since":"2026-11-24T06:00:00Z"}\n');
  writeFileSync(path.join(b.home, "state/update/progress"), "phase=building\nprev=\nsnap=\n");
  writeFileSync(path.join(b.home, "state/update/env.next"), `${b.env()}BB_RELEASE=1.2.0\n`, { mode: 0o600 });
  const h = hold(path.join(b.home, "state/update.lock"));
  return h;
};

test("🔴 task 107 review 2 L1: while an update runs, update --check and --dry-run say so to a reader, say nothing of what is available, write nothing, exit 75", async () => {
  const b = await box();
  let h = null;
  try {
    b.publish("1.2.0");
    h = runningNow(b);
    await waitUntil(() => spawnSync("flock", ["-n", path.join(b.home, "state/update.lock"), "true"]).status !== 0);
    const before = boxBytes(b.home);
    assert.ok(before["state/update/env.next"] && before["results/update-state.json"], "vacuity: the running update's own files are in the snapshot");
    for (const args of [["update", "--check"], ["update", "--dry-run"]]) {
      const r = await b.run(args);
      const out = r.stdout + r.stderr;
      // 75 (EX_TEMPFAIL, as `community` already exits while an update runs): "try again later", apart from 1
      // (something to finish, or a failure) and 0 (the answer).
      assert.equal(r.status, 75, `${args.join(" ")}:\n${out}`);
      assert.match(out, /an update is running now \(to 1\.2\.0; sudo blackbranch status shows its step\): update --check and --dry-run say nothing until it has finished — run this again then/, `${args.join(" ")}:\n${out}`);
      assert.doesNotMatch(out, /is available|up to date|can be applied|--reconcile again once it has stopped/, `${args.join(" ")}:\n${out}`);
      assert.deepEqual(boxBytes(b.home), before, `${args.join(" ")}: every file of the box is as it was, byte for byte`);
    }
    assert.doesNotMatch(b.calls(), /^compose (up|stop|rm|run)/m, "nothing started, stopped or run");
  } finally { if (h) killGroup(h); b.close(); }
});

// L2: a channel written while an update runs is lost when the update puts its env.next over .env (step 7), and one
// written while an update is unfinished is lost when the way back puts env.before over .env. So --channel changes
// nothing in either state, and says so; with nothing unfinished it is written (vacuity).
test("🔴 task 107 review 2 L2: update --channel changes nothing while an update runs or is unfinished, and says so", async () => {
  const states = {
    "running now": { leave: (b) => runningNow(b), status: 75, words: /an update is running now \(to 1\.2\.0; sudo blackbranch status shows its step\): the channel was not changed — set it again once the update has finished/ },
    "switched and never confirmed": {
      leave: (b) => {
        leaveRecord(b);
        writeFileSync(path.join(b.home, "state/update/progress"), "phase=switched\nprev=releases/1.1.0\nsnap=5eed5eed5eed5eed\n");
        writeFileSync(path.join(b.home, "state/update/env.before"), b.env(), { mode: 0o600 });
      },
      status: 1, words: /the channel was not changed: finish the last update first \(sudo blackbranch update --reconcile\), then set it again/,
    },
    "stopped for the backup": { leave: (b) => leaveRecord(b), status: 1, words: /the channel was not changed: finish the last update first \(sudo blackbranch update --reconcile\), then set it again/ },
  };
  for (const [name, { leave, status, words }] of Object.entries(states)) {
    const b = await box();
    let h = null;
    try {
      b.publish("1.2.0");
      h = leave(b) ?? null;
      if (h) await waitUntil(() => spawnSync("flock", ["-n", path.join(b.home, "state/update.lock"), "true"]).status !== 0);
      const before = boxBytes(b.home);
      for (const args of [["update", "--channel", "beta"], ["update", "--check", "--channel", "beta"]]) {
        const r = await b.run(args);
        const out = r.stdout + r.stderr;
        assert.equal(r.status, status, `${name}, ${args.join(" ")}:\n${out}`);
        assert.match(out, words, `${name}, ${args.join(" ")}:\n${out}`);
        assert.doesNotMatch(out, /channel: beta|is available|up to date/, `${name}, ${args.join(" ")}:\n${out}`);
        // The one file it may make is the empty lock it takes so that no update starts while it writes.
        const after = boxBytes(b.home);
        if (!before["state/update.lock"] && after["state/update.lock"] === `644 ${createHash("sha256").update("").digest("hex")}`) delete after["state/update.lock"];
        assert.deepEqual(after, before, `${name}, ${args.join(" ")}: nothing written (.env keeps its channel)`);
      }
    } finally { if (h) killGroup(h); b.close(); }
  }
  const b = await box();
  try {
    b.publish("1.2.0");
    const r = await b.run(["update", "--channel", "beta"]);
    assert.match(r.stdout + r.stderr, /channel: beta/, "vacuity: with nothing unfinished, the channel is set");
    assert.match(b.env(), /^BB_UPDATE_CHANNEL="?beta"?$/m);
    // Third review S1: the lock it took for the write is dropped before the check that follows, or that check
    // meets its own lock and says "an update is running now" (75) with the channel already written.
    assert.doesNotMatch(r.stdout + r.stderr, /an update is running now|already running/, r.stdout + r.stderr);
    const back = await b.run(["update", "--channel", "stable"]); // this box's feed has a stable channel only
    assert.equal(back.status, 0, `the check after the channel ran:\n${back.stdout}${back.stderr}`);
    assert.match(back.stdout + back.stderr, /channel: stable/);
    assert.equal(spawnSync("flock", ["-n", path.join(b.home, "state/update.lock"), "true"]).status, 0, "the update lock is free afterwards");
  } finally { b.close(); }
  // Third review L1: the lock held by something that is not an update (the installer run again, a --channel
  // beside this one), with the record of the last FINISHED update still there: no version is named.
  const c = await box();
  let hc = null;
  try {
    c.publish("1.2.0");
    writeFileSync(path.join(c.home, "results/update-state.json"), '{"state":"idle","step":0,"from":"1.0.0","to":"1.1.0","since":"2026-11-20T00:00:00Z"}\n');
    hc = hold(path.join(c.home, "state/update.lock"));
    await waitUntil(() => spawnSync("flock", ["-n", path.join(c.home, "state/update.lock"), "true"]).status !== 0);
    for (const args of [["update", "--check"], ["update", "--channel", "beta"]]) {
      const r = await c.run(args);
      const out = r.stdout + r.stderr;
      assert.equal(r.status, 75, `${args.join(" ")}:\n${out}`);
      assert.match(out, /an update is running now \(sudo blackbranch status shows its step\)/, `${args.join(" ")}:\n${out}`);
      assert.doesNotMatch(out, /to 1\.1\.0/, `a finished update's version is not named:\n${out}`);
    }
  } finally { if (hc) killGroup(hc); c.close(); }
});

// Review 2, L6: the way back's own window. Cut between the old release's files put back and its old .env put back,
// the box holds the OLD command and compose files with the NEW .env, phase=switched and env.before. The boot
// reconcile is then the old release's. Made by hand, and reconciled both by this command and by main's at d06e8314
// (the release a box from before goes back to), as the old one: it goes back whole, .env is the old one, the
// door opens, one alert.
// main's command needs that commit in the checkout (CI's install job checks out one commit, the public cut none):
// without it, this command only, and the test says so.
test("🔴 task 107 review 2 L6: cut between the old files and the old .env, the old release's reconcile goes back whole", async (t) => {
  const oldCommand = path.join(tmpdir(), `bb-old-command-${process.pid}`);
  const shown = spawnSync("git", ["-C", path.join(here, ".."), "show", "d06e8314:install/blackbranch"], { maxBuffer: 64 << 20 });
  const commands = [path.join(here, "blackbranch")];
  if (shown.status === 0 && shown.stdout.length > 100_000) { writeFileSync(oldCommand, shown.stdout, { mode: 0o755 }); commands.push(oldCommand); }
  else t.diagnostic("main's command at d06e8314 is not in this checkout: reconciled by this command only");
  try {
    for (const command of commands) {
      const b = await alertBox();
      try {
        b.installRelease("1.2.0");
        const old = b.env();
        // The new .env as the update put it in place (its BB_RELEASE, its migrated keys).
        const next = old.replace(/^BB_RELEASE=.*$/m, "BB_RELEASE=1.2.0").replace(/^BB_ENV_VERSION=.*$/m, "BB_ENV_VERSION=99") + "BB_T107_NEW_KEY=1\n";
        writeFileSync(path.join(b.home, ".env"), next, { mode: 0o600 });
        // The way back had gone as far as: release → the old one, its files (compose, the command) put back.
        assert.equal(b.release(), "releases/1.1.0", "vacuity: the old release is the one in use");
        for (const f of ["compose.yaml", "compose.public.yaml", "compose.lab.yaml"]) cpSync(path.join(b.home, "releases/1.1.0/install", f), path.join(b.home, f));
        writeFileSync(path.join(b.home, "bin/blackbranch"), STUB("1.1.0"), { mode: 0o755 });
        mkdirSync(path.join(b.home, "state/update"), { recursive: true });
        writeFileSync(path.join(b.home, "state/update/env.before"), old, { mode: 0o600 });
        writeFileSync(path.join(b.home, "state/update/progress"), "phase=switched\nprev=releases/1.1.0\nsnap=5eed5eed5eed5eed\n");
        writeFileSync(path.join(b.home, "results/update-state.json"), `${JSON.stringify({ v: 1, state: "running", from: "1.1.0", to: "1.2.0", step: 8, steps: 8, words: "going back", since: "2026-11-24T00:00:00Z", at: "2026-11-24T00:01:00Z" })}\n`);
        mkdirSync(path.join(b.home, "door"), { recursive: true });
        writeFileSync(path.join(b.home, "door/closed"), "since=2026-11-24T00:00:30Z\n");
        const r = await new Promise((resolve) => execFile("bash", [command, "update", "--reconcile"], {
          encoding: "utf8", timeout: 120_000,
          env: { ...process.env, BB_HOME: b.home, FAKE: b.fake, PATH: `${path.join(b.fake, "bin")}:/usr/bin:/bin`, BB_UPDATE_NODE: process.execPath,
            BB_BIN_DIR: path.join(b.home, "bin"), BB_SYSTEMD_DIR: path.join(b.home, "systemd"), BB_BACKUP_TARGET_FILE: path.join(b.fake, "target.env"),
            BB_LIVE_POLL: "1", BB_UPDATE_MIN_FREE_GB: "0" },
        }, (err, stdout, stderr) => resolve({ status: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr })));
        const who = command === oldCommand ? "main's command (d06e8314)" : "this command";
        assert.equal(r.status, 0, `${who}:\n${r.stdout}\n${r.stderr}`);
        assert.equal(b.release(), "releases/1.1.0", who);
        assert.equal(b.env(), old, `${who}: .env is the old one`);
        assert.equal(b.json("results/update-last.json").result, "rolled-back", who);
        assert.match(b.stub(), /restore 5eed5eed5eed5eed/, `${who}: the data from before the update was restored`);
        assert.ok(!existsSync(path.join(b.home, "door/closed")), `${who}: the door is open`);
        assert.ok(!existsSync(path.join(b.home, "state/update/progress")) && !existsSync(path.join(b.home, "state/update/env.before")), `${who}: nothing is left to finish`);
        assert.equal((b.mail().match(/^Subject: /gm) ?? []).length, 1, `${who}: one alert:\n${b.mail()}`);
        const again = await b.run(["update", "--reconcile"]);
        assert.equal(again.status, 0);
        assert.equal((b.mail().match(/^Subject: /gm) ?? []).length, 1, `${who}: and no second one`);
      } finally { b.close(); }
    }
  } finally { rmSync(oldCommand, { force: true }); }
});
