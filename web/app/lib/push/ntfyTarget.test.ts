// A person's own push address (an ntfy topic URL) is untrusted input naming ANY host: its shape is
// narrow (https, port 443, a DNS name, exactly one topic segment), every answer of the name is judged
// by the shared address rule with publicOnly before a connection, the request goes to the judged
// address, a redirect is an answer and never followed, and one wall-clock deadline and an answer cap
// bound the exchange. The happy path reaches a local fake ntfy only through the transport's explicit
// test-only connection, which the product's wiring cannot set (the last test).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { ntfyAddress, ntfyToken, createNtfyTransport, ntfyMessage, NTFY_MAX_BYTES } from "./ntfyTarget.ts";
import { startFakeNtfy, type NtfyScript } from "../fixtures/fakeNtfy.ts";
import { stripComments } from "../sourceText.mjs";
/** A token in ntfy's tk_ form (29 characters after the prefix); deliberately plain, not a real one. */
const TOKEN = `tk_${"abcd".repeat(7)}e`;

const lookupOf = (answers: Record<string, string[]>) => async (h: string) => answers[h] ?? [];
const PUBLIC = { "ntfy.example.test": ["142.250.1.95"] };
const PAYLOAD = { title: "Casey's place", body: "Casey is live: News night", url: "/", tag: "golive-s1", icon: "/brand/icon-192.png" };
const send = (url = "https://ntfy.example.test/casey-alerts", token: string | null = null) =>
  ({ url, token, payload: PAYLOAD, origin: "https://site.test", urgent: true });

test("shape: an https ntfy topic address on 443 — a name and exactly one topic, nothing smuggled", () => {
  assert.deepEqual(ntfyAddress("https://ntfy.sh/casey-alerts_2"), { ok: true, url: "https://ntfy.sh/casey-alerts_2", host: "ntfy.sh", topic: "casey-alerts_2" });
  const url = (raw: string) => { const a = ntfyAddress(raw); return a.ok ? a.url : null; };
  assert.equal(url("ntfy.sh/casey"), "https://ntfy.sh/casey", "no scheme typed: https");
  assert.equal(url(" https://NTFY.example.org:443/Topic/ "), "https://ntfy.example.org/Topic");
  for (const bad of ["http://ntfy.sh/casey", "https://ntfy.sh:8443/casey", "https://u:p@ntfy.example.test/casey", "https://ntfy.sh/casey?auth=x", "https://ntfy.sh/casey#x",
    "https://ntfy.sh/", "https://ntfy.sh/a/b", `https://ntfy.sh/${"a".repeat(65)}`, "https://ntfy.sh/bad%20topic", "https://ntfy.sh/caséy",
    "https://142.250.1.95/casey", "https://[2a00:1450::1]/casey", "https://localhost/casey", "https://ntfy/casey", "ftp://ntfy.sh/casey",
    "", null, 7, `https://${"a".repeat(300)}.sh/x`]) {
    assert.equal(ntfyAddress(bad).ok, false, String(bad).slice(0, 60));
  }
});

test("an access token: empty = none, ntfy's tk_ form only, and a refusal never repeats it", () => {
  assert.deepEqual(ntfyToken(""), { ok: true, token: null });
  assert.deepEqual(ntfyToken(undefined), { ok: true, token: null });
  assert.deepEqual(ntfyToken(` ${TOKEN} `), { ok: true, token: TOKEN });
  for (const bad of ["secret-password", "tk_short", `tk_${"a".repeat(80)}`, "tk_abc def ghi jkl", 5]) {
    const r = ntfyToken(bad);
    assert.equal(r.ok, false);
    if (!r.ok && typeof bad === "string") assert.ok(!r.error.includes(bad), "the token is never echoed");
  }
});

test("the message: ntfy's JSON publish — topic, title, text, tap-to-open on the site, the site's icon — within ntfy's 4096 bytes", () => {
  const m = JSON.parse(ntfyMessage(send()).toString("utf8"));
  assert.deepEqual(m, { topic: "casey-alerts", title: "Casey's place", message: "Casey is live: News night", click: "https://site.test/", icon: "https://site.test/brand/icon-192.png", priority: 4 });
  const quiet = JSON.parse(ntfyMessage({ ...send(), urgent: false }).toString("utf8"));
  assert.equal(quiet.priority, 3);
  const big = ntfyMessage({ ...send(), payload: { ...PAYLOAD, title: "é".repeat(3000), body: "ü".repeat(5000) } });
  assert.ok(big.length <= NTFY_MAX_BYTES, `${big.length} bytes`);
  // A path that is not the site's own never becomes a click target.
  assert.equal(JSON.parse(ntfyMessage({ ...send(), payload: { ...PAYLOAD, url: "//evil.test/x" } }).toString("utf8")).click, "https://site.test/");
});

