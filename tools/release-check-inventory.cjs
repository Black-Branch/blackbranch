// Run INSIDE a release image by tools/release-check.mjs (`node -` with this file on stdin, no network):
// what the image actually carries, as one JSON line on stdout —
//   { node: process.version, versions: process.versions, packages: [{ name, version, path }] }
// `packages` is every installed npm package in every node_modules folder of the image's whole file
// system (the app's tree, nested copies, aliases such as undici_v8 under their real name, npm's own
// bundled tree), read from each package's own package.json. Links are not followed. Self-contained:
// the image has nothing of ours to lean on.
"use strict";
const fs = require("fs");
const path = require("path");

const SKIP = new Set(["/proc", "/sys", "/dev"]);
const packages = [];

function readPkg(dir) {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    if (typeof p.name === "string" && typeof p.version === "string") packages.push({ name: p.name, version: p.version, path: dir });
  } catch { /* not a package */ }
}

function entries(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

// Every folder of the file system: a node_modules folder's children (and @scope/children) are packages.
function walk(dir) {
  if (SKIP.has(dir)) return;
  for (const e of entries(dir)) {
    if (!e.isDirectory()) continue; // links are not directories here: never followed
    const full = path.join(dir, e.name);
    if (e.name === "node_modules") {
      for (const p of entries(full)) {
        if (!p.isDirectory() || p.name.startsWith(".")) continue;
        const pkgDir = path.join(full, p.name);
        if (p.name.startsWith("@")) { for (const s of entries(pkgDir)) if (s.isDirectory()) readPkg(path.join(pkgDir, s.name)); }
        else readPkg(pkgDir);
      }
    }
    walk(full);
  }
}

walk("/");
process.stdout.write(`${JSON.stringify({ node: process.version, versions: process.versions, packages })}\n`);
