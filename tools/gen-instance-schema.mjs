#!/usr/bin/env node
// Generate each package's copy of the instance settings schema, or check that none has drifted.
//
//   node tools/gen-instance-schema.mjs            write all three copies + the restart-settings list
//   node tools/gen-instance-schema.mjs --check P  exit 1 if package P's copy differs (check:all)
//
// WHY GENERATED COPIES. The schema is ONE file (config/instance-schema.mjs), but stream-api
// deploys `*.js` from its own folder and stream-ingest is rsynced whole, so a module outside
// them does not exist on the runtime box — a shared `require('../config/…')` resolves in the
// repo and dies in production on whichever service deployed first (the reason
// stream-api/cross-package-drift.test.js exists). So each package carries a generated copy,
// and this check makes "the copy is the schema" a build fact rather than a hope.
//
// The two functions are emitted as their own SOURCE TEXT (Function.prototype.toString), so
// the three packages run byte-identical resolvers — not three resolvers a parity test says
// agree, which would make the duplicate permanent.
//
// It lives at the repo root for the same reason check-orphans.mjs does: a tool inside a
// package is a tool shipped to production.
//
// It also emits the module manifests (config/modules.mjs) into the packages that read them —
// the settings keys derived from them are already inside INSTANCE_KEYS.
//
// It also emits the AI adapter (config/ai-adapter.mjs) into the two backends, and the doctor's
// list (config/doctor.mjs) into web, under the same gate. Each of those files imports nothing and
// exports one name, so its copy is its own TEXT with the export rewritten for the package's module
// system — one list, not two that agree. (The box runs the release's config/doctor.mjs itself.)
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MODULES } from "../config/modules.mjs";
import { SETUP_CORE, setupProblems } from "../config/setup-core.mjs";
import { INSTANCE_KEYS, INSTANCE_KEY_PATTERNS, instanceEntry, parseInstanceValue, resolveInstanceValue, checkBackupTarget, signinProviderId, runProviderCheck, normalizeCheckResult, describeCheck, parseBotBehavior, renderBotBehavior, messageVisibleSql } from "../config/instance-schema.mjs";

const REPO = resolve(fileURLToPath(import.meta.url), "../..");

// Per package: where the copy goes, its module syntax, and which names it exports. A name is
// exported only where another file in that package uses it — check-orphans fails an export
// nothing references, and an unused export would be one.
export const TARGETS = {
  "stream-api": {
    file: "stream-api/instanceSchema.generated.js",
    format: "cjs",
    exports: ["INSTANCE_KEYS", "MODULES", "instanceEntry", "parseInstanceValue", "resolveInstanceValue", "checkBackupTarget", "signinProviderId", "runProviderCheck", "normalizeCheckResult", "describeCheck", "parseBotBehavior", "messageVisibleSql"],
  },
  "stream-ingest": {
    file: "stream-ingest/lib/instanceSchema.generated.js",
    format: "esm",
    exports: ["INSTANCE_KEYS", "MODULES", "instanceEntry", "resolveInstanceValue", "runProviderCheck", "parseBotBehavior", "renderBotBehavior"],
  },
  web: {
    file: "web/app/lib/instanceSchema.generated.mjs",
    format: "esm",
    exports: ["INSTANCE_KEYS", "MODULES", "SETUP_CORE", "instanceEntry", "parseInstanceValue", "resolveInstanceValue", "checkBackupTarget", "signinProviderId", "runProviderCheck", "normalizeCheckResult", "describeCheck", "parseBotBehavior", "renderBotBehavior", "messageVisibleSql"],
  },
};

