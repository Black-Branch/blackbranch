// Where a notification may go (pushTarget.ts): the endpoint a browser hands the site is untrusted
// input. Real private, loopback, link-local and metadata addresses — literal, mapped into IPv6, and
// behind a name — are refused before any connection; a name with ONE bad answer is refused, not
// filtered; the real transport refuses them without opening a socket.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { request as httpRequest } from "node:http";
import { endpointShape, judgeHost, createHttpsTransport, sendPinned, MAX_ANSWER_BYTES, pushHostAllowed } from "./pushTarget.ts";
import { ADDRESS_RULE } from "../addressRule.generated.mjs";

const lookupOf = (answers: Record<string, string[]>) => async (h: string) => answers[h] ?? [];

test("shape: https on 443 only, nothing smuggled in the address", () => {
  assert.equal(endpointShape("https://fcm.googleapis.com/fcm/send/abc").ok, true);
  assert.equal(endpointShape("https://web.push.apple.com:443/QG9k").ok, true);
  for (const bad of ["http://fcm.googleapis.com/fcm/send/abc", "https://fcm.googleapis.com:8443/x/abc", "https://user:pw@push.example.test/x/abc",
    "https://fcm.googleapis.com/x/abc#f", "ftp://example.test/abcdefg", "not a url at all", "", null, `https://e.test/${"a".repeat(1000)}`]) {
    assert.equal(endpointShape(bad).ok, false, String(bad).slice(0, 60));
  }
});

test("private, loopback, link-local, metadata and CGNAT addresses are refused — literal and IPv6-wrapped", async () => {
  const refused = ["127.0.0.1", "10.0.0.2", "10.0.0.1", "172.16.5.5", "192.168.1.1", "169.254.169.254", "100.100.100.200",
    "0.0.0.0", "::1", "fe80::1", "fd12:3456::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:10.0.0.3", "64:ff9b::a0a:11a", "2002:c0a8:0101::1",
    "fd00:ec2::254", "224.0.0.1", "198.18.0.1"];
  for (const a of refused) {
    const r = await judgeHost(a);
    assert.equal(r.ok, false, `${a} must be refused`);
    assert.match(!r.ok ? r.error : "", /refused|not an address/, a);
  }
  for (const a of ["142.250.1.95", "2a00:1450:4001:80b::200a", "17.188.180.10"]) {
    assert.equal((await judgeHost(a)).ok, true, `${a} is a public address`);
  }
});

test("a name is judged by EVERY address it resolves to; localhost names never get a lookup", async () => {
  const lookup = lookupOf({
    "push.example.test": ["142.250.1.95"],
    "rebind.example.test": ["142.250.1.95", "10.0.0.4"],
    "inside.example.test": ["192.168.1.20"],
    "v6inside.example.test": ["fc00::5"],
  });
  assert.deepEqual(await judgeHost("push.example.test", lookup), { ok: true, address: "142.250.1.95", family: 4 });
  for (const h of ["rebind.example.test", "inside.example.test", "v6inside.example.test", "nowhere.example.test"]) {
    assert.equal((await judgeHost(h, lookup)).ok, false, h);
  }
  let asked = 0;
  for (const h of ["localhost", "x.localhost", "metadata.google.internal"]) {
    assert.equal((await judgeHost(h, async () => { asked++; return ["142.250.1.95"]; })).ok, false, h);
  }
  assert.equal(asked, 0, "refused before any lookup");
});

test("the shared rule keeps its old answers for the webhook output and backups (private stays allowed there)", () => {
  assert.equal(ADDRESS_RULE.addressProblem("192.168.1.20", "", "webhook endpoints"), null);
  assert.equal(ADDRESS_RULE.addressProblem("10.0.0.2", "", "backup targets"), null);
  assert.match(String(ADDRESS_RULE.addressProblem("192.168.1.20", "", "push endpoints", { publicOnly: true })), /public internet/);
  assert.match(String(ADDRESS_RULE.addressProblem("127.0.0.1", "", "webhook endpoints")), /loopback/);
});

test("the real transport refuses a private target before it connects (the answer is the rule's, not a socket error)", async () => {
  const send = createHttpsTransport({ lookup: lookupOf({ "inside.example.test": ["127.0.0.1"] }),
    // Allowed by the owner's list on purpose: the address rule is the pin ON TOP of the host list.
    extraHosts: () => ["127.0.0.1", "inside.example.test", "169.254.169.254", "push.example.test"] });
  for (const [endpoint, why] of [["https://127.0.0.1/push/abc", /loopback/], ["https://inside.example.test/push/abc", /resolves to 127\.0\.0\.1/],
    ["https://169.254.169.254/latest/meta-data", /link-local/], ["http://push.example.test/abc", /not https/]] as const) {
    const a = await send({ endpoint, headers: {}, body: Buffer.from("x") });
    assert.equal(a.status, 0, endpoint);
    assert.match("error" in a ? a.error : "", why, endpoint);
  }
});

