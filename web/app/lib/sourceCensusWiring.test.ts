// Source scans over the census wiring.
//
// Run: node --test app/lib/sourceCensusWiring.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { stripComments } from "./testSource.ts";

const here = dirname(fileURLToPath(import.meta.url));
const routePath = join(here, "..", "api", "stream", "status", "route.ts");
const storePath = join(here, "sourceCensusStore.ts");
const modRoutePath = join(here, "..", "api", "mod", "player-sources", "route.ts");

test("the status route resolves the live status before the census call, and never awaits the census", () => {
  // An unawaited fire-and-forget, not a try/catch-await, is what keeps a hung
  // flush from stranding this route's caller (a try/catch around an await
  // cannot save you from a query that never settles) — so this scan pins the
  // shape that matters: status resolved first, census call present but NOT awaited.
  const src = stripComments(readFileSync(routePath, "utf8"));
  assert.match(src, /const status = await getStreamStatus\(\);[\s\S]{0,200}?recordAndMaybeFlush\(/,
    "the live status must be resolved before the census call runs");
  assert.equal(/await\s+recordAndMaybeFlush\(/.test(src), false,
    "the census call must NOT be awaited — an await lets a hang strand this route's caller");
  assert.match(src, /recordAndMaybeFlush\([^;]*\)\s*\.catch\(/,
    "the census call must be fire-and-forget with its own .catch");
  // That the status answer is still returned is run, not scanned: app/api/stream/status/noStore.test.ts.
});

// "The empty-census early return happens BEFORE the flush gate" is run, not scanned:
// app/api/stream/status/censusStore.test.ts.

test("the double-write decision is delegated to the flush gate, which is finished in a finally around the INSERT", () => {
  // The gate's OWN behaviour (serialising two overlapping flushes, and the
  // deliberate stranded-hang trade) is proven by real execution in
  // sourceCensus.test.ts, not here — this only pins that the store actually
  // asks the gate rather than keeping its own loose state, and releases it
  // correctly around the query.
  const src = stripComments(readFileSync(storePath, "utf8"));
  assert.match(src, /if \(!flushGate\.beginIfDue\(now\)\) return;/,
    "the gate, not a local variable, must decide whether this call may flush");
  assert.match(src, /flushGate\.beginIfDue\(now\)[\s\S]{0,300}?await pool\.query/,
    "the gate's decision must be made before the INSERT is awaited");
  assert.match(src, /finally\s*\{\s*flushGate\.finish\(\);\s*\}/,
    "the gate must be released in a finally, so a rejected flush can still flush again later");
});

test("both query parameters are validated before they reach the map", () => {
  const src = stripComments(readFileSync(storePath, "utf8"));
  assert.match(src, /parseCensusSource\(/);
  assert.match(src, /parseTabId\(/);
  assert.match(src, /if \(source && tab\) recordSample\(/,
    "an unvalidated parameter must not become a map key");
});

test("the INSERT's column list and value array line up element-wise, including the deliberate folded <- c.none mapping", () => {
  // Swapping two entries in the value array would attribute every count to
  // the wrong source, permanently and silently, in the exact table used to
  // decide which source to cut — and it would leave every OTHER assertion in
  // this suite green. This parses both lists out of the actual source and
  // checks them position by position, rather than asserting a hardcoded
  // "known good" array that a swap could coincidentally still satisfy.
  const src = stripComments(readFileSync(storePath, "utf8"));
  const colMatch = src.match(/INSERT INTO site\.player_source_snapshots\s*\(([^)]+)\)/);
  const valMatch = src.match(/\[(c\.[a-z]+(?:,\s*c\.[a-z]+)*)\]/);
  if (!colMatch) throw new Error("must find the INSERT's column list in source");
  if (!valMatch) throw new Error("must find the parameterized value array in source");

  const columns = colMatch[1]!.split(",").map((s) => s.trim());
  const values = valMatch[1]!.split(",").map((s) => s.trim());
  assert.equal(columns.length, values.length,
    "the column list and the value array must have the same arity");

  columns.forEach((col, i) => {
    const expected = col === "folded" ? "c.none" : `c.${col}`;
    assert.equal(values[i], expected,
      col === "folded"
        ? "the folded column must be populated from c.none — the deliberate folded<->none vocabulary mapping — not c.folded"
        : `the ${col} column must be populated from c.${col} at the same position, not a value swapped from a neighboring column`);
  });
});

// What the poll asks — the bare URL with no source yet, else both parameters — is run, not
// scanned: statusPollUrl in app/lib/playerDelay.test.ts.

// What StreamView's poll reports (the source playing, "none" only while the player is off) is run
// in app/components/playerFold.render.test.ts.

test("every census source has its column: the INSERT writes it and the mod readout's history reads it", async () => {
  const { countSources } = await import("./sourceCensus.ts");
  const sources = Object.keys(countSources(new Map(), 0)).map((k) => (k === "none" ? "folded" : k));
  assert.ok(sources.includes("kick"), "vacuity: the Kick embed is a census source");
  const store = stripComments(readFileSync(storePath, "utf8"));
  const cols = store.match(/INSERT INTO site\.player_source_snapshots\s*\(([^)]+)\)/)?.[1]!.split(",").map((s) => s.trim()) ?? [];
  assert.deepEqual([...cols].sort(), [...sources].sort(), "the INSERT names every census source");
  const route = stripComments(readFileSync(modRoutePath, "utf8"));
  const sel = route.match(/SELECT recorded_at, ([^\n]+)\n/)?.[1]!.split(",").map((s) => s.trim()) ?? [];
  assert.deepEqual([...sel].sort(), [...sources].sort(), "the history SELECT reads every column");
  for (const s of sources.filter((x) => x !== "folded")) assert.match(route, new RegExp(`\\b${s}: r\\.${s}\\b`), `history maps ${s}`);
});

test("VACUITY ANCHOR: the scanned files were read to the END", () => {
  for (const [label, p] of [
    ["route", routePath], ["store", storePath], ["modRoute", modRoutePath],
  ] as const) {
    const raw = readFileSync(p, "utf8");
    assert.match(raw.trimEnd().slice(-40), /[}\);]\s*$/, `${label} was read truncated`);
  }
});