// The JSDoc types travel with the web copy so TypeScript reads typed entries out of a .mjs.
const TYPES = `/** @typedef {'string'|'list'|'origin'|'wsOrigin'|'url'|'serverName'|'matrixId'|'localpart'|'localpartTemplate'|'enum'|'secret'|'bool'|'number'|'aiRoute'|'aiTasks'|'aiConnections'|'memoryState'|'setupState'|'backupRepository'} InstanceKind */
/** @typedef {'web'|'stream-api'|'stream-ingest'} InstancePackage */
/**
 * @typedef {object} InstanceEntry
 * @property {string} key
 * @property {InstanceKind} kind
 * @property {null|string|string[]|boolean|number} default
 * @property {'public'|'server'} scope
 * @property {string} module
 * @property {boolean} secret
 * @property {'live'|'restart'} reload
 * @property {'install'|'instance'|'secret'} tier
 * @property {string[]} env
 * @property {InstancePackage[]} packages
 * @property {boolean} [required]
 * @property {string[]} [values]
 * @property {'serverName'} [items]
 * @property {string} [test]
 * @property {'ai'|'setup'|'rig'|'community'} [surface]
 * @property {'stream-api'} [writer]
 * @property {boolean} [nullable]
 * @property {boolean} [integer]
 * @property {number} [min]
 * @property {number} [max]
 * @property {number} [maxLength]
 * @property {boolean} [productDefault]
 * @property {boolean} [legacyOn]
 * @property {boolean} [hostRendered]
 * @property {string} [upstreamId]
 * @property {boolean} [settable]
 * @property {boolean} [permanent]
 * @property {string} label
 * @property {string} description
 */
/**
 * @typedef {object} InstanceResolution
 * @property {any} value
 * @property {'env'|'database'|'default'|'unset'} source
 * @property {string|null} envName
 * @property {string|null} error
 */
/**
 * @typedef {object} BotBehavior
 * @property {string} persona
 * @property {string[]} avoid
 * @property {{ text: string, tag: 'schedule'|'rules'|'links'|'jokes'|'other' }[]} facts
 * @property {{ replyLength: 'short'|'medium', swearing: 'allow'|'avoid', emoji: 'allow'|'avoid' }} settings
 */
/**
 * @typedef {object} CheckResult
 * @property {boolean} ok
 * @property {string} code
 * @property {number} [status]
 * @property {number} [count]
 * @property {'live'|'test'|'sandbox'} [mode]
 * @property {string[]} [missing]
 */
`;

const FN_TYPES = {
  instanceEntry: "/**\n * @param {unknown} key\n * @returns {InstanceEntry | null}\n */\n",
  parseInstanceValue:
    "/**\n * @param {InstanceEntry} entry\n * @param {unknown} raw\n * @returns {{ ok: true, value: any } | { ok: false, error: string }}\n */\n",
  resolveInstanceValue:
    "/**\n * @param {InstanceEntry} entry\n * @param {Record<string, string|undefined>|null|undefined} env\n * @param {Record<string, unknown>|null|undefined} db\n * @returns {InstanceResolution}\n */\n",
  runProviderCheck:
    "/**\n * @param {string} test\n * @param {(key: string) => any} get\n * @param {typeof fetch} fetchImpl\n * @returns {Promise<CheckResult | null>}\n */\n",
  normalizeCheckResult: "/**\n * @param {unknown} r\n * @returns {CheckResult}\n */\n",
  describeCheck: "/**\n * @param {CheckResult} r\n * @returns {string}\n */\n",
  parseBotBehavior:
    "/**\n * @param {unknown} text\n * @returns {{ ok: true, value: BotBehavior } | { ok: false, error: string }}\n */\n",
  renderBotBehavior:
    "/**\n * @param {BotBehavior} behavior\n * @param {number} [cap]\n * @returns {{ block: string, used: number, cap: number, omitted: number[] }}\n */\n",
  messageVisibleSql: "/**\n * @param {string} alias\n * @returns {string}\n */\n",
  signinProviderId: "/**\n * @param {string} slot\n * @param {unknown} [issuer]\n * @returns {string | null}\n */\n",
  checkBackupTarget:
    "/**\n * @param {unknown} target\n * @param {unknown} repository\n * @returns {{ ok: true, host: string|null } | { ok: false, error: string }}\n */\n",
};

