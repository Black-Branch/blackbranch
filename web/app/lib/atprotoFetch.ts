// The fetch the atproto OAuth client makes every request with: handle and DID resolution, OAuth
// metadata, PAR and token calls, and the PDS session that posts to stream.place.
//
// Those URLs and bodies come from servers a signed-in user can run — a handle that resolves to
// did:web:<their domain> makes the site fetch and parse what that domain serves — so the plain
// globalThis.fetch the client falls back to is not safe: no size limit (a huge body, parsed and
// validated with zod, can exhaust the web process's memory) and no address policy (a DID or
// metadata URL can point at the LAN). This wrapper refuses non-https URLs and private, loopback
// and link-local addresses on every redirect hop, stops reading a body past 512 kB, refuses a JSON
// body holding more than 1000 values, and gives the whole request 10 s.
//
// Why the value count: the libraries validate these answers with zod 3, which keeps an issue object
// (and, inside a failed union, a whole error with its stack) for EVERY failing array element or
// record entry (GHSA-mrhx-c7xc-m3w5, fixed only in zod 4, which no @atproto release accepts). The
// byte cap alone does not bound that: a 512 kB DID document of `{}` entries retained ~1.7 GB of
// heap. Measured cost is at most ~12 kB per value, so 1000 values bound one answer near 12 MB; the
// largest real answer (an authorization server's metadata) has about a hundred.
// atprotoHostileAnswers.test.ts proves it on the real client.
import { safeFetchWrap } from "@atproto-labs/fetch-node";

const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_JSON_VALUES = 1000;
const TIMEOUT_MS = 10_000;

/** True when the parsed document holds more than `limit` values (the root, every array element, every object member). */
function overValueLimit(doc: unknown, limit: number): boolean {
  let count = 0;
  const stack: unknown[] = [doc];
  while (stack.length) {
    const v = stack.pop();
    if (++count > limit) return true;
    if (v !== null && typeof v === "object") for (const c of Array.isArray(v) ? v : Object.values(v)) stack.push(c);
  }
  return false;
}

/** The answer, read whole (the byte cap applies while reading), refused if it is JSON with too many values. */
async function refuseManyValues(res: Response): Promise<Response> {
  if (!res.body) return res;
  const bytes = await res.arrayBuffer();
  let doc: unknown;
  try {
    doc = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    doc = undefined; // not JSON: nothing here parses it with zod
  }
  if (overValueLimit(doc, MAX_JSON_VALUES)) {
    throw new TypeError(`json_values_over_${MAX_JSON_VALUES} ${res.url}`);
  }
  return new Response(bytes, { status: res.status, statusText: res.statusText, headers: res.headers });
}

// The address policy is enforced by the undici `dispatcher` the wrapper adds to each request. Inside
// the Next server, globalThis.fetch is Next's patched fetch, and in a request context it rebuilds a
// Request from a fixed field list that drops `dispatcher` — every private address would then be
// fetched. A fetch marked `next.internal` is passed to the underlying fetch untouched (patch-fetch
// and its dedupe layer), so the inner fetch marks every call. Resolved per call: Next patches the
// global when the server starts, which may be after this module loads.
const nextInternalFetch: typeof globalThis.fetch = (input, init) =>
  globalThis.fetch(input, { ...init, next: { ...init?.next, internal: true } } as RequestInit);

/**
 * The wrapper around a given inner fetch.
 * @test-only the tests inject an inner fetch to observe what the wrapper lets through
 */
export function makeAtprotoFetch(inner: typeof globalThis.fetch = nextInternalFetch): typeof globalThis.fetch {
  const capped = safeFetchWrap({
    fetch: inner,
    responseMaxSize: MAX_RESPONSE_BYTES,
    timeout: TIMEOUT_MS,
    ssrfProtection: true,
    // The OAuth client's DPoP wrapper hands fetch a bare Request (PAR, token, PDS calls), which the
    // default refuses outright. The address policy still applies to every hop the request takes.
    allowImplicitRedirect: true,
  }) as typeof globalThis.fetch;
  return async (input, init) => refuseManyValues(await capped(input, init));
}

export const atprotoFetch = makeAtprotoFetch();
