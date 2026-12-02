// The GIF relay, RUN (security read S7): it needs no sign-in, so before this one caller holding
// all twelve of the site's slots — requests to an allowed GIF host it simply never finishes
// reading — left every other viewer's GIFs waiting out the queue and failing. Each address now
// holds at most a third of the slots; its other requests wait on its own queue, not the site's.
// The upstream fetch is a stand-in that hangs until the test lets it go: no network.
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet env -u DATABASE_URL node --test app/api/matrix/media/gif/fairness.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../../../lib/testStubs.ts";
import { PEER_HEADER } from "../../../../lib/rateLimit.ts";

stubModules({
  "@/app/lib/installValues": `export const installValue = () => "https://site.test";`,
});

type Pending = { url: string; peer: string | null; answer: (r: Response) => void };
const pending: Pending[] = [];
let currentPeer: string | null = null;
globalThis.fetch = ((url: string) => new Promise<Response>((answer) => {
  pending.push({ url: String(url), peer: currentPeer, answer });
})) as typeof fetch;

const { GET } = await import("./route.ts");
const tick = () => new Promise((r) => setTimeout(r, 20));

function ask(peer: string, n: number): Promise<Response> {
  const u = `https://static.klipy.com/ii/clip${n}.mp4`;
  const req = new Request(`https://site.test/api/matrix/media/gif?u=${encodeURIComponent(u)}`, { headers: { [PEER_HEADER]: peer } });
  // NextRequest's nextUrl, as the route reads it.
  Object.defineProperty(req, "nextUrl", { value: new URL(req.url) });
  currentPeer = peer;
  return GET(req as never);
}

const finishAll = async (answers: Promise<Response>[]) => {
  while (pending.length) { pending.shift()!.answer(new Response(null, { status: 404 })); await tick(); }
  await Promise.all(answers);
};

test("one address that never lets go holds four slots; another viewer's GIF is fetched at once", async () => {
  const flood = Array.from({ length: 30 }, (_, i) => ask("198.51.100.7", i));
  await tick();
  assert.equal(pending.filter((p) => p.peer === "198.51.100.7").length, 4, "one address took more than its share of the relay");
  const viewer = ask("203.0.113.20", 99);
  await tick();
  assert.equal(pending.filter((p) => p.peer === "203.0.113.20").length, 1, "the other viewer's GIF waited behind the flood");
  await finishAll([...flood, viewer]);
});

test("a normal page's GIFs from one viewer all load: a long room queues on its own share, none refused", async () => {
  // The community timeline renders up to 200 rows, each GIF preloading at once.
  // The browser reads each GIF to its end, which is what gives its slot back.
  const page = Array.from({ length: 200 }, (_, i) => ask("203.0.113.30", i).then(async (r) => {
    await r.arrayBuffer();
    return r.status;
  }));
  await tick();
  assert.equal(pending.length, 4);
  let served = 0;
  while (pending.length) {
    pending.shift()!.answer(new Response("gif", { headers: { "content-type": "video/mp4" } }));
    served++;
    await tick();
  }
  const statuses = await Promise.all(page);
  assert.equal(served, 200);
  assert.deepEqual([...new Set(statuses)], [200], "a viewer's own GIF was refused");
});
