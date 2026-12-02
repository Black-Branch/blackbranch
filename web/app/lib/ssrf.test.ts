// Unit tests for the SSRF helper's pure pieces. Run with:
//   node --test app/lib/ssrf.test.ts
// The private-host classifier and the cross-origin credential strip are pure; the deadline tests at
// the end drive the REAL transport against a local server (pinnedFetchForTest swaps only the
// address check, which correctly refuses 127.0.0.1).

import { test } from "node:test";
import assert from "node:assert/strict";
import { isPrivateHost, isPrivateIp, isPrivateUrl,stripCredentialsOnCrossOrigin, pinnedFetchForTest, FETCH_DEADLINE_MS } from "./ssrf.ts";
import { readJsonCapped } from "./boundedBody.ts";
import { trickleServer, within } from "./testTrickleServer.ts";

test("isPrivateHost catches loopback / RFC1918 / link-local / IPv6", () => {
  for (const h of ["localhost", "app.localhost", "127.0.0.1", "10.0.0.1", "192.168.1.1",
    "172.16.5.5", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1"]) {
    assert.equal(isPrivateHost(h), true, `${h} should be private`);
  }
});

// Security read S12: a DNS answer of `::` connects to this machine, and a NAT64 address
// (64:ff9b::/96, local-use 64:ff9b:1::/48) reaches any IPv4 address — the LAN included — on a
// network that translates. The unspecified address is private; NAT64, and every other IPv6 form
// that carries an IPv4 (mapped, compatible, 6to4), is judged as that IPv4 — the one address rule
// the webhook and push targets use. isPrivateIp judges what DNS answered.
test("isPrivateIp: the unspecified address is private; NAT64 and every embedded IPv4 is judged as that IPv4", () => {
  for (const ip of ["::", "0:0:0:0:0:0:0:0", "::0", "64:ff9b::a00:1", "64:ff9b::7f00:1", "64:FF9B::c0a8:101",
    "64:ff9b:1::a00:1", "2002:a00:1::1", "::1", "0:0:0:0:0:0:0:1", "::ffff:7f00:1", "::ffff:127.0.0.1", "::ffff:a00:1",
    "::127.0.0.1", "::a00:1", "fe80::1", "fc00::1", "fd12:3456::1", "127.0.0.1", [10, 1, 2, 3].join("."), "0.0.0.0", "not-an-ip"]) {
    assert.equal(isPrivateIp(ip), true, `${ip} should be private`);
  }
  for (const ip of ["2606:4700::1111", "2001:4860:4860::8888", "64:ff9b::808:808", "8.8.8.8", "::ffff:8.8.8.8"]) {
    assert.equal(isPrivateIp(ip), false, `${ip} should be public`);
  }
});

test("isPrivateHost: an IPv6 literal is judged as an address, brackets or not", () => {
  for (const h of ["[::]", "::", "[64:ff9b::a00:1]", "[::ffff:7f00:1]", "[::127.0.0.1]"]) {
    assert.equal(isPrivateHost(h), true, `${h} should be private`);
  }
  assert.equal(isPrivateHost("[2606:4700::1111]"), false);
});

// One judge for an address: a literal in the URL (isPrivateHost, which resolvePublic asks before
// it trusts a literal as its own address) and a DNS answer (isPrivateIp) must agree on every
// address, or one door lets through what the other refuses (multicast, benchmarking, reserved).
const AGREE = ["127.0.0.1", "0.0.0.0", "169.254.169.254", "100.100.100.200", [10, 0, 0, 1].join("."), [192, 168, 1, 1].join("."),
  [172, 17, 0, 2].join("."), "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255", "198.18.0.1", "192.0.0.8",
  "8.8.8.8", "1.1.1.1", "::", "::1", "64:ff9b::a00:1", "64:ff9b::808:808", `::ffff:${[10, 0, 0, 1].join(".")}`, "::ffff:8.8.8.8",
  "fe80::1", "fc00::1", "ff02::1", "2606:4700::1111"];
test("a URL literal and a DNS answer are judged by the same rule, address by address", () => {
  for (const ip of AGREE) {
    assert.equal(isPrivateHost(ip.includes(":") ? `[${ip}]` : ip), isPrivateIp(ip), `${ip}: the URL door and the DNS door disagree`);
  }
  for (const ip of ["224.0.0.1", "240.0.0.1", "198.18.0.1", "192.0.0.8", "255.255.255.255", "ff02::1"]) {
    assert.equal(isPrivateHost(ip.includes(":") ? `[${ip}]` : ip), true, `${ip} as a literal must be refused`);
  }
});

test("the URL parser's other spellings of an IPv4 address are judged as the address they mean", () => {
  // WHATWG URL normalises decimal, hex and octal hosts to dotted form; the check reads hostname.
  for (const raw of ["https://2130706433/", "https://0x7f000001/", "https://0177.0.0.1/", "https://0x7f.1/", "https://3758096385/"]) {
    assert.equal(isPrivateUrl(raw), true, `${raw} (${new URL(raw).hostname}) should be private`);
  }
  assert.equal(isPrivateUrl("https://134744072/"), false, "8.8.8.8 spelled as one number is public");
});

test("isPrivateHost allows public hosts", () => {
  for (const h of ["site.test", "matrix.site.test", "8.8.8.8", "1.1.1.1", "example.com"]) {
    assert.equal(isPrivateHost(h), false, `${h} should be public`);
  }
});

test("isPrivateUrl rejects non-http(s) schemes and private hosts", () => {
  assert.equal(isPrivateUrl("file:///etc/passwd"), true);
  assert.equal(isPrivateUrl("http://127.0.0.1/"), true);
  assert.equal(isPrivateUrl("gopher://x/"), true);
  assert.equal(isPrivateUrl("https://site.test/"), false);
});

test("credential headers are stripped on a cross-origin redirect", () => {
  const h = new Headers({ authorization: "Bearer secret", cookie: "sid=1", accept: "text/html" });
  stripCredentialsOnCrossOrigin(h, "https://a.example.com", "https://evil.example.com");
  assert.equal(h.get("authorization"), null, "Authorization must not survive cross-origin");
  assert.equal(h.get("cookie"), null, "Cookie must not survive cross-origin");
  assert.equal(h.get("accept"), "text/html", "non-credential headers are kept");
});

test("credential headers survive a same-origin redirect", () => {
  const h = new Headers({ authorization: "Bearer secret" });
  stripCredentialsOnCrossOrigin(h, "https://a.example.com", "https://a.example.com");
  assert.equal(h.get("authorization"), "Bearer secret", "same-origin keeps credentials");
});

test("different port is a different origin (credentials stripped)", () => {
  const h = new Headers({ authorization: "Bearer secret" });
  stripCredentialsOnCrossOrigin(h, "https://a.example.com", "https://a.example.com:8443");
  assert.equal(h.get("authorization"), null);
});

// ── The deadline covers reading the BODY, not just the headers ──────────────────────────────
// A trickling body (testTrickleServer.ts) must fail INSIDE the deadline while readJsonCapped is
// consuming it. A headers-only timeout test passes while this still hangs.

const loopback = async () => ({ addrs: [{ address: "127.0.0.1", family: 4 }] });

test("a trickling body read through readJsonCapped fails inside the caller's timeoutMs", async () => {
  const srv = await trickleServer();
  try {
    const started = Date.now();
    const outcome = await within((async () => {
      const res = await pinnedFetchForTest(loopback, `http://trickle.test:${srv.port}/`, { timeoutMs: 1000 });
      assert.equal(res.status, 200, "headers arrive at once — only the body is slow");
      return readJsonCapped(res, 64 * 1024);
    })().catch(() => null), 4000);
    const took = Date.now() - started;
    assert.notEqual(outcome, "hung", "the body read is still hanging — the deadline does not cover the body");
    assert.equal(outcome, null, "the read fails; nothing half-read is handed back");
    assert.ok(took < 2500, `took ${took} ms for a 1000 ms deadline`);
  } finally {
    await srv.close();
  }
});

test("a caller's own signal still ends the read when it is sooner than the deadline", async () => {
  const srv = await trickleServer();
  try {
    const started = Date.now();
    const outcome = await within((async () => {
      const res = await pinnedFetchForTest(loopback, `http://trickle.test:${srv.port}/`, { signal: AbortSignal.timeout(800) });
      return readJsonCapped(res, 64 * 1024);
    })().catch(() => null), 4000);
    assert.equal(outcome, null);
    assert.ok(Date.now() - started < 2500, "the caller's 800 ms signal ended the read");
  } finally {
    await srv.close();
  }
});

test("with no timeoutMs and no signal, the 10 s default deadline ends a trickle", { timeout: 20_000 }, async () => {
  assert.equal(FETCH_DEADLINE_MS, 10_000);
  const srv = await trickleServer();
  try {
    const started = Date.now();
    const outcome = await within((async () => {
      const res = await pinnedFetchForTest(loopback, `http://trickle.test:${srv.port}/`);
      return readJsonCapped(res, 64 * 1024);
    })().catch(() => null), FETCH_DEADLINE_MS + 3000);
    const took = Date.now() - started;
    assert.notEqual(outcome, "hung", "no default deadline: a trickle holds the request open indefinitely");
    assert.equal(outcome, null);
    assert.ok(took >= FETCH_DEADLINE_MS - 200 && took < FETCH_DEADLINE_MS + 2000, `took ${took} ms`);
  } finally {
    await srv.close();
  }
});
