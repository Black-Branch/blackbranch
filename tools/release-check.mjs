#!/usr/bin/env node
// The pre-release check: what a release actually ships, checked for one exact commit and its exact
// images before it may be tagged (tools/public-update.sh) or cut and signed (tools/release.mjs cut).
// Each phase writes a record naming the commit (and, for the images, each image's digest) with every
// outside answer its verdict depends on; the release steps refuse without a passing one
// (release-check-lib.mjs gateProblems). The verdict functions are in tools/release-check-lib.mjs.
//
//   node tools/release-check.mjs source [--ref HEAD] [--records <dir>]
//       the commit's three lockfiles (every installed copy, aliases and nested copies included)
//       against the OSV advisory database by exact version; every pinned third-party piece (the
//       images release.mjs pins, the restic release the backup image builds, the bridge's pinned
//       tag and base image) against its upstream's newest release, and the Go restic is built with
//       against its line's newest patch and the Go vulnerability database; the open Dependabot, code-scanning and secret-scanning alerts on the
//       private repository (origin) and the public one; the public repository's code-quality
//       findings; the exceptions file. Run it first. When the bridge's own host (gitdab.com) gives no
//       answer, its author's GitHub copy is asked and a listed row says so.
//   node tools/release-check.mjs images --version <version> [--ref HEAD] [--web-image <repository>] [--records <dir>]
//       after `release.mjs image --version <version> --push`: each of the project's images, as built
//       from the commit (its io.blackbranch.commit label) and pushed (its registry digest) — every
//       npm package installed inside it against OSV, its Node and what Node carries
//       (process.versions) against Node's security feed and the newest patch of its line, a Grype
//       scan (its official image pinned by digest, no host mount, no Docker socket), and three
//       behaviour tests run in the image (a malformed fetch answer, a ws ping flood, and with the
//       bridge image the bridge's upload test, install/ooye-upload-docker.test.mjs), every script and
//       test taken from the commit, not the working tree. The third-party images the commit pins
//       (Postgres, Synapse, the sign-in service, Caddy, cloudflared) are scanned by the same Grype at
//       the digest a cut pins now: listed with their counts, since only a newer upstream fixes them.
//   A Dependabot alert fails only when the commit's own lockfile installs a version inside its range;
//   one about another tree (the default branch) is listed. Code and secret scanning alerts fail.
//   A code-quality finding fails while the commit's file (public path mapped by publicSourcePath) still
//   holds the finding's lines as the public tree has them; changed lines or a removed file are listed.
//   A development-only package fails like any other: it builds the product.
//   `release.mjs resign` is not gated: the published feed must stay alive whatever this says today.
//   node tools/release-check.mjs images --image <name>=<image ref> [--image …]
//       the same look at images named by hand (a published release, a local build): a record is
//       written but marked ad hoc, and no release step accepts it.
//   node tools/release-check.mjs verify --phase source|images --commit <sha> [--records <dir>]
//       exit 0 when that phase passed for the commit (tools/public-update.sh asks this).
//
// Exit: 0 pass, 1 a failure (each printed with what it is, where it is and what clears it), 2 misuse.
// A network failure or a tool that did not run is a failure of its own, never a pass.
// Containers, volumes and temp files it makes are named BB_RELEASE_CHECK_PREFIX (default
// bb-release-check-) and removed when it ends. The image check runs inside tools/tmp-guard.mjs, so an
// interrupt removes its temp folder too; a container or volume it left is removed by the next check.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  BRIDGE_UPLOAD_TEST, CHECKED_IMAGES, RECORD_SCHEMA, THIRD_PARTY_IMAGES, pinnedImageRefs, alertFindings, codeQualityFindings, dependabotFindings, publicSourcePath, applyExceptions, behaviourFindings, bridgeUploadVerdict,
  formatFinding, gateProblems, goLineUpstream, grypeFindings, imageInventory, keepAlert, lockInventory, nodeFindings, osvFindings, pinFindings,
  pinnedRefs, recordFile, recordsDir, saysSecurity,
} from "./release-check-lib.mjs";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
// The image scanner: Grype's official image, pinned by digest (v0.122.1). Trivy is not used: its
// releases were replaced with malicious ones in March 2026.
export const GRYPE_IMAGE = "ghcr.io/anchore/grype@sha256:661583704a253c0448ed63998b5ea2cd9d5a76ee71eedc4aed439b8ce3e93a1c";
// The public repository (tools/release.mjs GITHUB_REPO): code scanning runs there only.
const PUBLIC_REPO = "Black-Branch/blackbranch";
const LOCKFILES = ["stream-api/package-lock.json", "stream-ingest/package-lock.json", "web/package-lock.json"];
// Where each pinned third-party piece is released (pinnedRefs names them).
const UPSTREAM = {
  synapse: { github: "element-hq/synapse" },
  mas: { github: "element-hq/matrix-authentication-service" },
  caddy: { github: "caddyserver/caddy" },
  cloudflared: { github: "cloudflare/cloudflared" },
  restic: { github: "restic/restic" },
  golang: { go: true },
  node: { node: true },
  "bridge-node": { node: true },
  // tags: the author's GitHub copy, asked only when the first does not answer (as install/ooye/Dockerfile does).
  ooye: { gitea: "https://gitdab.com/api/v1/repos/cadence/out-of-your-element", tags: "cloudrac3r/out-of-your-element" },
};
const PREFIX = () => process.env.BB_RELEASE_CHECK_PREFIX || "bb-release-check-";
const childEnv = () => { const e = { ...process.env }; delete e.DATABASE_URL; delete e.DB_PASSWORD; return e; };

