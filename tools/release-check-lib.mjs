// The pre-release check's verdict, as pure functions (tools/release-check.mjs asks the outside world
// and runs the images; this file turns what came back into findings, applies the exceptions file and
// reads a pass record). tools/release.mjs reads the records through gateProblems: a release is not
// cut and signed for a commit, nor tagged for the public repository (tools/public-update.sh), until
// the check has passed for that exact commit and, at the cut, for the exact image digests it pins.
//
// A finding: { id, what, where, clear, fail } — id names it exactly (the exceptions file matches it),
// fail false = listed only. Ids:
//   osv/<advisory>/<name>@<version>/lock:<lockfile>:<entry>      an npm package a lockfile installs
//   osv/<advisory>/<name>@<version>/image:<image>:<folder>        one installed inside an image
//   osv/<advisory>/<name>@<version>/image:<image>:node-builtin    a package inside the image's Node (undici)
//   node/<cve or advisory>/node@<version>/image:<image>           Node itself
//   node-line/node@<version>/image:<image>                        behind a security release of its line
//   grype/<advisory>/<package>@<version>/image:<image>            the image scan, a fix available
//   behaviour/<test>/image:<image>[:<folder>]                     a behaviour test inside the image
//   pin/<name>@<version>                                          a pinned piece behind an upstream security release
//   alert/<owner/repo>/<dependabot|code-scanning|secret-scanning|code-quality>/<number>   (code-quality: the public repository only)
//   tool/<what>                                                   a check that did not run: never excepted
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const RECORD_SCHEMA = 1;
// A pass is for the advisories known when it ran: older than this, the check runs again.
export const RECORD_MAX_AGE_MS = 24 * 3_600_000;
// The images the image phase checks: the project's own (install/update/release.mjs APP_IMAGE_NAMES).
export const CHECKED_IMAGES = ["web", "stream-api", "stream-ingest", "backup", "ooye"];
// The third-party images a box runs (pinnedImageRefs names), scanned at the digest the cut pins; listed.
export const THIRD_PARTY_IMAGES = ["postgres", "synapse", "mas", "caddy", "cloudflared"];
// The bridge's upload test, run by the image phase against the candidate's bridge image: ordinary CI
// switches it off (BB_BRIDGE_UPLOAD_TEST=off) on the promise that this check runs it.
export const BRIDGE_UPLOAD_TEST = "install/ooye-upload-docker.test.mjs";

// ── Versions ─────────────────────────────────────────────────────────────────

/** "v1.2.3-rc.1" → { parts: [1, 2, 3], pre: "rc.1" }, or null. */
export function parseVersion(v) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v ?? "").trim());
  if (!m) return null;
  return { parts: [m[1], m[2], m[3], m[4]].filter((x) => x !== undefined).map(Number), pre: m[5] ?? "" };
}