export function render(pkg) {
  const t = TARGETS[pkg];
  if (!t) throw new Error(`unknown package ${pkg}`);
  const typed = pkg === "web";
  const out = [];
  out.push(
    "// GENERATED by tools/gen-instance-schema.mjs from config/instance-schema.mjs — DO NOT EDIT.",
    "// Edit the schema there and run `node tools/gen-instance-schema.mjs`; this package's",
    "// `check:instance-schema` (part of check:all) fails when this copy drifts.",
  );
  if (t.format === "cjs") out.push("'use strict';");
  out.push("");
  if (typed) out.push(TYPES);
  if (typed) out.push("/** @type {InstanceEntry[]} */");
  out.push(`const INSTANCE_KEYS = ${JSON.stringify(INSTANCE_KEYS, null, 2)};`, "");
  if (typed) out.push("/** @type {InstanceEntry[]} */");
  out.push(`const INSTANCE_KEY_PATTERNS = ${JSON.stringify(INSTANCE_KEY_PATTERNS, null, 2)};`, "");
  // The module manifests (config/modules.mjs) travel only to a package that reads them.
  if (t.exports.includes("MODULES")) out.push(`const MODULES = ${JSON.stringify(MODULES, null, 2)};`, "");
  // The setup pages' lists for the product's non-module parts (config/setup-core.mjs) — web only.
  if (t.exports.includes("SETUP_CORE")) out.push(`const SETUP_CORE = ${JSON.stringify(SETUP_CORE, null, 2)};`, "");
  // Emit only what this package uses (an unused emitted function is a lint error there).
  // parseInstanceValue always travels: resolveInstanceValue calls it.
  const ALL = [instanceEntry, parseInstanceValue, resolveInstanceValue, checkBackupTarget, signinProviderId, runProviderCheck, normalizeCheckResult, describeCheck, parseBotBehavior, renderBotBehavior, messageVisibleSql];
  for (const fn of ALL.filter((f) => f === parseInstanceValue || t.exports.includes(f.name))) {
    if (typed) out.push(FN_TYPES[fn.name].trimEnd());
    // stream-api's copy is called from outside the package, which its orphan gate cannot see.
    if (!typed && fn === checkBackupTarget) {
      out.push("// @parked its consumer lives outside this package: install/backup/target.cjs runs this copy inside the stream-api image (the box reads its backup target with it)");
    }
    if (!typed && fn === signinProviderId) {
      out.push("// @parked its consumer lives outside this package: install/matrix/signin.cjs runs this copy inside the stream-api image (the box renders the sign-in providers with it)");
    }
    out.push(fn.toString(), "");
  }
  out.push(
    t.format === "cjs"
      ? `module.exports = { ${t.exports.join(", ")} };`
      : `export { ${t.exports.join(", ")} };`,
    "",
  );
  return out.join("\n");
}