// ── The outside world, every answer kept ─────────────────────────────────────

class OutsideError extends Error {}

/**
 * How the bridge's upload test runs against a candidate bridge image: that file, with the image named
 * and the CI switch-off (BB_BRIDGE_UPLOAD_TEST) taken away, so it can never be skipped here. `root` is
 * the commit's own tree, extracted (the working tree only for a look by hand).
 */
export function bridgeUploadCommand(ref, base = process.env, root = repo) {
  const env = { ...base };
  delete env.DATABASE_URL; delete env.DB_PASSWORD; delete env.BB_BRIDGE_UPLOAD_TEST;
  env.BB_OOYE_IMAGE = ref;
  const file = path.join(root, BRIDGE_UPLOAD_TEST);
  return { file, args: ["--test", "--test-reporter=tap", file], env };
}

/** The real outside: OSV, nodejs.org, Node's security feed, go.dev, GitHub (gh), gitdab, Docker. Every answer lands in `answers`. */
export function realOutside(answers) {
  const keep = (k, v) => { answers[k] = v; return v; };
  async function getJson(url, init = {}) {
    let res;
    try { res = await fetch(url, { ...init, redirect: "follow", signal: AbortSignal.timeout(60_000) }); }
    catch (e) { throw new OutsideError(`${new URL(url).host} did not answer (${e.cause?.code ?? e.name})`); }
    if (!res.ok) throw new OutsideError(`${new URL(url).host} answered HTTP ${res.status} for ${new URL(url).pathname}`);
    try { return await res.json(); } catch { throw new OutsideError(`${new URL(url).host} answered something that is not JSON`); }
  }
  const gh = (apiPath) => {
    const r = spawnSync("gh", ["api", "--paginate", "--slurp", apiPath], { encoding: "utf8", maxBuffer: 256 << 20, timeout: 120_000, env: childEnv() });
    if (r.error) throw new OutsideError(`gh did not run (${r.error.code})`);
    if (r.status !== 0) {
      const msg = (() => { try { return JSON.parse(r.stdout)?.[0]?.message ?? JSON.parse(r.stdout)?.message; } catch { return null; } })() ?? r.stderr.trim().split("\n").pop();
      const err = new OutsideError(`GitHub refused ${apiPath.split("?")[0]}: ${msg}`);
      err.githubMessage = msg ?? "";
      throw err;
    }
    try { return JSON.parse(r.stdout).flat(); } catch { throw new OutsideError(`gh answered something that is not JSON for ${apiPath}`); }
  };
  return {
    async osvQuery(pkgs) {
      const hits = new Map();
      const raw = [];
      for (let i = 0; i < pkgs.length; i += 500) {
        const chunk = pkgs.slice(i, i + 500);
        const body = await getJson("https://api.osv.dev/v1/querybatch", { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ queries: chunk.map(([name, version]) => ({ package: { name, ecosystem: "npm" }, version })) }) });
        if (!Array.isArray(body.results) || body.results.length !== chunk.length) throw new OutsideError("OSV answered a batch with the wrong number of results");
        for (let j = 0; j < chunk.length; j++) {
          const [name, version] = chunk[j];
          const ids = (body.results[j].vulns ?? []).map((v) => v.id);
          let token = body.results[j].next_page_token;
          while (token) {
            const more = await getJson("https://api.osv.dev/v1/query", { method: "POST", headers: { "content-type": "application/json" },
              body: JSON.stringify({ package: { name, ecosystem: "npm" }, version, page_token: token }) });
            ids.push(...(more.vulns ?? []).map((v) => v.id));
            token = more.next_page_token;
          }
          hits.set(`${name}@${version}`, ids);
          if (ids.length) raw.push({ name, version, ids });
        }
      }
      keep("osv.query", { asked: pkgs.length, hits: raw });
      return hits;
    },
    async osvVulns(ids) {
      const out = {};
      const queue = [...ids];
      await Promise.all(Array.from({ length: 8 }, async () => {
        for (let id = queue.shift(); id; id = queue.shift()) out[id] = await getJson(`https://api.osv.dev/v1/vulns/${encodeURIComponent(id)}`);
      }));
      keep("osv.vulns", { ...(answers["osv.vulns"] ?? {}), ...out });
      return out;
    },
    async nodeIndex(majors) {
      const all = await getJson("https://nodejs.org/dist/index.json");
      if (!Array.isArray(all)) throw new OutsideError("nodejs.org's release list is not a list");
      const lines = all.filter((r) => majors.includes(Number(/^v(\d+)\./.exec(r.version)?.[1])))
        .map(({ version, date, security, lts, npm, openssl }) => ({ version, date, security, lts, npm, openssl }));
      keep("nodejs.index", { ...(answers["nodejs.index"] ?? {}), ...Object.fromEntries(majors.map((m) => [m, lines.filter((r) => r.version.startsWith(`v${m}.`))])) });
      return lines;
    },
    async nodeCoreVulns() {
      return keep("nodejs.security-wg.core", await getJson("https://raw.githubusercontent.com/nodejs/security-wg/main/vuln/core/index.json"));
    },
    // Go's releases (go.dev) and the Go vulnerability database's advisories against one version (OSV,
    // ecosystem Go): `stdlib`, the standard library, and `toolchain`, cmd/go and the build tools; the
    // Go restic is built with (goLineUpstream reads them).
    async goUpstream(version) {
      const dl = await getJson("https://go.dev/dl/?mode=json&include=all");
      if (!Array.isArray(dl)) throw new OutsideError("go.dev's release list is not a list");
      const vulns = [], seen = new Set();
      for (const name of ["stdlib", "toolchain"]) {
        let token;
        do {
          const page = await getJson("https://api.osv.dev/v1/query", { method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ package: { name, ecosystem: "Go" }, version, ...(token ? { page_token: token } : {}) }) });
          for (const v of page.vulns ?? []) if (!seen.has(v.id)) { seen.add(v.id); vulns.push(v); }
          token = page.next_page_token;
        } while (token);
      }
      return keep(`upstream.go@${version}`, { releases: dl.map(({ version: v, stable }) => ({ version: v, stable })), vulns });
    },
    async githubUpstream(repoName) {
      const releases = gh(`repos/${repoName}/releases?per_page=100`).filter((r) => !r.draft)
        .map((r) => ({ version: r.tag_name, prerelease: r.prerelease, published: r.published_at, security: saysSecurity(`${r.name ?? ""}\n${r.body ?? ""}`) }));
      let advisories = [];
      try {
        advisories = gh(`repos/${repoName}/security-advisories?state=published&per_page=100`)
          .flatMap((a) => (a.vulnerabilities ?? []).map((v) => ({ id: a.ghsa_id, range: v.vulnerable_version_range, patched: v.patched_versions })))
          .filter((a) => a.range);
      } catch (e) { if (!/Not Found/i.test(e.githubMessage ?? "")) throw e; }
      return keep(`upstream.${repoName}`, { releases, advisories });
    },
    async giteaUpstream(api) {
      const rel = await getJson(`${api}/releases?limit=50`);
      if (!Array.isArray(rel)) throw new OutsideError(`${new URL(api).host} answered no release list`);
      const releases = rel.filter((r) => !r.draft).map((r) => ({ version: r.tag_name, prerelease: r.prerelease, published: r.published_at, security: saysSecurity(`${r.name ?? ""}\n${r.body ?? ""}`) }));
      return keep(`upstream.${api}`, { releases, advisories: [] });
    },
    async githubTags(repoName) {
      return keep(`upstream.${repoName}.tags`, { releases: gh(`repos/${repoName}/tags?per_page=100`).map((t) => ({ version: t.name })), advisories: [] });
    },
    async alerts(repoName, kind) {
      const list = gh(`repos/${repoName}/${kind}/alerts?state=open&per_page=100`);
      keep(`github.${repoName}.${kind}`, list.map(keepAlert));
      return list;
    },
    // The code-quality page (open findings: GitHub answers no others) and a file of the public tree at
    // its default branch, as text; each file is asked once and kept whole.
    async codeQuality(repoName) {
      return keep(`github.${repoName}.code-quality`, gh(`repos/${repoName}/code-quality/findings?per_page=100`));
    },
    async publicFile(repoName, filePath) {
      const key = `github.${repoName}.file.${filePath}`;
      if (typeof answers[key] === "string") return answers[key];
      const apiPath = `repos/${repoName}/contents/${filePath.split("/").map(encodeURIComponent).join("/")}`;
      const r = spawnSync("gh", ["api", "-H", "Accept: application/vnd.github.raw+json", apiPath], { encoding: "utf8", maxBuffer: 64 << 20, timeout: 120_000, env: childEnv() });
      if (r.error) throw new OutsideError(`gh did not run (${r.error.code})`);
      if (r.status !== 0) {
        const msg = (() => { try { return JSON.parse(r.stdout)?.message; } catch { return null; } })() ?? r.stderr.trim().split("\n").pop();
        throw new OutsideError(`GitHub refused ${apiPath}: ${msg}`);
      }
      return keep(key, r.stdout);
    },
    // Docker: the image's own answers.
    inspect(ref, { pull = false } = {}) {
      const look = () => spawnSync("docker", ["image", "inspect", ref, "--format", "{{json .}}"], { encoding: "utf8", maxBuffer: 64 << 20 });
      let r = look();
      if (r.status !== 0 && pull) { spawnSync("docker", ["pull", "-q", ref], { stdio: "ignore", timeout: 900_000 }); r = look(); }
      if (r.status !== 0) throw new OutsideError(`Docker has no image ${ref}${pull ? " and could not pull it" : ""}`);
      const o = JSON.parse(r.stdout);
      return keep(`docker.${ref}`, { id: o.Id, repoDigests: o.RepoDigests ?? [], labels: o.Config?.Labels ?? {}, created: o.Created });
    },
    // script: { name, text } — the commit's own copy, handed to the image's Node on stdin.
    runNode(ref, script, args = [], { memory = "1g", timeout = 120_000 } = {}) {
      const name = `${PREFIX()}${process.pid}-${randomBytes(4).toString("hex")}`;
      const r = spawnSync("docker", ["run", "--rm", "-i", "--name", name, "--network", "none", "--memory", memory, "--pids-limit", "256",
        "--entrypoint", "node", ref, "-", ...args], { input: script.text, encoding: "utf8", maxBuffer: 256 << 20, timeout });
      if (r.status !== 0 || r.error) { spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" }); throw new OutsideError(`${script.name} did not run in ${ref} (${r.error?.code ?? `exit ${r.status}`}: ${(r.stderr ?? "").trim().split("\n").pop()})`); }
      const line = r.stdout.trim().split("\n").pop();
      let out;
      try { out = JSON.parse(line); } catch { throw new OutsideError(`${script.name} in ${ref} printed no verdict`); }
      return keep(`run.${ref}.${script.name}${args.length ? `.${args.join(" ")}` : ""}`, out);
    },
    // The digest a cut pins for a third-party image named by tag: the registry's (release.mjs resolveDigest).
    registryDigest(ref) {
      const r = spawnSync("docker", ["buildx", "imagetools", "inspect", ref, "--format", "{{json .Manifest}}"], { encoding: "utf8", timeout: 120_000 });
      let d;
      try { d = JSON.parse(r.stdout).digest; } catch { /* below */ }
      if (r.status !== 0 || !/^sha256:[0-9a-f]{64}$/.test(d ?? "")) throw new OutsideError(`the registry gave no digest for ${ref} (${(r.stderr ?? "").trim().split("\n").pop()})`);
      return keep(`registry.${ref}`, d);
    },
    grype(ref, volume, work) {
      if (spawnSync("docker", ["image", "inspect", ref], { stdio: "ignore" }).status !== 0
        && spawnSync("docker", ["pull", "-q", ref], { stdio: "ignore", timeout: 1_800_000 }).status !== 0) throw new OutsideError(`${ref} could not be pulled for the scan`);
      const tar = path.join(work, "image.tar");
      const save = spawnSync("docker", ["save", "-o", tar, ref], { encoding: "utf8", timeout: 900_000 });
      if (save.status !== 0) throw new OutsideError(`docker save ${ref} failed: ${save.stderr.trim().split("\n").pop()}`);
      const name = `${PREFIX()}${process.pid}-grype-${randomBytes(4).toString("hex")}`;
      try {
        // No host mount and no Docker socket: the image goes in by `docker cp`, the database lives in a volume.
        const c = spawnSync("docker", ["create", "--name", name, "--memory", "6g", "-e", "GRYPE_DB_CACHE_DIR=/grype-db", "-e", "GRYPE_CHECK_FOR_APP_UPDATE=false",
          "--mount", `type=volume,src=${volume},dst=/grype-db`, GRYPE_IMAGE, "docker-archive:/tmp/image.tar", "-o", "json", "--quiet"], { encoding: "utf8", timeout: 900_000 });
        if (c.status !== 0) throw new OutsideError(`Grype's container could not be made: ${c.stderr.trim().split("\n").pop()}`);
        const cp = spawnSync("docker", ["cp", tar, `${name}:/tmp/image.tar`], { encoding: "utf8", timeout: 900_000 });
        if (cp.status !== 0) throw new OutsideError(`the image could not be handed to Grype: ${cp.stderr.trim().split("\n").pop()}`);
        const run = spawnSync("docker", ["start", "-a", name], { encoding: "utf8", maxBuffer: 1 << 30, timeout: 1_800_000 });
        if (run.status !== 0) throw new OutsideError(`Grype did not finish on ${ref} (exit ${run.status}: ${(run.stderr ?? "").trim().split("\n").pop()})`);
        let json;
        try { json = JSON.parse(run.stdout); } catch { throw new OutsideError(`Grype printed no JSON for ${ref}`); }
        keep(`grype.${ref}`, { db: json.descriptor?.db, grype: json.descriptor?.version,
          matches: (json.matches ?? []).map((m) => ({ vulnerability: { id: m.vulnerability?.id, severity: m.vulnerability?.severity, fix: m.vulnerability?.fix },
            artifact: { name: m.artifact?.name, version: m.artifact?.version, type: m.artifact?.type, locations: (m.artifact?.locations ?? []).slice(0, 1).map((l) => ({ path: l.path })) } })) });
        return json;
      } finally {
        spawnSync("docker", ["rm", "-f", name], { stdio: "ignore" });
        rmSync(tar, { force: true });
      }
    },
    bridgeUpload(ref, root = repo) {
      const { file, args: argv, env } = bridgeUploadCommand(ref, process.env, root);
      if (!existsSync(file)) return keep(`bridge-upload.${ref}`, { status: null, tap: "", missing: true });
      const r = spawnSync(process.execPath, argv, { cwd: root, env, encoding: "utf8", maxBuffer: 64 << 20, timeout: 1_800_000 });
      const tap = `${r.stdout ?? ""}`;
      return keep(`bridge-upload.${ref}`, { status: r.error ? `did not run (${r.error.code})` : r.status, tap: tap.split("\n").filter((l) => /^# (tests|suites|pass|fail|cancelled|skipped|skip|todo|duration_ms) /.test(l) || /^not ok /.test(l) || /# SKIP/.test(l)).join("\n") || tap.slice(-2000) });
    },
  };
}

// ── The checks ───────────────────────────────────────────────────────────────

/**
 * read(path) → the file's text at `commit`. A path the commit does not have throws with `missing: true`
 * (git's own listing says so); any other failure throws without it, and is never taken for "gone".
 */
export function commitReader(root, commit) {
  return (f) => {
    const ls = spawnSync("git", ["-C", root, "ls-tree", "-z", "--name-only", commit, "--", f], { encoding: "utf8", maxBuffer: 16 << 20 });
    if (ls.error || ls.status !== 0) throw new Error(`git could not list ${f} at ${commit}: ${ls.error?.code ?? (ls.stderr ?? "").trim().split("\n").pop()}`);
    if (!ls.stdout.split("\0").includes(f)) throw Object.assign(new Error(`${f} does not exist at ${commit}`), { missing: true });
    return execFileSync("git", ["-C", root, "show", `${commit}:${f}`], { encoding: "utf8", maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "pipe"] });
  };
}

const toolFailure = (what, e) => ({ id: `tool/${what}`, what: `${what} did not run: ${e.message}`, where: "the check itself", clear: "run the check again once it can reach what it needs; a check that did not run is never a pass", fail: true });

/**
 * A pin whose first source did not answer, held against its second source's tags. Tags carry no release
 * text, so a newer one may be a security release nobody here can see: that fails, as no answer does.
 */
async function secondSourceFinding(pin, repoName, first, outside) {
  let up;
  try { up = await outside.githubTags(repoName); }
  catch (e) { throw new Error(`${first.message}; its second source, github.com/${repoName}: ${e.message}`); }
  const said = `${first.message}; github.com/${repoName} answered instead`;
  if (!up.releases.some((r) => r.version === pin.version)) throw new Error(`${said}, without the pinned ${pin.version} among its tags`);
  const [behind] = pinFindings(pin, up);
  if (behind) throw new Error(`${said}: ${behind.what}, and tags do not say whether that is a security release`);
  return { id: `pin-second-source/${pin.name}@${pin.version}`, what: `${pin.name} ${pin.version} is the newest by its second source's tags (${said})`,
    where: pin.where, clear: "nothing: the first source is asked again at the next check", fail: false };
}

async function osvCheck(items, outside, label) {
  const pairs = [...new Map(items.map((i) => [`${i.name}@${i.version}`, [i.name, i.version]])).values()];
  try {
    const hits = await outside.osvQuery(pairs);
    const ids = [...new Set([...hits.values()].flat())];
    const details = ids.length ? await outside.osvVulns(ids) : {};
    return osvFindings(items, hits, details);
  } catch (e) { return [toolFailure(`osv-${label}`, e)]; }
}

/** The source phase for one commit. read(path) → the file's text at that commit. */
export async function runSource({ read, outside, originRepo }) {
  const findings = [];
  // 1. Every installed copy in the three lockfiles.
  const items = [];
  for (const f of LOCKFILES) {
    try { items.push(...lockInventory(read(f), f)); } catch (e) { findings.push(toolFailure(`lockfile ${f}`, e)); }
  }
  findings.push(...await osvCheck(items, outside, "lockfiles"));
  // 3. Every pinned third-party piece against its upstream.
  let pins = [];
  try { pins = pinnedRefs(read("install/compose.yaml"), read("install/Dockerfile"), read("install/ooye/Dockerfile")); }
  catch (e) { findings.push(toolFailure("pinned pieces", e)); }
  const nodeMajors = pins.filter((p) => UPSTREAM[p.name]?.node && !p.moving).map((p) => Number(/^\d+/.exec(p.version)?.[0]));
  let nodeLines = null;
  for (const pin of pins) {
    const up = UPSTREAM[pin.name];
    try {
      if (pin.moving) { findings.push(...pinFindings(pin, {})); continue; }
      if (!up) { findings.push(toolFailure(`upstream of ${pin.name}`, new Error("no upstream is known for it (UPSTREAM in tools/release-check.mjs)"))); continue; }
      if (up.node) {
        nodeLines ??= await outside.nodeIndex(nodeMajors);
        const major = /^\d+/.exec(pin.version)?.[0];
        findings.push(...pinFindings(pin, { releases: nodeLines.filter((r) => r.version.startsWith(`v${major}.`)) }));
      } else if (up.go) {
        const go = await outside.goUpstream(pin.version);
        findings.push(...pinFindings(pin, goLineUpstream(pin.version, go.releases, go.vulns)));
      } else if (up.github) findings.push(...pinFindings(pin, await outside.githubUpstream(up.github)));
      else {
        let answer;
        try { answer = await outside.giteaUpstream(up.gitea); }
        catch (first) { findings.push(await secondSourceFinding(pin, up.tags, first, outside)); continue; }
        findings.push(...pinFindings(pin, answer));
      }
    } catch (e) { findings.push(toolFailure(`upstream of ${pin.name}`, e)); }
  }
  // 5. Open alerts on both repositories.
  const repos = [...new Set([originRepo, PUBLIC_REPO].filter(Boolean))];
  if (!originRepo) findings.push(toolFailure("alerts of the private repository", new Error("origin is not a GitHub repository")));
  for (const r of repos) {
    const kinds = r === PUBLIC_REPO ? ["dependabot", "code-scanning", "secret-scanning"] : ["dependabot", "secret-scanning"];
    for (const kind of kinds) {
      try {
        const list = await outside.alerts(r, kind);
        findings.push(...(kind === "dependabot" ? dependabotFindings(r, list, read) : alertFindings(r, kind, list)));
      }
      catch (e) {
        // Secret scanning switched off on the private repository is a fact to list, not a check that failed.
        if (r !== PUBLIC_REPO && kind === "secret-scanning" && /disabled|not enabled/i.test(e.githubMessage ?? "")) {
          findings.push({ id: `alerts-off/${r}/${kind}`, what: `${kind} is switched off on ${r}`, where: r, clear: "switch it on in the repository's settings", fail: false });
        } else findings.push(toolFailure(`${kind} alerts of ${r}`, e));
      }
    }
  }
  // 5b. The public repository's code-quality page, each finding against this commit's copy of its file.
  let quality = null;
  try { quality = await outside.codeQuality(PUBLIC_REPO); } catch (e) { findings.push(toolFailure(`code-quality findings of ${PUBLIC_REPO}`, e)); }
  if (quality) {
    const texts = {};
    for (const p of new Set(quality.filter((a) => a.state === "open" && publicSourcePath(a.location?.path)).map((a) => a.location.path))) {
      try { texts[p] = await outside.publicFile(PUBLIC_REPO, p); } catch (e) { findings.push(toolFailure(`the public file ${p} of ${PUBLIC_REPO}`, e)); }
    }
    findings.push(...codeQualityFindings(PUBLIC_REPO, quality, read, texts));
  }
  return findings;
}

/** A Grype scan of a third-party image, listed: its counts by severity and how many have a fix. */
export function thirdPartyScanFinding(name, ref, json) {
  const sev = {}, seen = new Set();
  let fixable = 0;
  for (const m of json?.matches ?? []) {
    const key = `${m.vulnerability?.id}/${m.artifact?.name}@${m.artifact?.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const s = m.vulnerability?.severity ?? "Unknown";
    sev[s] = (sev[s] ?? 0) + 1;
    if (m.vulnerability?.fix?.state === "fixed") fixable++;
  }
  const counts = Object.entries(sev).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${n} ${s}`).join(", ") || "none";
  return { id: `grype-third-party/${name}/image:${name}`, what: `${name}: ${seen.size} known vulnerabilities (${counts}), ${fixable} with a fix upstream`,
    where: ref, clear: "a newer upstream release (the pin comparison fails when upstream marks one as security)", fail: false };
}

/**
 * The image phase. images: { name: { ref } } (the project's own); thirdParty: { name: "<image>:<tag>" }
 * as the commit pins them (null: not scanned, for a look by hand); expectCommit: the commit (null: a
 * look by hand); read(path): a file of the commit (the in-image scripts are the commit's own);
 * bridgeRoot: the commit's tree, extracted, where the bridge's upload test runs.
 */
export async function runImages({ images, thirdParty = null, expectCommit, outside, work, read, bridgeRoot }) {
  const findings = [], checked = {};
  const inventories = {};
  const scripts = {};
  for (const f of ["release-check-inventory.cjs", "release-check-fetch-crash.cjs", "release-check-ws-flood.cjs"]) {
    try { scripts[f] = { name: f, text: read(`tools/${f}`) }; } catch (e) { findings.push(toolFailure(`reading tools/${f}`, e)); }
  }
  const script = (f) => { if (!scripts[f]) throw new Error(`tools/${f} is not in the commit`); return scripts[f]; };
  for (const [name, { ref }] of Object.entries(images)) {
    let info;
    try { info = outside.inspect(ref, { pull: !expectCommit }); } catch (e) { findings.push(toolFailure(`image ${name}`, e)); continue; }
    const repoName = ref.replace(/@sha256:[0-9a-f]{64}$/, "").replace(/:[^/:]+$/, "");
    const digest = ((info.repoDigests ?? []).find((d) => d.replace(/^docker\.io\/(library\/)?/, "").startsWith(`${repoName.replace(/^docker\.io\/(library\/)?/, "")}@`)) ?? "").split("@")[1] ?? null;
    checked[name] = { ref, id: info.id, digest, commit: info.labels?.["io.blackbranch.commit"] ?? null };
    if (expectCommit) {
      if (checked[name].commit !== expectCommit) findings.push({ id: `tool/image-commit/${name}`, what: `${ref} was built from ${checked[name].commit ?? "an unknown commit (no io.blackbranch.commit label)"}, not ${expectCommit}`, where: `image ${name}`, clear: `node tools/release.mjs image --version <version> --push from commit ${expectCommit}`, fail: true });
      if (!digest) findings.push({ id: `tool/image-digest/${name}`, what: `${ref} has no registry digest: it was not pushed`, where: `image ${name}`, clear: "node tools/release.mjs image … --push, then run this again", fail: true });
    }
    try { inventories[name] = outside.runNode(ref, script("release-check-inventory.cjs")); }
    catch (e) { findings.push(toolFailure(`inventory of ${name}`, e)); }
  }
  // 1. Every npm package installed inside each image, and the ones inside its Node.
  const items = Object.entries(inventories).flatMap(([name, inv]) => imageInventory(name, inv));
  findings.push(...await osvCheck(items, outside, "images"));
  // 2. Node itself.
  const majors = [...new Set(Object.values(inventories).map((i) => Number(/^v(\d+)\./.exec(i.node)?.[1])))];
  try {
    if (majors.length) {
      const index = await outside.nodeIndex(majors), core = await outside.nodeCoreVulns();
      for (const [name, inv] of Object.entries(inventories)) findings.push(...nodeFindings(name, inv.node, index, core));
    }
  } catch (e) { findings.push(toolFailure("node advisories", e)); }
  // 4. Grype.
  const volume = `${PREFIX()}${process.pid}-grype-db-${randomBytes(4).toString("hex")}`;
  try {
    for (const [name, { ref }] of Object.entries(images)) {
      if (!checked[name]) continue;
      try { findings.push(...grypeFindings(name, outside.grype(ref, volume, work))); } catch (e) { findings.push(toolFailure(`grype on ${name}`, e)); }
    }
    // The third-party images, at the digest the cut will pin: listed (the project cannot rebuild them).
    for (const [name, tagRef] of Object.entries(thirdParty ?? {})) {
      try {
        // A ref the repo already pins by digest (postgres) is the one the cut pins: no lookup.
        const digest = /@(sha256:[0-9a-f]{64})$/.exec(tagRef)?.[1] ?? outside.registryDigest(tagRef);
        const ref = `${tagRef.split("@")[0]}@${digest}`;
        checked[name] = { ref, digest };
        findings.push(thirdPartyScanFinding(name, ref, outside.grype(ref, volume, work)));
      } catch (e) { findings.push(toolFailure(`grype on ${name}`, e)); }
    }
  } finally { outside.removeVolume?.(volume); }
  // 6. Behaviour tests inside the images.
  for (const [name, { ref }] of Object.entries(images)) {
    if (!inventories[name]) continue;
    const results = [];
    try { results.push(outside.runNode(ref, script("release-check-fetch-crash.cjs"), [], { timeout: 60_000 })); } catch (e) { findings.push(toolFailure(`fetch test in ${name}`, e)); }
    for (const p of inventories[name].packages.filter((x) => x.name === "ws")) {
      try { results.push(outside.runNode(ref, script("release-check-ws-flood.cjs"), [p.path], { memory: "1g", timeout: 60_000 })); }
      catch (e) { findings.push(toolFailure(`ws flood test in ${name} (${p.path})`, e)); }
    }
    if (name === "ooye") {
      const r = outside.bridgeUpload(ref, bridgeRoot);
      results.push({ test: "bridge-upload", ...(r.missing ? { ok: false, detail: `${BRIDGE_UPLOAD_TEST} is not in the tree checked: the bridge's upload is proven nowhere` } : bridgeUploadVerdict(r.status, r.tap)) });
    }
    findings.push(...behaviourFindings(name, results));
  }
  if (expectCommit) {
    for (const n of CHECKED_IMAGES) if (!images[n]) findings.push(toolFailure(`image ${n}`, new Error("not named")));
    for (const n of THIRD_PARTY_IMAGES) if (!thirdParty?.[n]) findings.push(toolFailure(`third-party image ${n}`, new Error("not named")));
  }
  return { findings, checked };
}

// ── The command ──────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const opts = (n) => args.flatMap((a, i) => (a === `--${n}` ? [args[i + 1]] : []));
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", maxBuffer: 256 << 20, stdio: ["ignore", "pipe", "pipe"] });
const usage = (m) => { process.stderr.write(`release-check: ${m}\n`); process.exit(2); };

function originGithubRepo() {
  let url;
  try { url = git("remote", "get-url", "origin").trim(); } catch { return null; }
  return /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url)?.[1] ?? null;
}

