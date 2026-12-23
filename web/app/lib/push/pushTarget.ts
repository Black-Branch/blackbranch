// Where a notification may be sent. The endpoint is whatever a browser handed the site, so it is
// untrusted input: https on port 443 only, no user name, password or fragment, and the host must
// resolve ONLY to addresses on the public internet — the shared rule (config/address-rule.mjs, the
// one the webhook output and the backup target use) with `publicOnly`, because a push service is
// never a LAN host. The name is resolved and judged at every send and the request goes to the
// address that was judged, so a name re-pointed between the check and the connection cannot move
// it. Redirects are failures, never followed. SERVER ONLY.

import { request } from "node:https";
import { Resolver } from "node:dns/promises";
import { ADDRESS_RULE } from "../addressRule.generated.mjs";

const WHAT = "push endpoints";
const OPTS = { publicOnly: true };
export const TIMEOUT_MS = 10_000;

export type EndpointShape = { ok: true; url: URL; host: string } | { ok: false; error: string };

/**
 * The browsers' push services this site sends to — so a signed-in person cannot make the site POST
 * to any host they like. Exact hosts, and dot-anchored suffixes (".x" = any name ending ".x"),
 * never a substring. From each vendor's own documentation (task 45 report): Chrome and the
 * Chromium browsers that use Google's (Samsung Internet, Opera, Brave, Vivaldi) → FCM (and its
 * legacy GCM host); Firefox → Mozilla autopush; Safari → "allow any subdomain of push.apple.com";
 * Edge → WNS "*.notify.windows.com". An owner adds a rare browser's service with `push.extraHosts`
 * (each entry: that host and its subdomains).
 */
const PUSH_HOSTS = ["fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com"];
const PUSH_SUFFIXES = [".push.apple.com", ".notify.windows.com"];

/** Is this host one of the push services this site sends to? Exact, or under a dot boundary.
 *  @test-only exported so the test holds the look-alikes to it; endpointShape is its caller. */
export function pushHostAllowed(host: string, extra: readonly string[] = []): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (PUSH_HOSTS.includes(h) || PUSH_SUFFIXES.some((s) => h.endsWith(s) && h.length > s.length)) return true;
  return extra.some((e) => { const x = e.toLowerCase().replace(/:\d+$/, ""); return !!x && (h === x || h.endsWith(`.${x}`)); });
}

/** The endpoint's SHAPE and host, with no lookup (the subscribe route refuses a bad one at once). */
export function endpointShape(raw: unknown, extraHosts: readonly string[] = []): EndpointShape {
  const r = shapeOnly(raw);
  if (!r.ok) return r;
  if (!pushHostAllowed(r.host, extraHosts)) {
    return { ok: false, error: `your browser's notification service (${r.host}) is not one this site sends to; the site's admin can add it in Admin Panel → Announcements → Going live and devices` };
  }
  return r;
}

function shapeOnly(raw: unknown): EndpointShape {
  if (typeof raw !== "string" || raw.length < 12 || raw.length > 1000) return { ok: false, error: "the push address is missing or too long" };
  let url: URL;
  try { url = new URL(raw); } catch { return { ok: false, error: "the push address is not a web address" }; }
  if (url.protocol !== "https:") return { ok: false, error: "the push address is not https" };
  if (url.username || url.password || url.hash) return { ok: false, error: "the push address carries a name, password or fragment" };
  if (url.port && url.port !== "443") return { ok: false, error: "the push address is not on port 443" };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) return { ok: false, error: "the push address has no host" };
  return { ok: true, url, host };
}

export type Lookup = (host: string) => Promise<string[]>;

// c-ares, not getaddrinfo: a push service whose DNS hangs must not hold a libuv threadpool thread.
const resolver = new Resolver({ timeout: 2500, tries: 2 });
const defaultLookup: Lookup = async (host) => {
  const [a, aaaa] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
  return [...(a.status === "fulfilled" ? a.value : []), ...(aaaa.status === "fulfilled" ? aaaa.value : [])];
};

export type Judged = { ok: true; address: string; family: 4 | 6 } | { ok: false; error: string };

/** Resolve and judge a host by the shared rule → the one address to connect to, or why not. */
export async function judgeHost(host: string, lookup: Lookup = defaultLookup): Promise<Judged> {
  const named = ADDRESS_RULE.nameProblem(host, OPTS);
  if (named) return { ok: false, error: named };
  if (ADDRESS_RULE.ipFamily(host)) {
    const p = ADDRESS_RULE.addressProblem(host, "", WHAT, OPTS);
    const n = ADDRESS_RULE.normalizeAddress(host);
    return p || !n ? { ok: false, error: p ?? `${host} is not an address` } : { ok: true, address: n.address, family: n.family === 6 ? 6 : 4 };
  }
  let answers: string[] = [];
  try { answers = await lookup(host); } catch { answers = []; }
  const j = ADDRESS_RULE.judgeAnswers(host, answers, "", WHAT, OPTS);
  if (!j.ok || !j.address) return { ok: false, error: j.error ?? `${host} does not resolve` };
  return { ok: true, address: j.address, family: ADDRESS_RULE.ipFamily(j.address) === 6 ? 6 : 4 };
}