// Text copies: one source file each (imports nothing, exports exactly `export const <NAME> = …`).
export const COPIES = [
  { source: "config/ai-adapter.mjs", name: "AI_ADAPTER", noun: "adapter", targets: {
    "stream-api": { file: "stream-api/aiAdapter.generated.js", format: "cjs" },
    "stream-ingest": { file: "stream-ingest/lib/aiAdapter.generated.js", format: "esm" },
  } },
  { source: "config/doctor.mjs", name: "DOCTOR", noun: "list", targets: {
    web: { file: "web/app/lib/doctor.generated.mjs", format: "esm" },
  } },
  // The public id (a person's per-platform pseudonym on every public surface): stream-api makes
  // it for the chat socket, web makes and reads it for the history, the card and mod lookups.
  { source: "config/public-id.mjs", name: "PUBLIC_ID", noun: "public id", targets: {
    "stream-api": { file: "stream-api/publicId.generated.js", format: "cjs" },
    web: { file: "web/app/lib/publicId.generated.mjs", format: "esm" },
  } },
  // The YouTube classifier: stream-ingest's live lookup and web's community slot read YouTube's
  // pages with ONE reading (a scheduled page is never live). (A target's `parked` would be why a
  // copy has no importer yet — carried as the @parked tag above its export; none is parked now.)
  { source: "config/youtube-live.mjs", name: "YOUTUBE_LIVE", noun: "classifier", targets: {
    "stream-ingest": { file: "stream-ingest/lib/youtubeLive.generated.js", format: "esm" },
    web: { file: "web/app/lib/youtubeLive.generated.mjs", format: "esm" },
  } },
  // A canonical's moderation standing: web's Allow check and stream-api's chat door and merge read
  // "is this person banned?" from ONE fragment.
  { source: "config/canonical-standing.mjs", name: "CANONICAL_STANDING", noun: "standing rule", targets: {
    "stream-api": { file: "stream-api/canonicalStanding.generated.js", format: "cjs" },
    web: { file: "web/app/lib/canonicalStanding.generated.mjs", format: "esm" },
  } },
  // Where an outbound connection a setting chose may go: the backup container imports the release's
  // config/address-rule.mjs itself; stream-api's webhook output and web's push sender read their copies.
  { source: "config/address-rule.mjs", name: "ADDRESS_RULE", noun: "address rule", targets: {
    "stream-api": { file: "stream-api/addressRule.generated.js", format: "cjs" },
    web: { file: "web/app/lib/addressRule.generated.mjs", format: "esm" },
  } },
  // Which GIF addresses a chat line may carry: stream-ingest's Twitch reader and stream-api's chat
  // routes where a GIF enters, web's chat row where it is drawn.
  { source: "config/gif-address.mjs", name: "GIF_ADDRESS", noun: "rule", targets: {
    "stream-ingest": { file: "stream-ingest/lib/gifAddress.generated.js", format: "esm" },
    "stream-api": { file: "stream-api/gifAddress.generated.js", format: "cjs" },
    web: { file: "web/app/lib/gifAddress.generated.mjs", format: "esm" },
  } },
  // A Patreon member or user id where it must not be kept in the clear: an erased person's kept lines
  // (stream-api) and every log line about a member (stream-api and web) — one keyed derivation.
  { source: "config/patreon-ids.mjs", name: "PATREON_IDS", noun: "derivation", targets: {
    "stream-api": { file: "stream-api/patreonIds.generated.js", format: "cjs" },
    web: { file: "web/app/lib/patreonIds.generated.mjs", format: "esm" },
  } },
  // "This account is being deleted right now": stream-api's Patreon resolve, hold and erase, and web's
  // Link Patreon and membership writes ask ONE predicate.
  { source: "config/deletion-in-progress.mjs", name: "DELETION_IN_PROGRESS", noun: "predicate", targets: {
    "stream-api": { file: "stream-api/deletionInProgress.generated.js", format: "cjs" },
    web: { file: "web/app/lib/deletionInProgress.generated.mjs", format: "esm" },
  } },
  // A money credit's body with a deleted (or being-deleted) person taken off it (task 108): web's erase
  // of the credits still owed and its sends, and stream-api's /chat/event, apply ONE rule.
  { source: "config/erased-payer.mjs", name: "ERASED_PAYER", noun: "rule", targets: {
    "stream-api": { file: "stream-api/erasedPayer.generated.js", format: "cjs" },
    web: { file: "web/app/lib/erasedPayer.generated.mjs", format: "esm" },
  } },
  // A sticker's total points (task 113): stream-api's boost delivery and web's release of a refused
  // boost store ONE sum of the boosts that stand.
  { source: "config/sticker-total.mjs", name: "STICKER_TOTAL", noun: "rule", targets: {
    "stream-api": { file: "stream-api/stickerTotal.generated.js", format: "cjs" },
    web: { file: "web/app/lib/stickerTotal.generated.mjs", format: "esm" },
  } },
  // The money journal (task 79): stream-api's and web's money ingresses keep what arrives while an
  // update has the front door closed, and replay it after, in ONE line format both can read.
  { source: "config/money-journal.mjs", name: "MONEY_JOURNAL", noun: "journal", targets: {
    "stream-api": { file: "stream-api/moneyJournal.generated.js", format: "cjs" },
    web: { file: "web/app/lib/moneyJournal.generated.mjs", format: "esm" },
  } },
  // The per-platform liveness vocabulary: stream-ingest owns the states, stream-api relays them and
  // web shows them, all in the same words.
  { source: "config/platform-liveness.mjs", name: "PLATFORM_LIVENESS", noun: "vocabulary", targets: {
    "stream-ingest": { file: "stream-ingest/lib/platformLiveness.generated.js", format: "esm" },
    "stream-api": { file: "stream-api/platformLiveness.generated.js", format: "cjs" },
    web: { file: "web/app/lib/platformLiveness.generated.mjs", format: "esm" },
  } },
  // The stream clock: the live delay figures, each platform's recording start figure, and the
  // lookups between a moment and a recording's position. stream-api's sweep and subtitles and web's
  // past streams and captions read ONE set of figures.
  { source: "config/stream-clock.mjs", name: "STREAM_CLOCK", noun: "clock", targets: {
    "stream-api": { file: "stream-api/streamClock.generated.js", format: "cjs" },
    web: { file: "web/app/lib/streamClock.generated.mjs", format: "esm" },
  } },
  // A transcript's passage (a speaker's lines that follow each other): web's past-stream subtitles
  // show one as a block, stream-api's after-stream reading text edits one at a time. ONE rule.
  { source: "config/passage.mjs", name: "PASSAGE", noun: "rule", targets: {
    "stream-api": { file: "stream-api/passage.generated.js", format: "cjs" },
    web: { file: "web/app/lib/passage.generated.mjs", format: "esm" },
  } },
  // The subtitles' languages: stream-api translates into them and web offers them, from ONE menu.
  { source: "config/caption-languages.mjs", name: "CAPTION_LANGUAGES", noun: "menu", targets: {
    "stream-api": { file: "stream-api/captionLanguages.generated.js", format: "cjs" },
    web: { file: "web/app/lib/captionLanguages.generated.mjs", format: "esm" },
  } },
];
// The AI adapter's copies — the two backends only (web makes no model calls).
export const ADAPTER_TARGETS = COPIES[0].targets;

