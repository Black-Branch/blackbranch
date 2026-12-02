// The GIF route is a thin door onto relayGif (app/lib/gifRelay.ts, run in gifRelay.test.ts): the
// one `u` parameter, the platform fetch, its own gate, the site's origin — and nothing else that
// could pick a host, a type or a header. Source scan: the route imports through the @/ alias, which
// node --test cannot resolve.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "../../../../lib/testSource.ts";

const raw = readFileSync(join(import.meta.dirname, "route.ts"), "utf8");
const src = stripComments(raw);

test("the route hands the request to relayGif and nothing else", () => {
  assert.match(src, /const key = relayAddressKey\(req\);\s*return relayGif\(req\.nextUrl\.searchParams\.get\("u"\), \{\s*fetch: \(url, init\) => fetch\(url, init\),\s*acquire: \(\) => gifGate\.acquire\(\[key\]\),\s*origin: installValue\("site\.origin"\),\s*\}\);/);
  // The gate's limits live in relayGates.ts: run in fairness.test.ts and lib/relayFairness.test.ts.
  assert.match(src, /import \{ gifGate, relayAddressKey \} from "@\/app\/lib\/relayGates";/);
  assert.equal(src.match(/export async function /g)?.length, 1, "GET only");
  assert.doesNotMatch(src, /Response\(|headers\.set|redirect:/, "no response, header or redirect choice of its own");
});

test("END anchor: the route was read to its last line", () => {
  assert.match(raw, /origin: installValue\("site\.origin"\),\n {2}\}\);\n\}\n$/);
});