function writeRecord(dir, name, record) {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(`${file}.new`, `${JSON.stringify(record, null, 1)}\n`);
  renameSync(`${file}.new`, file);
  return file;
}

function report(phase, label, all, exceptionsFile, today) {
  const { findings, problems } = applyExceptions(all, exceptionsFile, phase, today);
  const failures = [...findings.filter((f) => f.fail && !f.excepted), ...problems];
  const excepted = findings.filter((f) => f.fail && f.excepted);
  const listed = findings.filter((f) => !f.fail);
  for (const f of listed) process.stdout.write(`  · ${f.what} — ${f.where}\n`);
  for (const f of excepted) process.stdout.write(`  ~ excepted: ${f.what} — ${f.where}\n      ${f.excepted}\n`);
  for (const f of failures) process.stdout.write(`${formatFinding(f)}\n`);
  const pass = failures.length === 0;
  process.stdout.write(`${pass ? "PASS" : "FAIL"}: the ${phase} check of ${label} — ${failures.length} failing, ${excepted.length} excepted, ${listed.length} listed\n`);
  return { pass, failures, excepted, listed };
}

// Containers and the scanner's volume left by an image check that was interrupted. Their names carry
// the check's process id: one whose process is gone will clean nothing more, so the next check does.
function sweepDocker() {
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
  const dead = (name) => { const m = name.startsWith(PREFIX()) && /^(\d+)-/.exec(name.slice(PREFIX().length)); return Boolean(m) && !alive(Number(m[1])); };
  const list = (a) => (spawnSync("docker", a, { encoding: "utf8" }).stdout ?? "").split("\n").filter(Boolean);
  for (const n of list(["ps", "-a", "--filter", `name=^${PREFIX()}`, "--format", "{{.Names}}"])) if (dead(n)) spawnSync("docker", ["rm", "-f", n], { stdio: "ignore" });
  for (const n of list(["volume", "ls", "--filter", `name=${PREFIX()}`, "--format", "{{.Name}}"])) if (dead(n)) spawnSync("docker", ["volume", "rm", "-f", n], { stdio: "ignore" });
}