/** A copy's text: `copy` is an entry of COPIES (default: the AI adapter); `source` its text. */
export function renderCopy(pkg, copy = COPIES[0], source = readFileSync(join(REPO, copy.source), "utf8")) {
  const t = copy.targets[pkg];
  if (!t) throw new Error(`no ${copy.source} copy for ${pkg}`);
  if (/^\s*import\b/m.test(source)) throw new Error(`${copy.source} must import nothing — its text is copied into another package`);
  const exports = source.match(/^export\b.*$/gm) || [];
  if (exports.length !== 1 || !exports[0].startsWith(`export const ${copy.name} = `)) {
    throw new Error(`${copy.source} must export exactly one name, \`export const ${copy.name} = …\``);
  }
  const body = source.replace(`export const ${copy.name} = `, `const ${copy.name} = `);
  return [
    `// GENERATED by tools/gen-instance-schema.mjs from ${copy.source} — DO NOT EDIT.`,
    `// Edit the ${copy.noun} there and run \`node tools/gen-instance-schema.mjs\`; this package's`,
    "// `check:instance-schema` (part of check:all) fails when this copy drifts.",
    ...(t.format === "cjs" ? ["'use strict';"] : []),
    "",
    body.trimEnd(),
    "",
    ...(t.parked ? [`// @parked ${t.parked}`] : []),
    t.format === "cjs" ? `module.exports = { ${copy.name} };` : `export { ${copy.name} };`,
    "",
  ].join("\n");
}
/** The AI adapter's copy (kept for its tests). */
export function renderAdapter(pkg, source) {
  return renderCopy(pkg, COPIES[0], source);
}

