#!/usr/bin/env node
// The environment-name gate: every environment name a package's code reads is one an install can set,
// or is on the short list below with why not. Without it a value only the maintainers' own server
// can hold grows in unseen.
//
// A name passes when it is
//   (a) in the settings schema's `env` (config/instance-schema.mjs): set in the Admin Panel or by
//       the installer;
//   (b) given to this package's service by install/compose.yaml, or a name in install/.env.example;
//   (c) in NOT_SETTINGS below.
//
// Reads it sees, comments stripped: `process.env.X`, `process.env['X']`, `env.X` (the parameter that
// stands for it), names destructured from `process.env`. A computed read (`process.env[name]`) has
// no name to check, so it fails unless its file is in COMPUTED. An entry of either list that nothing
// reads any more fails too, in every package, so the lists cannot rot.
//
// Out of scope: tests (`*.test.*`, `testlib/`), the owner folders (`owner/`, `(owner)/`: an install's
// plugin has its own knobs), `scripts/` (a maintainer runs them by hand), `node_modules`, `.next`.
//
// Usage: node tools/check-env-names.mjs <package>

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { INSTANCE_KEYS } from "../config/instance-schema.mjs";
import { stripComments } from "../web/app/lib/sourceText.mjs";
import { REPO, listFiles } from "./check-owner-seam.mjs";

const PACKAGES = ["web", "stream-api", "stream-ingest"];

/** Names that are deliberately not settings: name → why. */
export const NOT_SETTINGS = {
  // Tuning: the default is right for an install; the name is an override for tests and a bad night.
  CLIENT_ERROR_ALARM_BURST: "tuning: browser errors before an alert",
  DB_CONNECT_TIMEOUT_MS: "tuning: database timeout",
  DB_POOL_MAX: "tuning: database connections",
  DB_STATEMENT_TIMEOUT_MS: "tuning: database timeout",
  ELEVENLABS_OUTPUT_FORMAT: "tuning: the speech audio's format",
  INGEST_CHAT_ALARM_AFTER: "tuning: failed chat lines before an alert",
  INGEST_DELIVERY_CONCURRENCY: "tuning: chat queue",
  INGEST_DELIVERY_MAX: "tuning: chat queue",
  INGEST_ENRICH_CONCURRENCY: "tuning: chat queue",
  INGEST_ENRICH_MAX: "tuning: chat queue",
  INGEST_SHED_AT: "tuning: chat queue",
  KICK_REFRESH_RETRY_MS: "tuning: wait before a refused token refresh is tried again",
  KICK_STALE_MS: "tuning: quiet time before the chat reader reconnects",
  MAX_WS_CLIENTS: "tuning: socket limit",
  MAX_WS_PER_ADDRESS: "tuning: socket limit",
  OPS_NOTIFY_COOLDOWN_MS: "tuning: time between two pushes of one alert",
  OPS_NOTIFY_TIMEOUT_MS: "tuning: push timeout",
  SHUTDOWN_GRACE_MS: "tuning: how long a stopping service finishes its work",
  STREAMPLACE_STALE_MS: "tuning: quiet time before the chat reader reconnects",
  TTS_MAX_TURN_MS: "tuning: longest spoken turn",
  VIEWER_IDLE_POLL_MS: "tuning: viewer poll interval while offline",
  VIEWER_POLL_MS: "tuning: viewer poll interval while live",
  WS_LOCAL_RESERVE: "tuning: socket limit",
  WS_MAX_BUFFERED: "tuning: socket limit",
  WS_MAX_PAYLOAD: "tuning: socket limit",
  YOUTUBE_API_POLL_MS: "tuning: chat poll interval",
  YOUTUBE_ID_BACKFILL_MS: "tuning: chat id lookup interval",
  // Where things are, on the machine the service runs on: the bundle's defaults are its own layout.
  BB_REQUESTS_DIR: "the host's request folder; the bundle mounts it at the default",
  BB_RESULTS_DIR: "the host's answer folder; the bundle mounts it at the default",
  COMMUNITY_RUN_DIR: "a host install's own runner folder; the bundle asks the host instead",
  FFMPEG_PATH: "where ffmpeg is, when it is not on the search path",
  INGEST_HEALTH_PORT: "the health port; the bundle's healthcheck reads the default",
  PATH: "the system's search path",
  STREAM_API_WS_URL: "the chat socket's address; derived from STREAM_API_URL",
  STREAM_WS_URL: "the chat socket's address; derived from STREAM_API_URL",
  STREAMPLACE_HOST_SUFFIX: "the stream.place hosts video may come from; the default is stream.place's own",
  TWITCH_TOKEN_STATE_PATH: "where the older hand-set bot sign-in's renewals are kept",
  // The audio satellite is a program of its own, configured on the machine it runs on.
  SATELLITE_ALLOW: "the satellite program's own",
  SATELLITE_HEARTBEAT_MS: "the satellite program's own",
  SATELLITE_MAX_PLAY_MS: "the satellite program's own",
  SATELLITE_PLAY_CMD: "the satellite program's own",
  SATELLITE_PORT: "the satellite program's own",
  // Set by the runtime or the build, or for a test.
  ENABLE_COMMANDS: "test switch: 0 = no chat commands",
  INSTALL_VALUES: "written by the site itself when it starts",
  NEXT_PUBLIC_DEBUG_FLAGS: "build switch: the diagnostics in a production build",
  NEXT_RUNTIME: "set by Next itself",
  NEXTAUTH_URL: "next-auth's older name for AUTH_URL; read so that one set by hand is kept",
  POLLER_ENABLED: "test switch: 0 = no viewer poll",
  TEST_NO_OWNER: "test switch: the test loader renders without the owner's plugin",
  YOUTUBE_VIDEO_ID: "test switch: read this video's chat",
  YT_INNERTUBE_VIEWERS: "bad-night switch: 0 = viewer counts from the YouTube API only",
  // Old names, read once to carry their values into a setting.
  KICK_SUB_USD: "carried into money.countsAs",
  KICK_USD_PER_KICK: "carried into money.countsAs",
  YOUTUBE_MEMBERSHIP_TIERS: "carried into money.countsAs",
  YOUTUBE_MEMBERSHIP_USD: "carried into money.countsAs",
  // Older session secrets, valid beside AUTH_SECRET while one is replaced.
  AUTH_SECRET_1: "an older session secret during a replacement, set by hand",
  AUTH_SECRET_2: "an older session secret during a replacement, set by hand",
  AUTH_SECRET_3: "an older session secret during a replacement, set by hand",
  // Gaps: an install cannot set these yet, and works without them.
  MATRIX_READER_USER_ID: "the forum reader's id when it is not the bundle's own; derived beside MATRIX_READER_TOKEN",
  PLATFORMS: "narrows the chat readers; the platforms' own settings already choose them",
  SOUNDS_ENABLED: "gap: paid sound clips; an install has no way to add a clip",
  // The bot's Twitch account is connected in the Admin Panel; a pair set by hand works until one is.
  TWITCH_BOT_USERNAME: "an older bot sign-in set by hand, unused once an account is connected in the Admin Panel",
  TWITCH_OAUTH_TOKEN: "an older bot sign-in set by hand, unused once an account is connected in the Admin Panel",
  TWITCH_REFRESH_TOKEN: "an older bot sign-in set by hand, unused once an account is connected in the Admin Panel",
  YOUTUBE_CHAT_MODE: "gap: what each mode costs in YouTube allowance is not settled",
  YOUTUBE_READ_MODE: "gap: what each mode costs in YouTube allowance is not settled",
};

