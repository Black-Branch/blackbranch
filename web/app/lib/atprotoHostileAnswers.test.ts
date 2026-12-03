// A stranger who links a stream.place account names the servers the site then reads from: their
// handle's DID document, their PDS's protected-resource metadata, their authorization server's
// metadata, its PAR and token answers, and the PDS answers to every later post. The @atproto
// libraries validate those answers with zod 3, and zod 3 keeps one issue object (with a stack-carrying
// error inside every failed union) for EVERY failing array element: GHSA-mrhx-c7xc-m3w5, fixed only
// in zod 4, which no @atproto release accepts. Measured on the installed versions: a 512 kB DID
// document of `{}` entries retained about 1.7 GB of heap, so one answer could take the web process down.
//
// This drives the real OAuth client and the real atprotoFetch seam against a loopback stand-in that
// plays every one of those servers, and gives each its worst answer the byte cap lets through. It
// runs in a child with a small heap of its own: if an answer can blow memory up, the child dies of
// it and this fails, instead of the test process growing.
// Run: env -u DATABASE_URL node --test app/lib/atprotoHostileAnswers.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { generateKeyPairSync } from "node:crypto";
import v8 from "node:v8";
import { Agent } from "@atproto/api";
import { NodeOAuthClient, JoseKey, didDocumentValidator, type NodeSavedSession, type NodeSavedState } from "@atproto/oauth-client-node";
import { makeAtprotoFetch } from "./atprotoFetch.ts";

const CHILD_FLAG = "ATPROTO_HOSTILE_ANSWERS_CHILD";
// The honest link leaves ~60 MB used; a refused answer adds its parsed body (~10 MB of garbage).
// One unguarded hostile DID document needs ~1.7 GB.
const HEAP_MB = 96;
const CAP = 512 * 1024; // atprotoFetch's byte cap; every hostile answer sits just under it

const DID = "did:web:casey.site.test";
const PDS = "https://pds.casey.site.test";
const ISSUER = "https://auth.casey.site.test";

/** A JSON document filling the byte cap with one array of `{}`: the shape that costs zod 3 the most per byte. */
function bomb(prefix: string, suffix: string): string {
  const n = Math.floor((CAP - prefix.length - suffix.length - 2) / 3);
  return `${prefix}[${Array(n).fill("{}").join(",")}]${suffix}`;
}

type Answer = { status?: number; body: string };
const json = (v: unknown, status = 200): Answer => ({ status, body: JSON.stringify(v) });

// Keyed by host + path: what each server the stranger names says when it is honest.
const HONEST: Record<string, Answer> = {
  // The handle resolver the site configures (bsky.social): the one answer a stranger does not serve.
  "bsky.social/xrpc/com.atproto.identity.resolveHandle": json({ did: DID }),
  "casey.site.test/.well-known/did.json": json({
    id: DID, alsoKnownAs: ["at://casey.site.test"],
    service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: PDS }],
  }),
  "pds.casey.site.test/.well-known/oauth-protected-resource": json({ resource: PDS, authorization_servers: [ISSUER] }),
  "auth.casey.site.test/.well-known/oauth-authorization-server": json({
    issuer: ISSUER, authorization_endpoint: `${ISSUER}/oauth/authorize`, token_endpoint: `${ISSUER}/oauth/token`,
    pushed_authorization_request_endpoint: `${ISSUER}/oauth/par`, require_pushed_authorization_requests: true,
    scopes_supported: ["atproto", "transition:generic"], response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "private_key_jwt"], token_endpoint_auth_signing_alg_values_supported: ["ES256"],
    dpop_signing_alg_values_supported: ["ES256"], authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true, protected_resources: [PDS],
  }),
  "auth.casey.site.test/oauth/par": json({ request_uri: "urn:ietf:params:oauth:request_uri:req-1", expires_in: 60 }, 201),
  "auth.casey.site.test/oauth/token": json({
    access_token: "access-1", token_type: "DPoP", expires_in: 3600, refresh_token: "refresh-1",
    scope: "atproto transition:generic", sub: DID,
  }),
  "pds.casey.site.test/xrpc/com.atproto.repo.createRecord": json({
    uri: `at://${DID}/place.stream.chat.message/3kabc`, cid: "bafyreie5737gdxlw5i64vzichcalba3z2v5n6icifvx5xytvske7mr3hpm",
  }),
};

