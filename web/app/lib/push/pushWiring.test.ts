// The notifications' wiring, read from the source: the route refuses a cross-site POST and a
// signed-out caller before it reads the body, and takes the account and session from the session;
// the poll starts with the process; the Doctor carries the push facts; the sender's last hop is the
// guarded transport; only the push files write the push tables; the payload names no person's id.
// Run: node --test app/lib/push/pushWiring.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "../testSource.ts";

function at(src: string, needle: string): number {
  const i = src.indexOf(needle);
  assert.ok(i >= 0, `not found: ${needle}`);
  return i;
}
/** The file with comments stripped, after proving the read reached its LAST line. */
function read(rel: string): string {
  const raw = readFileSync(join(process.cwd(), rel), "utf8");
  const last = raw.trimEnd().split("\n").pop()!.trim();
  const src = stripComments(raw);
  assert.ok(src.trimEnd().endsWith(last), `${rel}: the read lost the end of the file (vacuity anchor)`);
  return src;
}

test("the route: same-origin, then signed in, then the body; who and which sign-in come from the session", () => {
  // The order itself is run in pushRoute.test.ts; here: the route hands the real pieces to it.
  const src = read("app/api/push/route.ts");
  const who = src.slice(at(src, "async function who()"), at(src, "const handlers"));
  assert.match(who, /session\?\.user\?\.id/);
  assert.match(who, /\.sessionId/);
  assert.ok(!/body\.(matrixId|sessionId|userId)/.test(src), "never from the body");
  assert.match(src, /const handlers = createPushRoute\(\{ who, status: pushStatus, action: pushAction \}\);/);
  assert.match(src, /export async function GET\(\) \{\s*return handlers\.GET\(\);\s*\}/);
  assert.match(src, /export async function POST\(req: NextRequest\) \{\s*return handlers\.POST\(req\);\s*\}/);
  // A session that ended while an action resolved it is thrown on to the route, never read as
  // "no session" (that would hide the one "revoked" answer that wipes this device's store).
  const server = read("app/lib/push/pushServer.ts");
  assert.match(server, /const mySession = \(\) => getMatrixSession\(\)\.catch\(\(e: unknown\) => \{\s*if \(e instanceof RevokedSessionError \|\| e instanceof SignedOutSessionError\) throw e;\s*return null;\s*\}\);/);
  assert.ok(!/getMatrixSession\(\)\.catch\(\(\) => null\)/.test(server), "no session read swallows an ended session");
});

test("the poll starts with the process; the Doctor reads the push facts; the real sender's last hop is the guarded transport", () => {
  assert.match(read("instrumentation.ts"), /const \{ startPush \} = await import\("@\/app\/lib\/push\/pushServer"\);\s*startPush\(\);/);
  const facts = read("app/lib/doctor/doctorFacts.ts");
  assert.match(facts, /pushFacts\(\)\.catch\(\(\) => null\)\]\);/);
  assert.match(facts, /^\s+push,$/m);
  const server = read("app/lib/push/pushServer.ts");
  assert.match(server, /transport: createHttpsTransport\(\{ extraHosts \}\)/);
  assert.ok(!/\bfetch\(/.test(read("app/lib/push/pushSender.ts")), "the sender has no request of its own");
  const facts2 = server.slice(at(server, "export async function pushFacts"));
  assert.ok(!/\bkeys\.privateKey|endpoint[,}]/.test(facts2), "the Doctor's facts carry neither the key nor an endpoint");
});