/** Files that read the environment by a computed name: path → what bounds the names. */
export const COMPUTED = {
  "stream-api/aiAdapter.generated.js": "a model slot's own pins, declared with the slot",
  "stream-ingest/lib/aiAdapter.generated.js": "a model slot's own pins, declared with the slot",
  "stream-api/instanceSchema.generated.js": "the settings layer: the schema's names",
  "stream-ingest/lib/instanceSchema.generated.js": "the settings layer: the schema's names",
  "web/app/lib/instanceSchema.generated.mjs": "the settings layer: the schema's names",
  "stream-api/economics.js": "the four old price names, listed above",
  "stream-api/index.js": "loads the .env file into the environment",
};

const inScope = (path) => !/\.test\.|\/(testlib|owner|\(owner\)|scripts|node_modules|\.next)\//.test(path);

/** The names a source reads, and whether it reads any by a computed name.
 *  @param {string} text */
export function envReads(text) {
  const src = stripComments(text);
  const names = new Set();
  // `env` as a value of its own (process.env, or the parameter that stands for it), never `x.env`.
  const ENV = String.raw`(?:\bprocess\s*\??\.\s*env|(?<![\w$.])env)`;
  for (const m of src.matchAll(new RegExp(String.raw`${ENV}\s*\??\.\s*([A-Z][A-Z0-9_]*)\b`, "g"))) names.add(m[1]);
  let computed = false;
  for (const m of src.matchAll(new RegExp(String.raw`${ENV}\s*(?:\?\.)?\[\s*(?:(['"\x60])([A-Z][A-Z0-9_]*)\1\s*\])?`, "g"))) {
    if (m[2]) names.add(m[2]); else computed = true;
  }
  for (const m of src.matchAll(/\{([^{}]*)\}\s*=\s*process\s*\.\s*env\b(?!\s*[.[?])/g)) {
    for (const part of m[1].split(",")) {
      const name = part.trim().match(/^([A-Za-z_$][\w$]*)/)?.[1];
      if (name) names.add(name); else if (part.trim()) computed = true;
    }
  }
  return { names: [...names].sort(), computed };
}

/** The environment keys install/compose.yaml gives a service, the shared blocks it merges included.
 *  @param {string} yaml @param {string} service */
export function serviceEnv(yaml, service) {
  const block = (start) => {
    const lines = yaml.split("\n");
    const at = lines.findIndex((l) => l.startsWith(start));
    if (at < 0) return "";
    const depth = start.search(/\S/);
    const end = lines.findIndex((l, i) => i > at && l.trim() && !l.trim().startsWith("#") && l.search(/\S/) <= depth);
    return lines.slice(at + 1, end < 0 ? undefined : end).join("\n");
  };
  const own = block(`  ${service}:`);
  const merged = [...own.matchAll(/<<: \*([\w-]+)/g)].map((m) => block(`x-${m[1]}:`));
  return [own, ...merged].flatMap((b) => [...b.matchAll(/^\s+([A-Z][A-Z0-9_]*):/gm)].map((m) => m[1]));
}

/**
 * @param {{ pkg: string, files: Record<string, { path: string, text: string }[]>, passed: Set<string>,
 *   notSettings?: Record<string, string>, computed?: Record<string, string> }} o
 *   files: every package's (the lists are held to all three); passed: what an install can set for `pkg`.
 * @returns {string[]} the problems, one sentence each
 */
export function checkEnvNames({ pkg, files, passed, notSettings = NOT_SETTINGS, computed = COMPUTED }) {
  const problems = [];
  const readAnywhere = new Set();
  const computedAnywhere = new Set();
  for (const [p, list] of Object.entries(files)) {
    for (const { path, text } of list) {
      if (!inScope(path)) continue;
      const reads = envReads(text);
      for (const n of reads.names) {
        readAnywhere.add(n);
        if (p === pkg && !passed.has(n) && !Object.hasOwn(notSettings, n)) problems.push(`${path} reads ${n}, which no install can set`);
      }
      if (!reads.computed) continue;
      computedAnywhere.add(path);
      if (p === pkg && !Object.hasOwn(computed, path)) problems.push(`${path} reads the environment by a computed name`);
    }
  }
  for (const n of Object.keys(notSettings)) if (!readAnywhere.has(n)) problems.push(`NOT_SETTINGS lists ${n}, which nothing reads`);
  for (const f of Object.keys(computed)) if (!computedAnywhere.has(f)) problems.push(`COMPUTED lists ${f}, which reads no computed name`);
  return problems;
}

/** What an install can set for a package: the schema's names, its service's, the installer's file's. */
export function passedNames(pkg) {
  const own = serviceEnv(readFileSync(join(REPO, "install", "compose.yaml"), "utf8"), pkg);
  const example = [...readFileSync(join(REPO, "install", ".env.example"), "utf8").matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);
  if (own.length < 3 || example.length < 40) throw new Error(`read ${own.length} names for ${pkg} from compose.yaml and ${example.length} from .env.example: the scan went blind`);
  return new Set([...INSTANCE_KEYS.flatMap((e) => e.env), ...own, ...example]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pkg = process.argv[2];
  if (!PACKAGES.includes(pkg)) {
    console.error(`usage: node tools/check-env-names.mjs <${PACKAGES.join(" | ")}>`);
    process.exit(2);
  }
  const files = Object.fromEntries(PACKAGES.map((p) => [p, listFiles(p)]));
  const read = files[pkg].filter((f) => inScope(f.path)).length;
  if (read < 20) { console.error(`check-env-names: read only ${read} files of ${pkg}`); process.exit(1); }
  const problems = checkEnvNames({ pkg, files, passed: passedNames(pkg) });
  if (problems.length) {
    console.error(`check-env-names (${pkg}):\n${problems.map((p) => `  ${p}`).join("\n")}`);
    console.error("Make it a setting (config/instance-schema.mjs), pass it in install/compose.yaml, or list it in tools/check-env-names.mjs with why.");
    process.exit(1);
  }
  console.log(`check-env-names: ${pkg} — ${read} files, every name settable or listed`);
}