// The worst answer each of them can give, in the field its schema validates as an array where it has one.
const HOSTILE: Record<string, Answer> = {
  "casey.site.test/.well-known/did.json": { body: bomb(`{"id":"${DID}","authentication":`, "}") },
  "pds.casey.site.test/.well-known/oauth-protected-resource": { body: bomb(`{"resource":"${PDS}","authorization_servers":`, "}") },
  "auth.casey.site.test/.well-known/oauth-authorization-server": {
    body: bomb(`{"issuer":"${ISSUER}","authorization_endpoint":"${ISSUER}/a","token_endpoint":"${ISSUER}/t","protected_resources":`, "}"),
  },
  "auth.casey.site.test/oauth/par": { status: 201, body: bomb(`{"request_uri":"urn:ietf:params:oauth:request_uri:req-1","expires_in":60,"x":`, "}") },
  "auth.casey.site.test/oauth/token": {
    body: bomb(`{"access_token":"a","token_type":"DPoP","sub":"${DID}","scope":"atproto transition:generic","authorization_details":`, "}"),
  },
  "pds.casey.site.test/xrpc/com.atproto.repo.createRecord": { body: bomb(`{"uri":`, "}") },
  "bsky.social/xrpc/com.atproto.identity.resolveHandle": { body: bomb(`{"did":`, "}") },
};

/** Every message down an error's cause chain. */
function causes(e: unknown): string {
  const out: string[] = [];
  for (let c = e as { message?: string; cause?: unknown } | undefined; c; c = c.cause as typeof c) out.push(String(c.message));
  return out.join(" <- ");
}

type Line =
  | { kind: "anchor"; bytes: number; retained: number }
  | { kind: "run"; name: string; served: boolean; uri?: string; error?: string; heapMB: number }
  | { kind: "done"; maxRssMB: number; heapLimitMB: number };

async function child(): Promise<void> {
  const say = (l: Line) => process.stdout.write(`${JSON.stringify(l)}\n`);

  // Vacuity anchor: the hostile shape still explodes zod as installed. If a future zod stops keeping
  // an issue per element, this fails, and the exception this test stands behind can be closed.
  {
    const text = `{"id":"${DID}","authentication":[${Array(1500).fill("{}").join(",")}]}`;
    const gc = (globalThis as { gc?: () => void }).gc!;
    gc();
    const before = v8.getHeapStatistics().used_heap_size;
    const held = didDocumentValidator.safeParse(JSON.parse(text));
    gc();
    say({ kind: "anchor", bytes: text.length, retained: v8.getHeapStatistics().used_heap_size - before });
    assert.equal(held.success, false);
  }

  let answers: Record<string, Answer> = HONEST;
  const served = new Set<string>();
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    req.on("end", () => {
      const key = `${req.headers["x-test-host"]}${new URL(req.url ?? "/", "http://x").pathname}`;
      const a = answers[key];
      served.add(key);
      res.writeHead(a?.status ?? (a ? 200 : 404), { "content-type": "application/json" });
      res.end(a?.body ?? "{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;

  // The inner fetch the seam wraps: every https host the client names goes to the loopback stand-in.
  // The byte cap and the seam's own checks run on what comes back, as in production; only the
  // address policy (the dispatcher this drops) is not exercised here (atprotoFetch.test.ts covers it).
  const realFetch = globalThis.fetch;
  const inner = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const headers = new Headers(req.headers);
    headers.set("x-test-host", url.hostname);
    const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
    return realFetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, { method: req.method, headers, body, redirect: "manual" });
  }) as typeof globalThis.fetch;

  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk: unknown = JSON.parse(JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid: "key1" }));
  const key = await JoseKey.fromImportable(jwk as Parameters<typeof JoseKey.fromImportable>[0], "key1");

  // The whole link, then a post: every answer above is read on this path. A fresh client per run,
  // because the client caches metadata and DID documents.
  async function linkAndPost(): Promise<string> {
    const states = new Map<string, NodeSavedState>();
    const sessions = new Map<string, NodeSavedSession>();
    const store = <V,>(m: Map<string, V>) => ({
      get: async (k: string) => m.get(k), set: async (k: string, v: V) => void m.set(k, v), del: async (k: string) => void m.delete(k),
    });
    // The options atprotoClient.ts builds the client with (atprotoFetch.test.ts pins those), the
    // stores aside.
    const client = new NodeOAuthClient({
      clientMetadata: {
        client_id: "https://site.example.test/oauth/client-metadata.json",
        redirect_uris: ["https://site.example.test/api/auth/link/streamplace/callback"],
        scope: "atproto transition:generic", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
        application_type: "web", token_endpoint_auth_method: "private_key_jwt", token_endpoint_auth_signing_alg: "ES256",
        dpop_bound_access_tokens: true, jwks_uri: "https://site.example.test/oauth/jwks.json",
      },
      keyset: [key],
      handleResolver: "https://bsky.social",
      stateStore: store(states),
      sessionStore: store(sessions),
      requestLock: async (_name, fn) => fn(),
      fetch: makeAtprotoFetch(inner),
    });
    await client.authorize("casey.site.test", { state: "casey" });
    const [stateKey] = [...states.keys()];
    const { session } = await client.callback(new URLSearchParams({ state: stateKey ?? "", iss: ISSUER, code: "code-1" }));
    const created = await new Agent(session).com.atproto.repo.createRecord({
      repo: session.did, collection: "place.stream.chat.message",
      record: { $type: "place.stream.chat.message", text: "hello", streamer: DID, createdAt: new Date().toISOString() },
    });
    return created.data.uri;
  }

  const runs: Array<[string, Record<string, Answer>]> = [
    ["honest", HONEST],
    ...Object.entries(HOSTILE).map(([k, a]): [string, Record<string, Answer>] => [k, { ...HONEST, [k]: a }]),
  ];
  for (const [name, set] of runs) {
    answers = set;
    served.clear();
    const result = await linkAndPost().then((uri) => ({ uri }), (e: unknown) => ({ error: causes(e) }));
    say({ kind: "run", name, served: name === "honest" || served.has(name), ...result, heapMB: Math.round(v8.getHeapStatistics().used_heap_size / 2 ** 20) });
  }
  server.close();
  say({ kind: "done", maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024), heapLimitMB: Math.round(v8.getHeapStatistics().heap_size_limit / 2 ** 20) });
}

