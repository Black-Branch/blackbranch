// @test-only a push service and browsers on this machine, for the sender's tests: the RECEIVER's
// side of RFC 8291 (decrypt with the browser's private key) and of RFC 8292 (verify the VAPID token
// against the key it names), written apart from the sender (push/webPush.ts) so a shared mistake
// cannot pass both. The server answers what a test scripts and records only what it could decrypt.

import { createServer, type IncomingMessage, type Server } from "node:http";
import { createECDH, createDecipheriv, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import type { AddressInfo } from "node:net";

export type BrowserKeys = { privateKey: Buffer; publicKey: Buffer; auth: Buffer };

/** @test-only a browser's subscription keys, as PushManager makes them. */
export function makeBrowserKeys() {
  const e = createECDH("prime256v1");
  e.generateKeys();
  const keys: BrowserKeys = { privateKey: e.getPrivateKey(), publicKey: e.getPublicKey(), auth: randomBytes(16) };
  return { keys, p256dh: keys.publicKey.toString("base64url"), authB64: keys.auth.toString("base64url") };
}

/** @test-only the browser's decryption of one aes128gcm push body (RFC 8291 §3.4, RFC 8188 §2). */
export function decryptPush(body: Buffer, k: BrowserKeys): Buffer {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body.readUInt8(20);
  const senderPublic = body.subarray(21, 21 + idlen);
  const record = body.subarray(21 + idlen);
  if (rs < 18 || record.length > rs) throw new Error("not one record");
  const e = createECDH("prime256v1");
  e.setPrivateKey(k.privateKey);
  const shared = e.computeSecret(senderPublic);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), k.publicKey, senderPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", shared, k.auth, info, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(record.subarray(record.length - 16));
  const plain = Buffer.concat([d.update(record.subarray(0, record.length - 16)), d.final()]);
  let end = plain.length - 1;
  while (end >= 0 && plain[end] === 0) end--;
  if (plain[end] !== 2) throw new Error("no last-record delimiter");
  return plain.subarray(0, end);
}

type Claims = { aud: string; exp: number; sub: string };
/** @test-only the push service's check of `Authorization: vapid t=…, k=…` (RFC 8292 §2-3). */
export function verifyVapid(header: string | undefined, origin: string, nowMs: number): { ok: true; claims: Claims; key: string } | { ok: false; error: string } {
  const m = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(header ?? "");
  if (!m) return { ok: false, error: "no vapid authorization" };
  const [h, p, s] = m[1]!.split(".") as [string, string, string];
  const k = Buffer.from(m[2]!, "base64url");
  if (k.length !== 65) return { ok: false, error: "k is not a P-256 point" };
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: k.subarray(1, 33).toString("base64url"), y: k.subarray(33).toString("base64url") }, format: "jwk" });
  const good = verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"));
  if (!good) return { ok: false, error: "the signature does not verify" };
  const head = JSON.parse(Buffer.from(h, "base64url").toString()) as { alg?: string };
  if (head.alg !== "ES256") return { ok: false, error: "not ES256" };
  const claims = JSON.parse(Buffer.from(p, "base64url").toString()) as Claims;
  if (claims.aud !== origin) return { ok: false, error: `audience ${claims.aud}` };
  if (!(claims.exp > nowMs / 1000) || claims.exp > nowMs / 1000 + 24 * 3600) return { ok: false, error: "expiry out of range" };
  if (!/^(mailto:|https:)/.test(claims.sub)) return { ok: false, error: "no contact" };
  return { ok: true, claims, key: m[2]! };
}

export type Received = { path: string; headers: IncomingMessage["headers"]; message: Record<string, unknown> };
export type Answer = (path: string, n: number) => { status: number; headers?: Record<string, string> };

/** @test-only a push service on 127.0.0.1 standing in for `https://push.example.test` (the address the
 *  browsers hand out, and the VAPID audience it checks): one endpoint per browser; a push that
 *  decrypts and carries a valid token is `received` (with what the browser would read); anything
 *  else is 400/401. `transport` is the sender's last hop pointed here instead of the internet. */
export async function startFakePushService(o: { now?: () => number } = {}) {
  const PUBLIC = "https://push.example.test";
  const browsers = new Map<string, BrowserKeys>();
  const received: Received[] = [];
  const refused: { path: string; error: string }[] = [];
  let answer: Answer = () => ({ status: 201 });
  let calls = 0;
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const path = req.url ?? "";
      const n = ++calls;
      const a = answer(path, n);
      if (a.status >= 300) { res.writeHead(a.status, a.headers); res.end(); return; }
      const keys = browsers.get(path);
      if (!keys) { res.writeHead(404); res.end(); return; }
      const v = verifyVapid(req.headers.authorization, PUBLIC, (o.now ?? Date.now)());
      if (!v.ok) { refused.push({ path, error: v.error }); res.writeHead(401); res.end(); return; }
      if (req.headers["content-encoding"] !== "aes128gcm" || !req.headers.ttl) { refused.push({ path, error: "headers" }); res.writeHead(400); res.end(); return; }
      try {
        received.push({ path, headers: req.headers, message: JSON.parse(decryptPush(Buffer.concat(chunks), keys).toString()) as Record<string, unknown> });
      } catch (e) {
        refused.push({ path, error: e instanceof Error ? e.message : "decrypt" });
        res.writeHead(400); res.end(); return;
      }
      res.writeHead(a.status, a.headers);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  /** The sender's request, delivered here: same path, headers and body, over plain http. */
  const transport = async (r: { endpoint: string; headers: Record<string, string>; body: Buffer }) => {
    const u = new URL(r.endpoint);
    if (u.origin !== PUBLIC) return { status: 0 as const, error: `not this push service: ${u.origin}`, final: true };
    const res = await fetch(`${origin}${u.pathname}${u.search}`, { method: "POST", headers: r.headers, body: new Uint8Array(r.body) });
    const ra = res.headers.get("retry-after");
    return { status: res.status, retryAfter: ra ? Number(ra) : null };
  };
  return {
    origin, received, refused, transport,
    calls: () => calls,
    answer: (fn: Answer) => { answer = fn; },
    /** A browser subscribing: its endpoint and the keys it hands the site. */
    browser(name: string) {
      const b = makeBrowserKeys();
      browsers.set(`/push/${name}`, b.keys);
      return { endpoint: `${PUBLIC}/push/${name}`, p256dh: b.p256dh, auth: b.authB64 };
    },
    // fetch keeps its sockets open: close them, or close() waits for them forever.
    close: () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }),
  };
}