/** A local server on raw sockets that answers one byte at a time, every `everyMs`: `head` first (an
 *  HTTP status line and headers, possibly cut short), then `bodyBytes` of body, never closing. */
async function dripServer(head: string, bodyBytes: number, everyMs = 20) {
  const timers = new Set<ReturnType<typeof setInterval>>();
  const server = createServer((sock) => {
    sock.on("error", () => {});
    sock.once("data", () => {
      const bytes = Buffer.concat([Buffer.from(head), Buffer.alloc(bodyBytes, 120)]);
      let i = 0;
      const t = setInterval(() => { if (i < bytes.length && !sock.destroyed) sock.write(bytes.subarray(i, ++i)); }, everyMs);
      timers.add(t);
      sock.on("close", () => { clearInterval(t); timers.delete(t); });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return { port, close: () => new Promise<void>((r) => { for (const t of timers) clearInterval(t); server.close(() => r()); }) };
}
const post = (port: number, deadlineMs: number) => sendPinned(
  { host: "127.0.0.1", port, path: "/push/x", headers: { "Content-Length": "1" }, body: Buffer.from("x"), deadlineMs },
  httpRequest as never);

test("a push service that trickles its answer a byte at a time cannot hold a send past the wall-clock deadline", async () => {
  // The status line itself, one byte per 20 ms: no idle timeout ever trips on this.
  const s1 = await dripServer("HTTP/1.1 201 Created\r\nContent-Length: 100000\r\n\r\n", 0);
  try {
    const t0 = Date.now();
    const a = await post(s1.port, 300);
    const took = Date.now() - t0;
    assert.ok(took >= 280 && took < 900, `ended at the deadline (${took} ms)`);
    assert.deepEqual(a, { status: 0, error: "the push service did not answer in time" });
  } finally { await s1.close(); }
  // Headers at once, then a body that never ends: the status is the answer, at the deadline.
  const s3 = await dripServer("HTTP/1.1 201 Created\r\nContent-Length: 100000\r\n\r\n", 50, 1);
  try {
    const a = await post(s3.port, 1500);
    assert.equal(a.status, 201);
  } finally { await s3.close(); }
});

test("an answer body past the cap is cut off at once, not read to the end", async () => {
  const big = MAX_ANSWER_BYTES + 4096;
  const server = createServer((sock) => {
    sock.on("error", () => {});
    sock.once("data", () => { sock.write(`HTTP/1.1 400 Bad Request\r\nContent-Length: ${big * 100}\r\n\r\n`); sock.write(Buffer.alloc(big, 120)); });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const t0 = Date.now();
    const a = await post((server.address() as { port: number }).port, 5000);
    assert.equal(a.status, 400);
    assert.ok(Date.now() - t0 < 2000, "cut at the cap, long before the deadline");
  } finally { await new Promise<void>((r) => server.close(() => r())); }
});

test("only the browsers' push services: exact hosts and dot-anchored suffixes, never a look-alike", () => {
  for (const h of ["fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com",
    "api.push.apple.com", "wns2-par02p.notify.windows.com", "FCM.GoogleAPIs.com", "fcm.googleapis.com."]) {
    assert.equal(pushHostAllowed(h), true, h);
  }
  for (const h of ["fcm.googleapis.com.evil.example", "evilfcm.googleapis.com", "x.fcm.googleapis.com", "push.apple.com", "evilpush.apple.com",
    "notify.windows.com", "evil-notify.windows.com", "push.apple.com.evil.example", "googleapis.com", "example.com", "updates.push.services.mozilla.com.evil.example"]) {
    assert.equal(pushHostAllowed(h), false, h);
  }
  // The owner's list: the host and its subdomains, dot-anchored too.
  assert.equal(pushHostAllowed("push.example.net", ["push.example.net"]), true);
  assert.equal(pushHostAllowed("eu.push.example.net", ["push.example.net"]), true);
  assert.equal(pushHostAllowed("notpush.example.net", ["push.example.net"]), false);
  assert.equal(pushHostAllowed("push.example.net.evil.example", ["push.example.net"]), false);
  // The shape check says so in plain words; the transport refuses before any lookup.
  const r = endpointShape("https://fcm.googleapis.com.evil.example/fcm/send/abc");
  assert.match(!r.ok ? r.error : "", /not one this site sends to/);
});

test("the transport holds a stored endpoint to the list at send time, before any lookup", async () => {
  let asked = 0;
  const send = createHttpsTransport({ lookup: async () => { asked++; return ["142.250.1.95"]; } });
  const a = await send({ endpoint: "https://evilfcm.googleapis.com/fcm/send/abc", headers: {}, body: Buffer.from("x") });
  assert.deepEqual([a.status, "final" in a && a.final, asked], [0, true, 0]);
});
