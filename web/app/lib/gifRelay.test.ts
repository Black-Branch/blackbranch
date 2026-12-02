// The GIF relay (app/api/matrix/media/gif/route.ts → relayGif): a bridged Discord GIF lives on a
// GIF host, and the viewer's browser must never ask that host itself (it would learn every
// viewer's address). So the site fetches it — only from the exact hosts on the list, never
// following a redirect off it, only a GIF-shaped media type, streamed under a byte cap, a clock
// and a concurrency gate, with the media proxy's sandbox headers. Behaviour, against a stand-in
// fetch: no network.
// Run: node --test app/lib/gifRelay.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { relayGif, GIF_MAX_BYTES, type GifFetch } from "./gifRelay.ts";
import { createConcurrencyGate } from "./concurrencyGate.ts";
import { MEDIA_CSP } from "./mediaHeaders.ts";

const URL_ = "https://static.klipy.com/ii/00aa/b0/8f/neutralClip.mp4";
const ORIGIN = "https://example.tv";
const enc = new TextEncoder();

type Call = { url: string; init: RequestInit };

/** A stand-in upstream: `answer(url)` decides each hop's response; every call is recorded. */
function upstream(answer: (url: string) => Response) {
  const calls: Call[] = [];
  const fetch: GifFetch = async (url, init) => {
    calls.push({ url: String(url), init: init ?? {} });
    return answer(String(url));
  };
  return { calls, fetch };
}

const mp4 = (body = "mp4bytes", headers: Record<string, string> = {}) =>
  new Response(body, { status: 200, headers: { "content-type": "video/mp4", ...headers } });

/** A gate whose live count the test can read, so every way out is seen to give its slot back. */
function countingGate(maxConcurrent = 4) {
  const gate = createConcurrencyGate({ maxConcurrent, maxQueued: 0, maxWaitMs: 10 });
  let open = 0;
  return {
    get open() { return open; },
    acquire: async () => {
      const r = await gate.acquire();
      if (!r) return null;
      open++;
      let done = false;
      return () => { if (!done) { done = true; open--; r(); } };
    },
  };
}

const deps = (fetch: GifFetch, gate = countingGate()) => ({ fetch, acquire: gate.acquire, origin: ORIGIN });

test("an allowlisted GIF is streamed through with the media proxy's sandbox headers", async () => {
  const up = upstream(() => mp4());
  const gate = countingGate();
  const res = await relayGif(URL_, deps(up.fetch, gate));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "video/mp4");
  assert.equal(res.headers.get("content-security-policy"), MEDIA_CSP);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(res.headers.get("cache-control"), "private, max-age=86400, immutable");
  assert.equal(res.headers.get("content-disposition"), "inline");
  assert.equal(await res.text(), "mp4bytes");
  assert.equal(gate.open, 0, "the slot is given back when the transfer ends");
  assert.equal(up.calls.length, 1);
  assert.equal(up.calls[0]!.url, URL_);
  assert.equal(up.calls[0]!.init.redirect, "manual", "redirects are never followed by fetch itself");
  const sent = new Headers(up.calls[0]!.init.headers);
  assert.equal(sent.get("cookie"), null);
  assert.equal(sent.get("referer"), null);
  assert.ok(up.calls[0]!.init.signal instanceof AbortSignal, "every hop runs on a deadline");
});

test("a host that is not on the list is refused before anything is fetched", async () => {
  for (const bad of [
    "https://example.test/clip.mp4",
    "https://static.klipy.com.example.test/clip.mp4",
    "http://static.klipy.com/clip.mp4",
    "https://static.klipy.com/page.html",
    "https://127.0.0.1/clip.mp4",
    "",
    null,
  ]) {
    const up = upstream(() => mp4());
    const gate = countingGate();
    const res = await relayGif(bad, deps(up.fetch, gate));
    assert.equal(res.status, 400, String(bad));
    assert.equal(up.calls.length, 0, `${bad}: nothing fetched`);
    assert.equal(gate.open, 0);
  }
});

test("a redirect to another listed host is followed; one off the list is refused and never fetched", async () => {
  const on = "https://media.tenor.com/x/clip.mp4";
  const up = upstream((url) => (url === URL_ ? new Response(null, { status: 302, headers: { location: on } }) : mp4("moved")));
  const res = await relayGif(URL_, deps(up.fetch));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "moved");
  assert.deepEqual(up.calls.map((c) => c.url), [URL_, on]);

  for (const off of ["https://example.test/clip.mp4", "http://media.tenor.com/x/clip.mp4", "/../../internal", "https://media.tenor.com/x/page.html"]) {
    const gate = countingGate();
    const up2 = upstream((url) => (url === URL_ ? new Response(null, { status: 301, headers: { location: off } }) : mp4()));
    const r2 = await relayGif(URL_, deps(up2.fetch, gate));
    assert.equal(r2.status, 502, off);
    assert.equal(up2.calls.length, 1, `${off}: the off-list hop was never asked`);
    assert.equal(gate.open, 0);
  }
});