/** True when `have` (a copy's current text, or null if missing) is exactly what the schema generates. */
export function isCurrent(pkg, have) {
  return have === render(pkg);
}

/** The setup lists' shape check (config/setup-core.mjs), run by both modes: a bad step fails
 *  check:instance-schema in every package, and is never written into a copy. */
function setupGate(modules, core) {
  const problems = setupProblems({ modules, core, keys: INSTANCE_KEYS });
  for (const p of problems) console.error(`check-instance-schema: setup — ${p}`);
  return problems.length === 0;
}

/** `modules` / `core` default to the real lists; the gate's own test passes broken ones. */
export function main(argv, { modules = MODULES, core = SETUP_CORE } = {}) {
  if (!setupGate(modules, core)) return 1;
  const check = argv.indexOf("--check");
  if (check >= 0) {
    const pkg = argv[check + 1];
    if (!TARGETS[pkg]) {
      console.error(`gen-instance-schema: --check needs a package (${Object.keys(TARGETS).join(", ")})`);
      return 2;
    }
    const path = join(REPO, TARGETS[pkg].file);
    let have = null;
    try { have = readFileSync(path, "utf8"); } catch { /* reported below */ }
    if (!isCurrent(pkg, have)) {
      console.error(
        `check-instance-schema (${pkg}): ${TARGETS[pkg].file} ${have === null ? "is missing" : "has drifted from config/instance-schema.mjs"}.\n` +
          "  Regenerate: node tools/gen-instance-schema.mjs   (never hand-edit the generated copy)",
      );
      return 1;
    }
    const copied = [];
    for (const copy of COPIES.filter((c) => c.targets[pkg])) {
      const file = copy.targets[pkg].file;
      let have2 = null;
      try { have2 = readFileSync(join(REPO, file), "utf8"); } catch { /* reported below */ }
      if (have2 !== renderCopy(pkg, copy)) {
        console.error(
          `check-instance-schema (${pkg}): ${file} ${have2 === null ? "is missing" : `has drifted from ${copy.source}`}.\n` +
            "  Regenerate: node tools/gen-instance-schema.mjs   (never hand-edit the generated copy)",
        );
        return 1;
      }
      copied.push(`; ${file} matches ${copy.source}`);
    }
    console.log(`check-instance-schema (${pkg}): ok — ${INSTANCE_KEYS.length} keys, ${TARGETS[pkg].file} matches the schema${copied.join("")}`);
    return 0;
  }
  for (const pkg of Object.keys(TARGETS)) {
    writeFileSync(join(REPO, TARGETS[pkg].file), render(pkg));
    console.log(`wrote ${TARGETS[pkg].file}`);
  }
  for (const copy of COPIES) {
    for (const pkg of Object.keys(copy.targets)) {
      writeFileSync(join(REPO, copy.targets[pkg].file), renderCopy(pkg, copy));
      console.log(`wrote ${copy.targets[pkg].file}`);
    }
  }
  // The operator's restart-settings list (install/restart-settings.tsv + its section of
  // docs/public/operate.md) is derived from the same schema, and install/restart-settings.test.mjs
  // fails when it drifts — so one command keeps every generated copy current, not two to remember.
  const list = spawnSync(process.execPath, [join(REPO, "install/restart-settings.mjs"), "--write"], { stdio: "inherit" });
  if (list.status !== 0) {
    console.error("gen-instance-schema: install/restart-settings.mjs --write failed (see above)");
    return list.status ?? 1;
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
