// The PeerTube card's server half (peertubeAdmin.ts): stream-api's /peertube answers turned into the
// card's state, and the connect forwarded with only the username, the password and the site's own
// domain. stream-api is a fetch stub here.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.STREAM_API_URL = "http://stream-api.test";
process.env.STREAM_API_SECRET = "s";
process.env.INSTALL_VALUES = JSON.stringify({ "site.origin": "https://Site.Test" });
const { peertubeStatus, peertubeConnect, peertubeDisconnect } = await import("./peertubeAdmin.ts");

type Call = { url: string; method: string; body: unknown };
function stub(answer: (url: string) => Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    return answer(String(url));
  }) as typeof fetch;
  return calls;
}

test("the module off is a state; an unreachable chat service is an error; a status is read as it is", async () => {
  stub(() => new Response("Not Found", { status: 404 }));
  assert.deepEqual(await peertubeStatus(), { on: false });
  globalThis.fetch = (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch;
  assert.deepEqual(await peertubeStatus(), { on: true, error: "chat service unreachable" });
  stub(() => Response.json({ reachable: true, signedIn: true, account: "casey", channelFound: true, embedsRestricted: false }));
  assert.deepEqual(await peertubeStatus(), { on: true, reachable: true, signedIn: true, account: "casey", channelFound: true, restrictEmbeds: true, embedsRestricted: false },
    "a stream-api that does not say is read as the switch on, as before");
  stub(() => Response.json({ reachable: true, signedIn: true, account: "casey", channelFound: true, restrictEmbeds: false, embedsRestricted: false }));
  assert.equal((await peertubeStatus() as { restrictEmbeds?: unknown }).restrictEmbeds, false, "the switch off is read as off");
  stub(() => Response.json({ reachable: true, signedIn: true, account: "casey", channelFound: true, embedsRestricted: null }));
  assert.equal((await peertubeStatus() as { embedsRestricted?: unknown }).embedsRestricted, null, "unknown stays unknown, never 'not restricted'");
});

test("connect forwards the username, the password and the site's domain, nothing else", async () => {
  const calls = stub(() => Response.json({ ok: true, account: "casey" }));
  const r = await peertubeConnect({ username: " casey ", password: "made-up-pass", embedDomain: "elsewhere.test", extra: 1 });
  assert.deepEqual(r, { status: 200, body: { ok: true, account: "casey" } });
  assert.deepEqual(calls, [{ url: "http://stream-api.test/peertube/connect", method: "POST", body: { username: "casey", password: "made-up-pass", embedDomain: "site.test" } }]);
  const n = calls.length;
  assert.equal((await peertubeConnect({ username: "casey" })).status, 400);
  assert.equal(calls.length, n, "an empty password never reaches stream-api");
  stub(() => new Response("Not Found", { status: 404 }));
  assert.deepEqual(await peertubeConnect({ username: "casey", password: "x" }), { status: 409, body: { error: "PeerTube is off" } });
  const d = stub(() => Response.json({ ok: true }));
  assert.equal((await peertubeDisconnect()).status, 200);
  assert.equal(d[0]!.url, "http://stream-api.test/peertube/disconnect");
});