test("a private target is refused BEFORE any connection — even with a test connection present", async () => {
  const ntfy = await startFakeNtfy();
  try {
    for (const answers of [["10.0.0.4"], ["142.250.1.95", "192.168.1.1"], ["127.0.0.1"], ["169.254.169.254"], ["fd12:3456::1"], []]) {
      const t = createNtfyTransport({ lookup: lookupOf({ "ntfy.example.test": answers }), testServer: ntfy.testServer });
      const a = await t(send());
      assert.equal(a.status, 0, JSON.stringify(answers));
      assert.ok("final" in a && (answers.length === 0 ? !a.final : a.final), JSON.stringify(a));
    }
    // A stored address that no longer has the shape is refused with no lookup at all.
    let looked = 0;
    const t = createNtfyTransport({ lookup: async () => { looked++; return ["142.250.1.95"]; }, testServer: ntfy.testServer });
    assert.equal((await t(send("http://ntfy.example.test/x"))).status, 0);
    assert.equal(looked, 0);
    assert.equal(ntfy.received.length, 0, "nothing reached the server");
  } finally { await ntfy.close(); }
});

test("the happy path: exactly one POST, to /, with the token as a bearer and the JSON, the answer's status returned", async () => {
  const ntfy = await startFakeNtfy();
  try {
    const t = createNtfyTransport({ lookup: lookupOf(PUBLIC), testServer: ntfy.testServer });
    const a = await t(send("https://ntfy.example.test/casey-alerts", TOKEN));
    assert.deepEqual(a, { status: 200, retryAfter: null });
    assert.equal(ntfy.received.length, 1);
    const r = ntfy.received[0]!;
    assert.equal(r.method, "POST");
    assert.equal(r.path, "/");
    assert.equal(r.headers.host, "ntfy.example.test", "the name is kept for the Host header (and SNI)");
    assert.equal(r.headers.authorization, `Bearer ${TOKEN}`);
    assert.equal(r.headers["content-type"], "application/json");
    assert.equal(r.json?.topic, "casey-alerts");
    // Without a token: no Authorization header at all.
    await t(send());
    assert.equal(ntfy.received[1]!.headers.authorization, undefined);
  } finally { await ntfy.close(); }
});

test("a redirect is the answer, never followed; Retry-After is read", async () => {
  const ntfy = await startFakeNtfy((r): NtfyScript => (r.json?.topic === "moved" ? { status: 302, headers: { Location: "http://127.0.0.1:1/x" } } : { status: 429, headers: { "Retry-After": "30" } }));
  try {
    const t = createNtfyTransport({ lookup: lookupOf(PUBLIC), testServer: ntfy.testServer });
    assert.equal((await t(send("https://ntfy.example.test/moved"))).status, 302);
    assert.equal(ntfy.received.length, 1, "no second request");
    assert.deepEqual(await t(send()), { status: 429, retryAfter: 30 });
  } finally { await ntfy.close(); }
});

test("a server that trickles its answer is cut off at the wall-clock deadline", async () => {
  const server = createServer((sock) => {
    sock.on("error", () => {});
    sock.once("data", () => {
      const bytes = Buffer.from("HTTP/1.1 200 OK\r\nContent-Length: 100000\r\n\r\n");
      let i = 0;
      const t = setInterval(() => { if (i < bytes.length && !sock.destroyed) sock.write(bytes.subarray(i, ++i)); }, 20);
      sock.on("close", () => clearInterval(t));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    const { request } = await import("node:http");
    const t = createNtfyTransport({ lookup: lookupOf(PUBLIC), deadlineMs: 300, testServer: { host: "127.0.0.1", port, send: request } });
    const t0 = Date.now();
    const a = await t(send());
    const took = Date.now() - t0;
    assert.ok(took >= 280 && took < 900, `${took} ms`);
    assert.equal(a.status, 0);
  } finally { await new Promise<void>((r) => { server.close(() => r()); }); }
});

test("the test-only connection cannot be reached from the product: no instance setting, no wiring, only test files name it", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const app = join(here, "..", "..");
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (n === "node_modules" || n.startsWith(".")) continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx|mjs|js)$/.test(n) && !/\.test\.(ts|mjs)$/.test(n) && !p.includes(`${join("lib", "fixtures")}`)) files.push(p);
    }
  };
  walk(app);
  assert.ok(files.length > 200, `the scan read the app (${files.length} files)`);
  const naming = files.filter((f) => /\btestServer\b/.test(stripComments(readFileSync(f, "utf8"))));
  assert.deepEqual(naming.map((f) => f.slice(app.length + 1)), [join("lib", "push", "ntfyTarget.ts")], "only the transport itself names it");
  // The product's one construction passes nothing that could carry it.
  const server = stripComments(readFileSync(join(here, "pushServer.ts"), "utf8"));
  const calls = [...server.matchAll(/createNtfyTransport\(([^)]*)\)/g)].map((m) => m[1]!.trim());
  assert.deepEqual(calls, [""], "pushServer.ts constructs it with no options");
  const schema = readFileSync(join(here, "..", "instanceSchema.generated.mjs"), "utf8");
  assert.ok(!/testServer|ntfy\.test/i.test(schema), "no setting names it");
  // Anchor: the scanned server file was read to its end.
  assert.match(server, /export async function pushFacts\(/);
});
