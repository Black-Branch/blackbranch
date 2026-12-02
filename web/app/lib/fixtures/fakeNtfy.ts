// @test-only an ntfy server on this machine for the own-address tests: it records exactly what it
// received (method, path, headers, the JSON it was sent) and answers what a test scripts — a status,
// a redirect, a Retry-After, or a reply that never finishes. Plain HTTP on loopback: the transport
// reaches it only through its explicit test-only connection (ntfyTarget.ts `testServer`), after the
// address rule has judged the NAME for real.

import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type NtfyReceived = { method: string; path: string; headers: Record<string, string | string[] | undefined>; json: Record<string, unknown> | null; bytes: number };
export type NtfyScript = { status: number; headers?: Record<string, string>; hang?: boolean };

/** @test-only start one; `answer` decides each reply (default 200 with ntfy's message JSON). */
export async function startFakeNtfy(answer: (r: NtfyReceived) => NtfyScript = () => ({ status: 200 })) {
  const received: NtfyReceived[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      let json: Record<string, unknown> | null = null;
      try { json = JSON.parse(body.toString("utf8")) as Record<string, unknown>; } catch { json = null; }
      const r: NtfyReceived = { method: req.method ?? "", path: req.url ?? "", headers: req.headers, json, bytes: body.length };
      received.push(r);
      const s = answer(r);
      if (s.hang) { res.writeHead(s.status, s.headers); res.write("{"); return; }
      res.writeHead(s.status, { "Content-Type": "application/json", ...s.headers });
      res.end(s.status === 200 ? JSON.stringify({ id: "abc", time: 1, event: "message", topic: json?.topic }) : JSON.stringify({ code: s.status * 100 + 1, http: s.status, error: "scripted" }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return {
    received,
    /** The transport's test-only connection to this server. */
    testServer: { host: "127.0.0.1", port, send: httpRequest },
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }),
  };
}