export type PushRequest = { endpoint: string; headers: Record<string, string>; body: Buffer };
/** The push service's answer: its status and Retry-After (seconds), or a network error. */
export type PushAnswer = { status: number; retryAfter: number | null } | { status: 0; error: string; final?: boolean };
export type Transport = (req: PushRequest) => Promise<PushAnswer>;

function retryAfterOf(v: string | string[] | undefined): number | null {
  const s = Array.isArray(v) ? v[0] : v;
  if (!s) return null;
  const n = Number(s);
  if (Number.isFinite(n) && n >= 0) return n;
  const at = Date.parse(s);
  return Number.isNaN(at) ? null : Math.max(0, Math.round((at - Date.now()) / 1000));
}

/** The real send: judged first, then one POST to the judged address with the name kept for TLS
 *  (SNI and the certificate check) and the Host header. Never throws, never follows a redirect. */
export function createHttpsTransport(o: { lookup?: Lookup; timeoutMs?: number; extraHosts?: () => readonly string[] } = {}): Transport {
  return async ({ endpoint, headers, body }) => {
    // The push-service list is checked again here: a row stored before the list changed is held to it too.
    const shape = endpointShape(endpoint, o.extraHosts?.() ?? []);
    if (!shape.ok) return { status: 0, error: shape.error, final: true };
    const where = await judgeHost(shape.host, o.lookup);
    // A refused address never becomes allowed by trying again; a name that did not resolve may.
    if (!where.ok) return { status: 0, error: where.error, final: !/does not resolve$/.test(where.error) };
    const literal = ADDRESS_RULE.ipFamily(shape.host) !== 0;
    return sendPinned({
      host: where.address, family: where.family, port: 443,
      path: `${shape.url.pathname}${shape.url.search}`,
      servername: literal ? undefined : shape.host,
      headers: { ...headers, Host: shape.url.host, "Content-Length": String(body.length) },
      body, deadlineMs: o.timeoutMs ?? TIMEOUT_MS,
    });
  };
}

/** The most of an answer's body read (the status and Retry-After are all the sender uses).
 *  @test-only exported so the test sends one byte past it; sendPinned is its caller. */
export const MAX_ANSWER_BYTES = 16_384;

/**
 * One POST with a WALL-CLOCK deadline over the whole exchange (connect, send, headers, body): a
 * socket's idle timeout alone never trips on a peer that trickles a byte at a time. The body is
 * read to at most MAX_ANSWER_BYTES, then the socket is cut. Never throws.
 * `send` is https.request; a test passes http.request to drive a local server.
 * @test-only exported so the test drives it against a dripping local server; createHttpsTransport is its caller.
 */
export function sendPinned(
  o: { host: string; family?: 4 | 6; port: number; path: string; servername?: string; headers: Record<string, string>; body: Buffer; deadlineMs: number },
  send: typeof request = request,
): Promise<PushAnswer> {
  return new Promise<PushAnswer>((resolve) => {
    let done = false;
    let status: number | null = null;
    let retryAfter: number | null = null;
    const finish = (a: PushAnswer) => { if (!done) { done = true; clearTimeout(timer); resolve(a); } };
    const req = send({
      host: o.host, family: o.family, port: o.port, method: "POST", path: o.path, servername: o.servername, headers: o.headers,
    }, (res) => {
      status = res.statusCode ?? 0;
      retryAfter = retryAfterOf(res.headers["retry-after"]);
      let read = 0;
      res.on("data", (c: Buffer) => {
        read += c.length;
        if (read > MAX_ANSWER_BYTES) { req.destroy(); finish({ status: status!, retryAfter }); }
      });
      res.on("end", () => finish({ status: status!, retryAfter }));
      res.on("error", () => finish({ status: status!, retryAfter }));
    });
    // The status, once it came, is the answer even when the body never ends.
    const timer = setTimeout(() => {
      req.destroy();
      finish(status !== null ? { status, retryAfter } : { status: 0, error: "the push service did not answer in time" });
    }, o.deadlineMs);
    timer.unref?.();
    req.on("error", (e) => finish(status !== null ? { status, retryAfter } : { status: 0, error: `could not reach the push service (${e.message})` }));
    req.end(o.body);
  });
}