test("a redirect with no Location, or a chain longer than three hops, is refused", async () => {
  const bare = upstream(() => new Response(null, { status: 302 }));
  assert.equal((await relayGif(URL_, deps(bare.fetch))).status, 502);
  const loop = upstream(() => new Response(null, { status: 302, headers: { location: URL_ } }));
  const gate = countingGate();
  assert.equal((await relayGif(URL_, deps(loop.fetch, gate))).status, 502);
  assert.equal(loop.calls.length, 4, "the first ask and three redirects, then it stops");
  assert.equal(gate.open, 0);
});

test("a type that is not a GIF's is refused: no body reaches the viewer", async () => {
  for (const ct of ["text/html", "image/svg+xml", "image/png", "application/octet-stream", "video/mp4, text/html", ""]) {
    const gate = countingGate();
    const up = upstream(() => new Response("<script>x</script>", { status: 200, headers: ct ? { "content-type": ct } : {} }));
    const res = await relayGif(URL_, deps(up.fetch, gate));
    assert.equal(res.status, 502, ct);
    assert.equal(await res.text(), "", `${ct}: nothing of the upstream body is passed on`);
    assert.equal(gate.open, 0);
  }
  for (const ct of ["video/webm", "image/gif", "VIDEO/MP4; codecs=avc1"]) {
    const up = upstream(() => new Response("ok", { status: 200, headers: { "content-type": ct } }));
    const res = await relayGif(URL_, deps(up.fetch));
    assert.equal(res.status, 200, ct);
    await res.text();
  }
});

test("an upstream error is a 404 and gives its slot back; a thrown fetch is a 502", async () => {
  const gate = countingGate();
  const nf = upstream(() => new Response("gone", { status: 404 }));
  assert.equal((await relayGif(URL_, deps(nf.fetch, gate))).status, 404);
  const boom: GifFetch = async () => { throw new Error("network"); };
  assert.equal((await relayGif(URL_, deps(boom, gate))).status, 502);
  assert.equal(gate.open, 0);
});

test("a declared length over the cap is a 413; a body that grows past it is cut, never truncated quietly", async () => {
  const gate = countingGate();
  const big = upstream(() => mp4("x", { "content-length": String(GIF_MAX_BYTES + 1) }));
  assert.equal((await relayGif(URL_, deps(big.fetch, gate))).status, 413);
  assert.equal(gate.open, 0);

  let sent = 0;
  const chunk = enc.encode("x".repeat(1024 * 1024));
  const growing = upstream(() => new Response(new ReadableStream<Uint8Array>({
    pull(c) { sent += chunk.byteLength; c.enqueue(chunk); },
  }, { highWaterMark: 0 }), { status: 200, headers: { "content-type": "video/mp4" } }));
  const res = await relayGif(URL_, deps(growing.fetch, gate));
  assert.equal(res.status, 200);
  await assert.rejects(res.arrayBuffer(), "the transfer errors past the cap");
  assert.ok(sent <= GIF_MAX_BYTES + chunk.byteLength, "reading stopped at the cap");
  assert.equal(gate.open, 0);
});

test("the gate bounds open relays: a full gate is a 503 with Retry-After, nothing fetched", async () => {
  const gate = countingGate(1);
  const hold = await gate.acquire();
  const up = upstream(() => mp4());
  const res = await relayGif(URL_, deps(up.fetch, gate));
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("retry-after"), "1");
  assert.equal(up.calls.length, 0);
  hold!();
});

test("retry: after an upstream failure the same GIF is served on the next ask (the slot came back)", async () => {
  const gate = countingGate(1);
  let n = 0;
  const flaky = upstream(() => (++n === 1 ? new Response("busy", { status: 503 }) : mp4("second")));
  assert.equal((await relayGif(URL_, deps(flaky.fetch, gate))).status, 404);
  const res = await relayGif(URL_, deps(flaky.fetch, gate));
  assert.equal(res.status, 200, "a one-slot gate would answer 503 here had the failure kept its slot");
  assert.equal(await res.text(), "second");
  assert.equal(gate.open, 0);
});

test("restart: the relay keeps nothing between asks — a fresh gate (a restarted server) serves the same GIF", async () => {
  const up = upstream(() => mp4("again"));
  for (let i = 0; i < 2; i++) {
    const res = await relayGif(URL_, deps(up.fetch, countingGate()));
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "again");
  }
  assert.equal(up.calls.length, 2, "each ask fetched afresh: no server-side copy outlives a request");
});