/** -1, 0, 1; a pre-release is below its release. Unparseable versions compare as equal (0). */
export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < Math.max(x.parts.length, y.parts.length, 3); i++) {
    const d = (x.parts[i] ?? 0) - (y.parts[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return comparePre(x.pre, y.pre);
}

// Two pre-release tags, piece by piece: "beta.9" is below "beta.10" and "rc9" below "rc10" (as text
// they compare the other way, which would call an affected version unaffected). Each tag is cut into
// runs of digits and runs of anything else; two runs of digits compare as numbers, a run of digits is
// below a run of letters (semver's rule), and the tag that ends first is the lower one.
function comparePre(a, b) {
  const runs = (s) => s.split(/[.-]/).flatMap((id) => id.match(/\d+|\D+/g) ?? []);
  const x = runs(a), y = runs(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    if (x[i] === y[i]) continue;
    const xn = /^\d+$/.test(x[i]), yn = /^\d+$/.test(y[i]);
    if (xn && yn) { const d = Number(x[i]) - Number(y[i]); if (d) return Math.sign(d); continue; }
    if (xn !== yn) return xn ? -1 : 1;
    return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}

const isPre = (v) => Boolean(parseVersion(v)?.pre);

// The first `n` numeric parts of `v` against `parts`: -1, 0, 1.
function comparePrefix(v, parts) {
  const x = parseVersion(v);
  for (let i = 0; i < parts.length; i++) {
    const d = (x.parts[i] ?? 0) - parts[i];
    if (d) return Math.sign(d);
  }
  return 0;
}

function comparator(v, c) {
  // A pre-release with or without its hyphen: 1.2.0-rc.1, 1.113.0rc1 (Python's form).
  const m = /^(>=|<=|>|<|=|\^|~)?v?(\d+(?:\.(?:\d+|x|\*))*)(?:-?([A-Za-z][0-9A-Za-z.]*|-[0-9A-Za-z.]+))?$/.exec(c);
  if (!m) throw new Error(`a version range this check cannot read: "${c}"`);
  const op = m[1] ?? "", raw = m[2].split("."), pre = m[3] ? m[3].replace(/^-/, "") : "";
  const wild = raw.findIndex((p) => p === "x" || p === "*");
  const parts = (wild >= 0 ? raw.slice(0, wild) : raw).map(Number);
  const partial = parts.length < 3 && !pre;
  const cmp = partial ? comparePrefix(v, parts) : compareVersions(v, `${parts.join(".")}${pre ? `-${pre}` : ""}`);
  switch (op) {
    case "": case "=": return cmp === 0;
    case ">=": return cmp >= 0;
    // "> 1.2" is read as above 1.2.0, the wider of its two readings: 1.2.1 counts as inside.
    case ">": return partial ? compareVersions(v, parts.join(".")) > 0 : cmp > 0;
    case "<=": return cmp <= 0;
    case "<": return partial ? comparePrefix(v, parts) < 0 : cmp < 0;
    case "^": { const x = parseVersion(v).parts; return cmp >= 0 && x[0] === parts[0] && (parts[0] !== 0 || (x[1] ?? 0) === (parts[1] ?? 0)); }
    case "~": { const x = parseVersion(v).parts; return cmp >= 0 && x[0] === parts[0] && (x[1] ?? 0) === (parts[1] ?? 0); }
    default: return false;
  }
}

/**
 * Whether `version` is in `range`: the forms Node's security feed and GitHub's advisories write
 * ("22.x || 24.x", "^22.23.4", ">=1.2.0 <1.3.0", ">= 1.2.3", "<= 8", "< 1.157.2", ">= 1.0, < 1.2").
 * A form it cannot read throws: a range nobody understood is not "not affected".
 */
export function satisfies(version, range) {
  if (!parseVersion(version)) throw new Error(`not a version: "${version}"`);
  return String(range).split("||").some((alt) => {
    const cs = alt.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1").split(/[\s,]+/).filter(Boolean);
    return cs.length > 0 && cs.every((c) => comparator(version, c));
  });
}

// ── What is installed ────────────────────────────────────────────────────────

/** Every installed package a package-lock.json (v2/v3) names: aliases by their real name, nested copies included. */
export function lockInventory(text, lockfile) {
  const lock = JSON.parse(text);
  if (!lock.packages || typeof lock.packages !== "object") throw new Error(`${lockfile} has no "packages" (lockfileVersion 2 or 3 is needed)`);
  const out = [];
  for (const [key, e] of Object.entries(lock.packages)) {
    if (!key || e.link || typeof e.version !== "string") continue;
    const folder = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
    out.push({ name: typeof e.name === "string" ? e.name : folder, version: e.version, where: `lock:${lockfile}:${key}`, dev: Boolean(e.dev) });
  }
  return out;
}

/** The packages an image's inventory names, plus the ones inside its Node (process.versions) that npm publishes. */
export function imageInventory(image, inv) {
  const out = (inv.packages ?? []).map((p) => ({ name: p.name, version: p.version, where: `image:${image}:${p.path}`, dev: false }));
  for (const name of ["undici", "acorn"]) {
    if (inv.versions?.[name]) out.push({ name, version: inv.versions[name], where: `image:${image}:node-builtin`, dev: false });
  }
  return out;
}

// ── OSV: npm packages by exact version ───────────────────────────────────────

/** The fixed versions an OSV record names for an npm package, lowest first. */
export function osvFixedVersions(vuln, name) {
  const fixed = [];
  for (const a of vuln?.affected ?? []) {
    if (a.package?.ecosystem !== "npm" || a.package?.name !== name) continue;
    for (const r of a.ranges ?? []) for (const ev of r.events ?? []) if (ev.fixed) fixed.push(ev.fixed);
  }
  return [...new Set(fixed)].sort(compareVersions);
}

/**
 * items: inventory entries; hits: Map "name@version" → [advisory id]; details: { id: OSV record }.
 * A withdrawn advisory is not a finding. One finding per advisory per installed copy.
 */
export function osvFindings(items, hits, details) {
  const findings = [];
  for (const it of items) {
    for (const id of hits.get(`${it.name}@${it.version}`) ?? []) {
      const v = details[id];
      if (v?.withdrawn) continue;
      const fixedAbove = osvFixedVersions(v, it.name).filter((f) => compareVersions(f, it.version) > 0);
      const [loc, ...rest] = it.where.split(":");
      const place = loc === "lock" ? `${rest[0]}, ${rest.slice(1).join(":")}` : `image ${rest[0]}, ${rest.slice(1).join(":")}`;
      findings.push({
        id: `osv/${id}/${it.name}@${it.version}/${it.where}`,
        what: `${it.name} ${it.version}: ${id}${v?.aliases?.length ? ` (${v.aliases.join(", ")})` : ""} — ${v?.summary ?? "no summary"}${it.dev ? " [development only]" : ""}`,
        where: place,
        clear: fixedAbove.length ? `${it.name} ${fixedAbove[0]} or later in that place${it.where.endsWith(":node-builtin") ? " (it is part of Node: a Node release carrying it)" : ""}` : "no fixed version is published: remove the package, or an exception with the run that proves it harmless",
        fail: true,
      });
    }
  }
  return findings;
}

// ── Node and what it carries ─────────────────────────────────────────────────

/**
 * Node itself in one image: the security feed's advisories for its exact version, and its place in its
 * release line (nodejs.org/dist/index.json): behind a release marked security fails, behind only
 * ordinary releases is listed.
 */
export function nodeFindings(image, nodeVersion, index, coreVulns) {
  const v = nodeVersion.replace(/^v/, "");
  const findings = [];
  for (const [key, a] of Object.entries(coreVulns ?? {})) {
    if (!a?.vulnerable || !satisfies(v, a.vulnerable) || (a.patched && satisfies(v, a.patched))) continue;
    const name = a.cve?.[0] ?? `nodejs-security-wg-${key}`;
    findings.push({ id: `node/${name}/node@${v}/image:${image}`, what: `Node ${v}: ${name} — ${a.description ?? ""}${a.severity ? ` (${a.severity})` : ""}`,
      where: `image ${image}, its Node`, clear: `a Node in ${a.patched ?? "a patched release"}`, fail: true });
  }
  const major = parseVersion(v).parts[0];
  const line = (index ?? []).filter((r) => parseVersion(r.version)?.parts[0] === major && !isPre(r.version)).sort((a, b) => compareVersions(b.version, a.version));
  if (!line.length) {
    findings.push({ id: `tool/node-line/${major}`, what: `Node's release list names no release of line ${major}`, where: `image ${image}`, clear: "a Node line nodejs.org still lists", fail: true });
    return findings;
  }
  const newer = line.filter((r) => compareVersions(r.version, v) > 0);
  const security = newer.filter((r) => r.security);
  if (security.length) {
    findings.push({ id: `node-line/node@${v}/image:${image}`, what: `Node ${v} is behind ${security.map((r) => r.version).join(", ")}, marked as security releases by nodejs.org`,
      where: `image ${image}, its Node`, clear: `Node ${line[0].version.replace(/^v/, "")} (the newest of line ${major})`, fail: true });
  } else if (newer.length) {
    findings.push({ id: `node-line/node@${v}/image:${image}`, what: `Node ${v} is behind ${line[0].version} (no security release between)`, where: `image ${image}, its Node`, clear: `Node ${line[0].version.replace(/^v/, "")}`, fail: false });
  }
  return findings;
}

// ── Pinned third-party pieces against their upstream ─────────────────────────

/**
 * Every third-party image the release pins, as the repo writes it: { name: "<image>:<tag>" } (the
 * names install/update/release.mjs IMAGE_NAMES uses). The one reading: tools/release.mjs cut pins
 * these, and the check compares them with their upstream. `restic` is the image install/Dockerfile's
 * restic stage (`AS restic`) is built FROM: since 2026-12-12 the Go image restic is compiled with, no
 * longer upstream's restic image; the name stays so every published box's updater reads the manifest
 * as before (it knows restic as build-only). Postgres and that Go image may already carry their digest
 * ("<image>:<tag>@sha256:…"): the repo holds it there, and a cut uses it as it stands. Throws naming
 * what is missing.
 */
export function pinnedImageRefs(compose, docker) {
  const find = (re, text, what) => { const m = re.exec(text); if (!m) throw new Error(`no ${what} image in the bundle`); return m[1]; };
  return {
    postgres: find(/^\s+image:\s*(pgvector\/pgvector:[^\s@]+(?:@sha256:[0-9a-f]{64})?)\s*$/m, compose, "postgres"),
    synapse: find(/^\s+image:\s*(ghcr\.io\/element-hq\/synapse:[^\s@]+)\s*$/m, compose, "synapse"),
    mas: find(/^\s+image:\s*(ghcr\.io\/element-hq\/matrix-authentication-service:[^\s@]+)\s*$/m, compose, "mas"),
    caddy: find(/^\s+image:\s*(caddy:[^\s@]+)\s*$/m, compose, "caddy"),
    cloudflared: find(/^\s+image:\s*(cloudflare\/cloudflared:[^\s@]+)\s*$/m, compose, "cloudflared"),
    restic: find(/^FROM\s+(golang:[^\s@]+(?:@sha256:[0-9a-f]{64})?)\s+AS\s+restic\s*$/m, docker, "restic stage's Go"),
    node: find(/^ARG NODE_IMAGE=([^\s@]+)$/m, docker, "node"),
    dockerfile: find(/^# syntax=([^\s@]+)$/m, docker, "the Dockerfile frontend (# syntax=)"),
  };
}

// A tag's version: "2.11.9-alpine" → "2.11.9"; a tag with fewer than three numbers (pg18, 1) moves with upstream.
function tagVersion(tag) {
  const m = /^v?\d+(?:\.\d+)*/.exec(tag);
  return m && m[0].replace(/^v/, "").split(".").length >= 3 ? m[0] : null;
}

/** The pinned pieces the check compares with upstream: the bundle's images (the restic stage's Go
 *  image as `golang`, held to Go's line), the restic release the backup image builds (`restic`, held
 *  to restic's releases), and the bridge's tag and base image. */
export function pinnedRefs(compose, docker, ooyeDocker) {
  const pins = Object.entries(pinnedImageRefs(compose, docker)).map(([image, ref]) => {
    const name = image === "restic" ? "golang" : image;
    const named = ref.split("@")[0], tag = named.slice(named.lastIndexOf(":") + 1), version = tagVersion(tag);
    const where = `${name === "golang" || name === "node" || name === "dockerfile" ? "install/Dockerfile" : "install/compose.yaml"} (${ref})`;
    return version ? { name, version, where } : { name, version: tag, where, moving: true };
  });
  const restic = /^ARG RESTIC_VERSION=(\S+)$/m.exec(docker)?.[1];
  if (!restic || !tagVersion(restic)) throw new Error("install/Dockerfile names no restic release (ARG RESTIC_VERSION=<x.y.z>)");
  pins.push({ name: "restic", version: restic, where: `install/Dockerfile (RESTIC_VERSION=${restic})` });
  const ref = /^ARG OOYE_REF=(\S+)$/m.exec(ooyeDocker)?.[1];
  const base = /^FROM\s+node:([^\s@]+)@sha256:[0-9a-f]{64}/m.exec(ooyeDocker)?.[1];
  if (!ref || !base || !tagVersion(base)) throw new Error("install/ooye/Dockerfile names no OOYE_REF or no node base image pinned by digest");
  pins.push({ name: "ooye", version: ref, where: `install/ooye/Dockerfile (OOYE_REF=${ref})` });
  pins.push({ name: "bridge-node", version: tagVersion(base), where: `install/ooye/Dockerfile (FROM node:${base})` });
  return pins;
}

/**
 * pin: { name, version (as pinned), moving?: true (a tag that follows upstream: listed) }
 * up: { releases: [{ version, security?: bool, why? }], advisories: [{ id, range, patched }] } — what
 * the upstream publishes. Behind is listed; behind a release the upstream marks as security, or inside
 * an upstream advisory's range, fails.
 */
export function pinFindings(pin, up) {
  if (pin.moving) return [{ id: `pin-moving/${pin.name}@${pin.version}`, what: `${pin.name} is pinned by the moving tag ${pin.version}`, where: pin.where, clear: pin.where.includes("@sha256:") ? "nothing: the bundle holds it at the digest it names" : "nothing: the release pins the tag's digest of the day it is cut", fail: false }];
  const findings = [];
  // A pre-release upstream counts only for a pin that is itself a pre-release.
  const releases = (up.releases ?? []).filter((r) => parseVersion(r.version) && (isPre(pin.version) || !isPre(r.version)));
  const newer = releases.filter((r) => compareVersions(r.version, pin.version) > 0).sort((a, b) => compareVersions(b.version, a.version));
  const security = newer.filter((r) => r.security);
  const advisories = (up.advisories ?? []).filter((a) => advisoryAffects(pin.version, a));
  if (security.length || advisories.length) {
    const why = [...security.map((r) => `${r.version} (${r.why ?? "marked security"})`), ...advisories.map((a) => `${a.id} (affects ${a.range}${a.patched ? `, fixed in ${a.patched}` : ""})`)];
    findings.push({ id: `pin/${pin.name}@${pin.version}`, what: `${pin.name} ${pin.version} is behind an upstream security release: ${why.join("; ")}`,
      where: pin.where, clear: `${pin.name} ${newer[0]?.version ?? advisories[0]?.patched ?? "a fixed release"} pinned in ${pin.where}`, fail: true });
  } else if (newer.length) {
    findings.push({ id: `pin-behind/${pin.name}@${pin.version}`, what: `${pin.name} ${pin.version} is behind ${newer[0].version}`, where: pin.where, clear: `${pin.name} ${newer[0].version}`, fail: false });
  }
  return findings;
}

/**
 * The Go toolchain's upstream, for pinFindings: its line's releases (go.dev's list, [{ version:
 * "go1.27.5", stable }]), each a security release when it carries the fix of an advisory the Go
 * vulnerability database holds against the pinned version (`vulns`: OSV records, ecosystem Go, packages
 * stdlib and toolchain, as OSV answers for that version). go.dev marks no release as security; that database does.
 * An advisory with no fix in the line counts by itself.
 */
export function goLineUpstream(version, dl, vulns) {
  const line = String(version).split(".").slice(0, 2).join(".");
  const inLine = (v) => v === line || v.startsWith(`${line}.`);
  const fixes = [], advisories = [];
  for (const v of vulns ?? []) {
    if (v.withdrawn) continue;
    const fixed = (v.affected ?? []).filter((a) => a.package?.name === "stdlib" || a.package?.name === "toolchain")
      .flatMap((a) => (a.ranges ?? []).flatMap((r) => (r.events ?? []).map((e) => e.fixed).filter(Boolean)))
      .filter((f) => inLine(f) && compareVersions(f, version) > 0).sort(compareVersions);
    if (fixed.length) fixes.push({ id: v.id, fixed: fixed[0] });
    else advisories.push({ id: v.id, range: `=${version}`, patched: "" });
  }
  const releases = (dl ?? []).map((r) => String(r.version ?? "").replace(/^go/, "")).filter((v) => inLine(v) && parseVersion(v) && !isPre(v))
    .map((v) => {
      const carried = fixes.filter((f) => compareVersions(f.fixed, v) <= 0).map((f) => f.id);
      return carried.length ? { version: v, security: true, why: `fixes ${carried.join(", ")}` } : { version: v };
    });
  return { releases, advisories };
}

/**
 * Whether an upstream advisory ({ range, patched }) covers the pinned version. A range written in words
 * (GitHub lets a maintainer write anything) is read through its patched versions: not affected only
 * when the pin is at or past a patched version of its own major; otherwise it counts.
 */
export function advisoryAffects(version, a) {
  const v = String(version).replace(/^v/, "");
  try { return satisfies(v, a.range); } catch { /* a range in words */ }
  const major = parseVersion(v)?.parts[0];
  const patched = String(a.patched ?? "").split(/[\s,|]+/).filter((p) => parseVersion(p));
  return !patched.some((p) => parseVersion(p).parts[0] === major && compareVersions(v, p) >= 0);
}

/** A release text that says it fixes a security problem. */
export const saysSecurity = (text) => /\bsecurity\b|\bCVE-\d{4}-\d+|\bGHSA-[0-9a-z]{4}-/i.test(String(text ?? ""));

// ── Grype ────────────────────────────────────────────────────────────────────

/** Grype's JSON for one image: a match with a fix available fails, one without is listed. */
export function grypeFindings(image, json) {
  const findings = [], seen = new Set();
  for (const m of json?.matches ?? []) {
    const v = m.vulnerability ?? {}, a = m.artifact ?? {};
    const id = `grype/${v.id}/${a.name}@${a.version}/image:${image}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const fixed = v.fix?.state === "fixed" && (v.fix.versions ?? []).length > 0;
    const where = `image ${image}, ${a.type ?? "package"} ${a.name}${a.locations?.[0]?.path ? ` (${a.locations[0].path})` : ""}`;
    findings.push({ id, what: `${a.name} ${a.version}: ${v.id} (${v.severity ?? "unknown severity"})`, where,
      clear: fixed ? `${a.name} ${v.fix.versions.join(" or ")} in the image` : `no fix published (${v.fix?.state ?? "unknown"})`, fail: fixed });
  }
  return findings;
}

// ── Behaviour tests ──────────────────────────────────────────────────────────

export function behaviourFindings(image, results) {
  const findings = [];
  for (const r of results) {
    if (r.test === "fetch-crash" && r.survived !== true) {
      findings.push({ id: `behaviour/fetch-crash/image:${image}`, what: `one malformed answer to fetch() ended the process (Node ${r.node}, its undici ${r.undici}; exit ${r.exit}): ${r.detail}`,
        where: `image ${image}, its Node`, clear: "a Node whose built-in undici survives it (tools/release-check-fetch-crash.cjs)", fail: true });
    }
    if (r.test === "ws-flood" && r.held !== true) {
      findings.push({ id: `behaviour/ws-flood/image:${image}:${r.path}`, what: `ws ${r.ws}: a ping flood grew the server's memory by ${r.grewMb} MB in 6 s (${r.detail})`,
        where: `image ${image}, ${r.path}`, clear: "a ws that bounds its answers to pings (tools/release-check-ws-flood.cjs)", fail: true });
    }
    if (r.test === "bridge-upload" && r.ok !== true) {
      findings.push({ id: `behaviour/bridge-upload/image:${image}`, what: `the bridge's upload test (${BRIDGE_UPLOAD_TEST}) did not pass: ${r.detail}`,
        where: `image ${image}`, clear: `node --test ${BRIDGE_UPLOAD_TEST} with BB_OOYE_IMAGE set to this image passes, nothing skipped`, fail: true });
    }
  }
  return findings;
}

/**
 * node --test's TAP summary → { ok, detail }: a skip, a todo, no test at all or a non-zero exit is not a
 * pass, and neither is a summary without those counts. Node prints `# skipped N`; `# skip N` is read too.
 */
export function bridgeUploadVerdict(status, tap) {
  const n = (k) => Number(new RegExp(`^# (?:${k}) (\\d+)$`, "m").exec(tap ?? "")?.[1] ?? NaN);
  const pass = n("pass"), fail = n("fail"), skip = n("skipped|skip"), todo = n("todo"), cancelled = n("cancelled");
  if (status !== 0) return { ok: false, detail: `exit ${status}${Number.isFinite(fail) ? `, ${fail} failed` : ""}${Number.isFinite(cancelled) && cancelled ? `, ${cancelled} cancelled` : ""}` };
  if (!Number.isFinite(pass)) return { ok: false, detail: "no test summary in its output" };
  if (Number.isNaN(skip) || Number.isNaN(todo)) return { ok: false, detail: "no count of skipped or todo tests in its summary" };
  if (skip > 0 || todo > 0) return { ok: false, detail: `${skip} skipped, ${todo} todo: a skipped test proves nothing` };
  if (pass === 0) return { ok: false, detail: "no test ran" };
  return { ok: true, detail: `${pass} passed` };
}

// ── GitHub alerts ────────────────────────────────────────────────────────────

/** An alert as kept in the record: a secret alert never keeps its secret. */
export function keepAlert(a) {
  const { secret: _secret, secret_type_display_name: _n, ...rest } = a ?? {};
  return rest;
}

/**
 * Dependabot alerts describe the repository's default branch, not the commit being released. One fails
 * only when the commit's own lockfile at the alert's manifest_path (its package-lock.json when the
 * manifest is a package.json) installs the package — under any alias — at a version inside the
 * vulnerable range; otherwise it is listed, open on GitHub but not in this commit. A manifest or a
 * range that cannot be read fails: never a silent pass. read(path) → that file at the commit (throws).
 */
export function dependabotFindings(repo, alerts, read) {
  return alertFindings(repo, "dependabot", alerts).map((f, i) => {
    const a = alerts[i];
    const name = a.security_vulnerability?.package?.name ?? a.dependency?.package?.name;
    const range = a.security_vulnerability?.vulnerable_version_range;
    const manifest = String(a.dependency?.manifest_path ?? "");
    const lockfile = /(^|\/)package\.json$/.test(manifest) ? manifest.replace(/package\.json$/, "package-lock.json") : manifest;
    let installed;
    try {
      if (!/(^|\/)package-lock\.json$/.test(lockfile)) throw new Error(`the manifest ${manifest || "(none)"} is not an npm lockfile`);
      if (!name || !range) throw new Error("the alert names no package or no vulnerable range");
      installed = lockInventory(read(lockfile), lockfile).filter((it) => it.name === name);
      for (const it of installed) satisfies(it.version, range); // a range nobody can read throws here
    } catch (e) {
      return { ...f, what: `${f.what} — not checked against this commit: ${e.message}`, clear: `${f.clear}; or make it readable (${lockfile || manifest})` };
    }
    const hit = installed.filter((it) => satisfies(it.version, range));
    if (hit.length) return { ...f, where: `${f.where} (${hit.map((h) => `${h.version} at ${h.where.split(":").slice(2).join(":")}`).join("; ")})` };
    return { ...f, id: `alert-not-here/${repo}/dependabot/${a.number}`, what: `${f.what} — open on GitHub, not in this commit (${lockfile} installs ${installed.length ? installed.map((h) => `${name} ${h.version}`).join(", ") : `no ${name}`})`, clear: "close the alert on GitHub", fail: false };
  });
}

/**
 * The private path a file of the public tree is cut from (tools/public-export.sh): the public root's
 * own files (README.md, SECURITY.md, CONTRIBUTING.md, LICENSE, .gitleaks.toml, .github/) come from
 * public-root/; the product folders, the migrations, the shipped tools, docs/public/,
 * docs/DESIGN-STANDARD.md and .gitignore keep their path. Anything else is no file the export makes: null.
 */
export function publicSourcePath(p) {
  const s = String(p ?? "");
  if (!s || s.split("/").some((x) => x === "" || x === "." || x === "..")) return null;
  if (/^((README|SECURITY|CONTRIBUTING)\.md|LICENSE|\.gitleaks\.toml|\.github\/.+)$/.test(s)) return `public-root/${s}`;
  if (/^((config|install|stream-api|stream-ingest|web|docs\/public)\/.+|migrations\/(baseline\/.+|migrate-v\d+\.sql|README\.md)|docs\/DESIGN-STANDARD\.md|\.gitignore)$/.test(s)) return s;
  const tool = /^tools\/([^/]+)$/.exec(s)?.[1];
  return tool && PUBLIC_TOOLS.includes(tool) ? s : null;
}
// The tools the public export ships (tools/public-export.sh PUBLIC_TOOLS).
export const PUBLIC_TOOLS = ["check-orphans.mjs", "check-owner-literals.mjs", "check-owner-seam.mjs", "check-env-names.mjs", "gen-instance-schema.mjs", "gen-platform-docs.mjs", "release.mjs",
  "secrets-scan.sh", "public-suites.sh", "literals.json", "owner-literals.baseline.json", "check-migration-commit.mjs", "check-migration-numbers.mjs", "tmp-guard.mjs", "install-shards.mjs",
  "release-check.mjs", "release-check-lib.mjs", "release-check-exceptions.json", "release-check-inventory.cjs", "release-check-fetch-crash.cjs", "release-check-ws-flood.cjs", "README.md"];

/**
 * The public repository's code-quality findings, judged against the commit being checked: the page
 * describes the public tree, which catches up only at the release's source push. A finding fails while
 * the commit's file (publicSourcePath) still holds the finding's lines exactly as the public tree's file
 * has them: at the same line numbers, or anywhere with the CODE_QUALITY_CONTEXT lines before them or
 * the ones after them intact (lines that moved, or got a new neighbour on one side, are still there; the
 * same text elsewhere among other lines on both sides, as a repeated `r = await run()` whose value is
 * used there, is not the finding); it is listed when the commit changed those lines or removed the
 * file, or when GitHub has closed it. A path the export does not make, lines the public file lacks, a
 * public file that was not read, or a commit's file that could not be read (a tool failure as well)
 * fails: never a silent pass. read(path) → the commit's file; it throws with `missing: true` only for a
 * path the commit does not have (release-check.mjs commitReader). publicTexts: { public path: text }.
 */
const CODE_QUALITY_CONTEXT = 2;
export function codeQualityFindings(repo, findings, read, publicTexts) {
  return findings.flatMap((a) => {
    const loc = a.location ?? {};
    const base = {
      id: `alert/${repo}/code-quality/${a.number}`,
      what: `code-quality finding #${a.number}: ${a.rule?.id ?? "rule"}: ${a.rule?.title ?? ""} — ${a.message?.text ?? ""}`,
      where: `${repo}, ${loc.path ?? "?"}:${loc.start_line ?? "?"}`,
      clear: "fix the code, or an exception naming the run that proved it harmless",
      fail: true,
    };
    const listed = (why) => ({ ...base, id: `alert-not-here/${repo}/code-quality/${a.number}`, what: `${base.what} — ${why}`, clear: "nothing here: GitHub closes it after the next source push", fail: false });
    const unchecked = (why) => ({ ...base, what: `${base.what} — not checked against this commit: ${why}` });
    if (a.state !== "open") return listed(`closed on GitHub (${a.state})`);
    const mapped = publicSourcePath(loc.path);
    if (!mapped) return unchecked(`${loc.path} is no file the public export (tools/public-export.sh) cuts`);
    const pub = publicTexts?.[loc.path];
    if (typeof pub !== "string") return unchecked("the public tree's file was not read");
    const s = Number(loc.start_line), e = Number(loc.end_line ?? loc.start_line);
    const pubLines = pub.split("\n");
    if (!(Number.isInteger(s) && Number.isInteger(e) && s >= 1 && e >= s && e <= pubLines.length)) return unchecked(`the public tree's file has no lines ${loc.start_line}–${loc.end_line}`);
    let mine;
    try { mine = read(mapped).split("\n"); } catch (err) {
      if (err?.missing === true) return listed(`open on GitHub, not in this commit (${mapped} is gone)`);
      return [{ id: `tool/reading ${mapped} at the commit`, what: `reading ${mapped} at the commit did not run: ${err?.message ?? err}`, where: "the check itself", clear: "run the check again once git can read the commit; a check that did not run is never a pass", fail: true },
        unchecked(`${mapped} could not be read at the commit`)];
    }
    const at = (block, i) => block.every((l, j) => mine[i + j] === l);
    // Still there: the same lines at the same numbers, or anywhere with the context before them or the
    // context after them intact (one side is enough: a line added just above or below the flagged one).
    const flagged = pubLines.slice(s - 1, e);
    const before = pubLines.slice(Math.max(0, s - 1 - CODE_QUALITY_CONTEXT), s - 1), after = pubLines.slice(e, e + CODE_QUALITY_CONTEXT);
    const sides = [before.length ? [...before, ...flagged] : null, after.length ? [...flagged, ...after] : null].filter(Boolean);
    const still = at(flagged, s - 1) || sides.some((block) => mine.some((_, i) => at(block, i)));
    if (!still) return listed(`open on GitHub, not in this commit (its lines changed in ${mapped})`);
    return { ...base, where: `${base.where} (this commit's ${mapped})` };
  });
}

export function alertFindings(repo, kind, alerts) {
  return alerts.map((a) => {
    const what = kind === "dependabot" ? `${a.security_vulnerability?.package?.name ?? a.dependency?.package?.name} ${a.security_vulnerability?.vulnerable_version_range ?? ""}: ${a.security_advisory?.ghsa_id ?? ""} — ${a.security_advisory?.summary ?? ""}`
      : kind === "code-scanning" ? `${a.rule?.id ?? "rule"}: ${a.rule?.description ?? ""}`
        : `a ${a.secret_type ?? "secret"} committed (the value is not shown)`;
    const where = kind === "dependabot" ? `${repo}, ${a.dependency?.manifest_path ?? "?"}`
      : kind === "code-scanning" ? `${repo}, ${a.most_recent_instance?.location?.path ?? "?"}:${a.most_recent_instance?.location?.start_line ?? "?"}`
        : `${repo}`;
    const clear = kind === "dependabot" ? `${a.security_vulnerability?.first_patched_version?.identifier ? `${a.security_vulnerability.package.name} ${a.security_vulnerability.first_patched_version.identifier} in that lockfile, ` : ""}or close the alert on GitHub after checking what runs`
      : kind === "code-scanning" ? "fix the code, or dismiss the alert on GitHub after checking what runs"
        : "revoke the secret, then resolve the alert on GitHub";
    return { id: `alert/${repo}/${kind}/${a.number}`, what: `${kind} alert #${a.number}: ${what}`, where, clear, fail: true };
  });
}

// ── Exceptions ───────────────────────────────────────────────────────────────

const phaseOf = (id) => (id.includes("/image:") ? "images" : "source");

/**
 * The exceptions file applied to one phase's findings. Each entry: { finding, reason, proof, expires }
 * (expires YYYY-MM-DD, the last day it holds). An expired entry, a malformed one, or one of this phase
 * that matches no finding (stale) is itself a failure. A tool failure is never excepted.
 * → { findings (with excepted: reason on the matched), problems: [finding] }
 */
export function applyExceptions(findings, file, phase, today) {
  const problems = [];
  const list = Array.isArray(file?.exceptions) ? file.exceptions : null;
  if (!list) return { findings, problems: [{ id: "tool/exceptions-file", what: "the exceptions file has no \"exceptions\" list", where: "tools/release-check-exceptions.json", clear: "{ \"exceptions\": [] }", fail: true }] };
  const out = findings.map((f) => ({ ...f }));
  list.forEach((e, i) => {
    const where = `tools/release-check-exceptions.json, entry ${i + 1}${e?.finding ? ` (${e.finding})` : ""}`;
    const bad = ["finding", "reason", "proof", "expires"].filter((k) => typeof e?.[k] !== "string" || !e[k].trim());
    if (bad.length || !/^\d{4}-\d{2}-\d{2}$/.test(e.expires) || Number.isNaN(Date.parse(e.expires))) {
      problems.push({ id: `exception-malformed/${i + 1}`, what: `an exception without ${bad.length ? bad.join(", ") : "a date YYYY-MM-DD in expires"}`, where, clear: "name the finding exactly, the reason, the run that proved it harmless and an expiry date", fail: true });
      return;
    }
    if (e.finding.startsWith("tool/")) {
      problems.push({ id: `exception-tool/${e.finding}`, what: "an exception for a check that did not run", where, clear: "remove it: a check that did not run is never a pass", fail: true });
      return;
    }
    if (phaseOf(e.finding) !== phase) return;
    if (e.expires < today) {
      problems.push({ id: `exception-expired/${e.finding}`, what: `the exception expired on ${e.expires}`, where, clear: "prove it again and move the date, or fix the finding and remove the entry", fail: true });
      return;
    }
    const hit = out.filter((f) => f.id === e.finding);
    if (!hit.length) {
      problems.push({ id: `exception-stale/${e.finding}`, what: "the exception matches no finding of this run (stale)", where, clear: "remove the entry: what it excused is gone", fail: true });
      return;
    }
    for (const f of hit) f.excepted = `${e.reason} (proof: ${e.proof}; until ${e.expires})`;
  });
  return { findings: out, problems };
}

// ── The record and the gate ──────────────────────────────────────────────────

/** Where the pass records live: --records, else BB_RELEASE_CHECK_RECORDS, else the user's state folder. */
export function recordsDir(flagValue, env = process.env) {
  if (flagValue) return path.resolve(flagValue);
  if (env.BB_RELEASE_CHECK_RECORDS) return path.resolve(env.BB_RELEASE_CHECK_RECORDS);
  return path.join(env.XDG_STATE_HOME || path.join(homedir(), ".local/state"), "blackbranch/release-check");
}
export const recordFile = (dir, phase, commit) => path.join(dir, `${phase}-${commit}.json`);

/**
 * Why a release may not go ahead for `commit`: [] when the phase's record passed for it, within
 * RECORD_MAX_AGE_MS, and (images phase) named exactly `digests` ({ image: "sha256:…" }) for every image.
 */
export function gateProblems({ phase, commit, dir, digests = null, now = Date.now() }) {
  const run = phase === "source" ? "node tools/release-check.mjs source" : "node tools/release-check.mjs images --version <version>  (after release.mjs image --push)";
  const file = recordFile(dir, phase, commit);
  if (!existsSync(file)) return [`no ${phase} check has passed for commit ${commit} (no record ${file}): run ${run}`];
  let r;
  try { r = JSON.parse(readFileSync(file, "utf8")); } catch { return [`the ${phase} record ${file} is not readable: run ${run} again`]; }
  const p = [];
  if (r.schema !== RECORD_SCHEMA || r.phase !== phase || r.commit !== commit || r.adhoc) p.push(`${file} is not a ${phase} record of commit ${commit}`);
  else if (r.pass !== true) p.push(`the ${phase} check of commit ${commit} FAILED at ${r.at} (${r.failures?.length ?? "?"} failures, listed in ${file}): fix them, or record a proven exception, and run ${run} again`);
  else {
    const at = Date.parse(r.at);
    if (!(at > 0) || now - at > RECORD_MAX_AGE_MS || at - now > 300_000) p.push(`the ${phase} check of commit ${commit} passed at ${r.at}, more than ${RECORD_MAX_AGE_MS / 3_600_000} hours ago: run ${run} again`);
  }
  if (!p.length && digests) {
    for (const [name, d] of Object.entries(digests)) {
      const got = r.images?.[name]?.digest;
      if (got !== d) p.push(`the image check passed for ${name} ${got ?? "(not checked)"}, but the release pins ${d} (the image changed since the check ran): run ${run} again`);
    }
  }
  return p;
}

/** How a finding prints: what it is, where it is, what would clear it. */
export function formatFinding(f) {
  return `  ✗ ${f.what}\n      where: ${f.where}\n      clears it: ${f.clear}\n      id: ${f.id}`;
}