test("only the push files write the push tables", () => {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (name === "node_modules" || name.startsWith(".")) continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.test\./.test(name)) files.push(p);
    }
  };
  walk(join(process.cwd(), "app"));
  assert.ok(files.length > 500 && files.some((f) => f.endsWith("pushSender.ts")), `the scan read web/app (${files.length} files)`);
  const writes = (re: RegExp) => files.filter((f) => re.test(stripComments(readFileSync(f, "utf8")))).map((f) => f.slice(process.cwd().length + 1)).sort();
  assert.deepEqual(writes(/(INSERT INTO|UPDATE|DELETE FROM) site\.push_(events|deliveries)/), ["app/lib/push/pushSender.ts"]);
  assert.deepEqual(writes(/(INSERT INTO|UPDATE|DELETE FROM) site\.push_subscriptions/),
    ["app/lib/accountDeletion.ts", "app/lib/push/pushDevices.ts", "app/lib/push/pushSender.ts"]);
  // Slice 3: the queue for own addresses has the one writer the browser queue has; the addresses
  // and the person's own row are the store's (and the sender's counts), and the erase's.
  assert.deepEqual(writes(/(INSERT INTO|UPDATE|DELETE FROM) site\.push_address_deliveries/), ["app/lib/push/pushSender.ts"]);
  assert.deepEqual(writes(/(INSERT INTO|UPDATE|DELETE FROM) site\.push_addresses/),
    ["app/lib/accountDeletion.ts", "app/lib/push/pushAddresses.ts", "app/lib/push/pushSender.ts"]);
  assert.deepEqual(writes(/(INSERT INTO|UPDATE|DELETE FROM) site\.push_person/), ["app/lib/accountDeletion.ts", "app/lib/push/pushAddresses.ts"]);
});

test("a notification's words are public facts only: no canonical id, no person's matrix id", () => {
  const sender = read("app/lib/push/pushSender.ts");
  const payloads = sender.slice(at(sender, "export function goLivePayload"), at(sender, "type Claimed"));
  assert.ok(!/canonical|matrix_?id|matrixId|created_by/i.test(payloads), "a payload builder reads an id");
  assert.match(payloads, /f\.streamer/);
  assert.match(payloads, /f\.title/);
});

test("slice 2's wiring: the gateway is the spec's path, POST only, capped; a pusher is set only from its own device, before the kinds are saved; a stop removes it first", () => {
  const route = read("app/%5Fmatrix/push/v1/notify/route.ts");
  assert.match(route, /export async function POST\(req: NextRequest\) \{\s*const r = await matrixGatewayCall\(await readBodyCapped\(req, MAX_BODY\)/);
  assert.ok(!/export (async )?function (GET|PUT|DELETE|PATCH)/.test(route), "POST only");
  const server = read("app/lib/push/pushServer.ts");
  assert.match(server, /const GATEWAY_PATH = "\/_matrix\/push\/v1\/notify";/);
  // The pusher's URL is the site's public address and nothing else (a private one would need
  // Synapse's global ip_range_whitelist).
  assert.match(server, /function gatewayUrl\(\): string \{\s*return `\$\{installValue\("site\.origin"\)\.replace\(\/\\\/\+\$\/, ""\)\}\$\{GATEWAY_PATH\}`;\s*\}/);
  const kinds = server.slice(at(server, `body.action === "kinds"`), at(server, `body.action === "ensure"`));
  assert.ok(at(kinds, "turn this on from that device itself") < at(kinds, "placePusher(row, session!)"));
  assert.ok(at(kinds, "placePusher(row, session!)") < at(kinds, "devices.setKinds(who.matrixId, body.id, asked, matrix)"));
  const stop = server.slice(at(server, `body.action === "stop"`), at(server, `body.action === "kinds"`));
  assert.ok(at(stop, "dropPusher(row") < at(stop, "devices.stop(who.matrixId"));
  assert.match(server, /linked: \(canonical\) => linkedMatrixIds\(canonical,/, "the report rule knows who a platform identity is");
  const sender = read("app/lib/push/pushSender.ts");
  const report = sender.slice(at(sender, "export function reportPayload"), at(sender, "type Claimed"));
  assert.ok(!/reason|reported|reporter|matrix/i.test(report.replace("reportPayload", "")), "a report's words name nothing about it");
  // The page's half starts on every route.
  assert.match(read("app/components/ServiceWorkerRegistrar.tsx"), /startPictureCache\(\);[\s\S]*startPushRoomBridge\(\);/);
});