if (process.env[CHILD_FLAG]) {
  await child();
} else {
  test(`every answer a stranger's servers give is read with the old-generation heap capped at ${HEAP_MB} MB, through the real client and fetch seam`, async (t) => {
    // Not NODE_TEST_CONTEXT: the child is a plain script, not a test file reporting to this runner.
    const env: NodeJS.ProcessEnv = { ...process.env, [CHILD_FLAG]: "1" };
    delete env.NODE_TEST_CONTEXT;
    // ulimit -c 0: if the guard ever regresses, the child dies of a heap overflow without leaving a core dump.
    const proc = spawn("sh", ["-c", 'ulimit -c 0; exec "$0" "$@"', process.execPath, "--expose-gc", `--max-old-space-size=${HEAP_MB}`,
      fileURLToPath(import.meta.url)], { env, stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });
    let out = "";
    let err = "";
    proc.stdout.on("data", (d: Buffer) => { out += d; });
    proc.stderr.on("data", (d: Buffer) => { err += d; });
    const [code, signal] = await new Promise<[number | null, string | null]>((r) => proc.on("close", (c, s) => r([c, s])));
    const lines = out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Line);
    assert.equal(code, 0, `the child did not finish (signal ${signal}); its last words:\n${err.slice(-1500)}\nits lines:\n${out}`);

    const anchor = lines.find((l) => l.kind === "anchor");
    assert.ok(anchor && anchor.retained > 1000 * anchor.bytes,
      `vacuity: the hostile shape no longer explodes zod (${JSON.stringify(anchor)}) — check whether GHSA-mrhx-c7xc-m3w5 can be closed`);

    const runs = new Map(lines.flatMap((l) => (l.kind === "run" ? [[l.name, l] as const] : [])));
    const honest = runs.get("honest");
    assert.ok(honest?.uri, `the honest link and post did not complete, so no hostile answer below was read in place: ${honest?.error}`);
    for (const name of Object.keys(HOSTILE)) {
      const r = runs.get(name);
      assert.ok(r, `${name}: no run`);
      assert.ok(r.served, `${name}: the hostile answer was never fetched`);
      assert.equal(r.uri, undefined, `${name}: the link went through on a hostile answer`);
      assert.match(r.error ?? "", /json_values_over_\d+/, `${name}: refused for another reason, not by the seam: ${r.error}`);
    }
    const done = lines.find((l) => l.kind === "done");
    assert.ok(done, "no summary line");
    t.diagnostic(`anchor: ${anchor.bytes} B retained ${(anchor.retained / 2 ** 20).toFixed(1)} MB; peak RSS ${done.maxRssMB} MB, heap limit ${done.heapLimitMB} MB`);
  });
}