async function main() {
  const cmd = args[0];
  // The image check keeps each image it scans in its temp folder, gigabytes at a time. It runs inside
  // tools/tmp-guard.mjs, which removes that folder however the check ends, an interrupt included (this
  // file's own clean-up cannot run then: every step here is a blocking call).
  if (cmd === "images" && !process.env.BB_RELEASE_CHECK_GUARDED) {
    const r = spawnSync(process.execPath, [path.join(repo, "tools", "tmp-guard.mjs"), process.execPath, ...process.argv.slice(1)],
      { stdio: "inherit", env: { ...process.env, BB_RELEASE_CHECK_GUARDED: "1" } });
    process.exit(r.status ?? 1);
  }
  if (cmd === "images") sweepDocker();
  const dir = recordsDir(opt("records"));
  const today = new Date().toISOString().slice(0, 10);
  if (cmd === "verify") {
    const phase = opt("phase"), commit = opt("commit");
    if (!["source", "images"].includes(phase) || !/^[0-9a-f]{40}$/.test(commit ?? "")) usage("verify --phase source|images --commit <full sha>");
    const p = gateProblems({ phase, commit, dir });
    for (const l of p) process.stderr.write(`release-check: ${l}\n`);
    process.exit(p.length ? 1 : 0);
  }
  if (cmd !== "source" && cmd !== "images") usage("source | images | verify (see the header of tools/release-check.mjs)");
  const answers = {};
  const outside = realOutside(answers);
  outside.removeVolume = (v) => spawnSync("docker", ["volume", "rm", "-f", v], { stdio: "ignore" });
  const adhoc = cmd === "images" && opts("image").length > 0;
  let commit = null;
  if (!adhoc) {
    try { commit = git("rev-parse", "--verify", `${opt("ref") ?? "HEAD"}^{commit}`).trim(); } catch { usage(`${opt("ref") ?? "HEAD"} is not a commit here`); }
  }
  const read = commit ? commitReader(repo, commit) : (f) => readFileSync(path.join(repo, f), "utf8");
  let exceptionsFile;
  try { exceptionsFile = JSON.parse(read("tools/release-check-exceptions.json")); } catch { exceptionsFile = null; }
  const at = new Date().toISOString();
  let all, images = {};
  if (cmd === "source") {
    process.stdout.write(`== the source check of ${commit}\n`);
    all = await runSource({ read, outside, originRepo: originGithubRepo() });
  } else {
    let named;
    if (adhoc) {
      named = Object.fromEntries(opts("image").map((s) => { const m = /^([a-z-]+)=(\S+)$/.exec(s ?? ""); if (!m || !CHECKED_IMAGES.includes(m[1])) usage(`--image <${CHECKED_IMAGES.join("|")}>=<image ref>, not "${s}"`); return [m[1], { ref: m[2] }]; }));
    } else {
      const version = opt("version");
      if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? "")) usage("images --version <the release's version>, or --image <name>=<ref> for a look by hand");
      const web = opt("web-image") ?? "ghcr.io/black-branch/blackbranch-web";
      named = Object.fromEntries(CHECKED_IMAGES.map((n) => [n, { ref: `${web.replace(/web$/, n)}:${version}` }]));
    }
    process.stdout.write(`== the image check${commit ? ` of ${commit}` : " (ad hoc: no release step accepts this record)"}: ${Object.values(named).map((x) => x.ref).join(", ")}\n`);
    const work = mkdtempSync(path.join(tmpdir(), PREFIX()));
    try {
      let thirdParty = null, bridgeRoot = repo;
      const pre = [];
      if (commit) {
        // The commit's own pins, and its own install/ (the bridge's upload test and what it reads), extracted.
        try {
          const refs = pinnedImageRefs(read("install/compose.yaml"), read("install/Dockerfile"));
          thirdParty = Object.fromEntries(THIRD_PARTY_IMAGES.map((n) => [n, refs[n]]));
        } catch (e) { pre.push(toolFailure("pinned third-party images", e)); }
        bridgeRoot = path.join(work, "tree");
        mkdirSync(bridgeRoot);
        try { execFileSync("bash", ["-c", 'git -C "$1" archive "$2" install | tar -x -C "$3"', "_", repo, commit, bridgeRoot], { stdio: ["ignore", "ignore", "pipe"] }); }
        catch (e) { pre.push(toolFailure("extracting the commit's install/", e)); }
      }
      ({ findings: all, checked: images } = await runImages({ images: named, thirdParty, expectCommit: commit, outside, work, read, bridgeRoot }));
      all.push(...pre);
    } finally { rmSync(work, { recursive: true, force: true }); }
  }
  if (!exceptionsFile) all.push(toolFailure("exceptions file", new Error("tools/release-check-exceptions.json is missing or not JSON")));
  const phase = cmd === "source" ? "source" : "images";
  const { pass, failures, excepted, listed } = report(phase, commit ?? "the named images", all, exceptionsFile ?? { exceptions: [] }, today);
  const record = { schema: RECORD_SCHEMA, phase, commit, adhoc, at, pass, scanner: cmd === "images" ? GRYPE_IMAGE : undefined, images: cmd === "images" ? images : undefined, failures, excepted, listed, answers };
  const file = writeRecord(dir, adhoc ? `images-adhoc-${at.replace(/[:.]/g, "-")}.json` : path.basename(recordFile(dir, phase, commit)), record);
  process.stdout.write(`record: ${file}\n`);
  process.exit(pass ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
