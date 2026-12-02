// The Matrix media relay, RUN (security read S7): 24 slots served the whole site, so one account —
// on an outside homeserver that trickles its answers — or one address could hold all of them and
// every avatar and picture on the site would wait out the queue. Each account and each address
// now holds at most a third. The homeserver is a stand-in that hangs until the test lets it go.
// Run: systemd-run --user --scope -p MemoryMax=8G --quiet env -u DATABASE_URL node --test 'app/api/matrix/media/[...path]/fairness.test.ts'
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../../../lib/testStubs.ts";
import { PEER_HEADER } from "../../../../lib/rateLimit.ts";

type Pending = { url: string; who: string; answer: (r: Response) => void };
const S = { pending: [] as Pending[], user: null as string | null };
(globalThis as unknown as { __mediaFair: typeof S }).__mediaFair = S;
const G = "globalThis.__mediaFair";

stubModules({
  "@/auth": `export async function auth() { const u = ${G}.user; return u ? { user: { id: u } } : null; }`,
  "@/app/lib/matrixSession": `export async function getMatrixSession() {
      const u = ${G}.user; return u ? { accessToken: "tok-" + u, homeserver: "https://hs.test" } : null; }`,
  "@/app/lib/homeserverFetch": `export function homeserverFetch(url, init) {
      const s = ${G}; const auth = init?.headers?.Authorization;
      const who = auth ? auth.replace("Bearer tok-", "") : "anon";
      return new Promise((answer) => s.pending.push({ url: String(url), who, answer })); }`,
  "@/app/lib/installValues": `export const installValue = () => "https://site.test";`,
  "@/app/lib/matrixConfig": `export const matrixBaseUrl = () => "https://hs.test";`,
  "@/app/lib/federatedSignInSwitch": `export const federatedPolicyVersion = () => "p1";`,
});

const { GET } = await import("./route.ts");
const tick = () => new Promise((r) => setTimeout(r, 20));

function ask(user: string | null, peer: string, n: number): Promise<Response> {
  S.user = user;
  const req = new Request(`https://site.test/api/matrix/media/thumbnail/hs.test/m${n}?width=32`, { headers: { [PEER_HEADER]: peer } });
  Object.defineProperty(req, "nextUrl", { value: new URL(req.url) });
  return GET(req as never, { params: Promise.resolve({ path: ["thumbnail", "hs.test", `m${n}`] }) });
}
const holding = (who: string) => S.pending.filter((p) => p.who === who).length;
async function finishAll(answers: Promise<Response>[]) {
  while (S.pending.length) { S.pending.shift()!.answer(new Response(null, { status: 404 })); await tick(); }
  await Promise.all(answers);
}

test("one account from many addresses holds eight slots; another viewer is served at once", async () => {
  const flood = Array.from({ length: 40 }, (_, i) => ask("@slow:outside.test", `198.51.100.${i}`, i));
  await tick();
  assert.equal(holding("@slow:outside.test"), 8, "one account took more than its share of the relay");
  const viewer = ask("@viewer:site.test", "203.0.113.5", 999);
  await tick();
  assert.equal(holding("@viewer:site.test"), 1, "another viewer's avatar waited behind one account");
  await finishAll([...flood, viewer]);
});

test("one address, signed out or with many accounts, holds eight slots", async () => {
  const flood = [
    ...Array.from({ length: 20 }, (_, i) => ask(null, "198.51.100.200", i)),
    ...Array.from({ length: 20 }, (_, i) => ask(`@a${i}:outside.test`, "198.51.100.200", 100 + i)),
  ];
  await tick();
  assert.equal(S.pending.length, 8, "one address took more than its share of the relay");
  const viewer = ask(null, "203.0.113.6", 998);
  await tick();
  assert.equal(S.pending.length, 9, "a signed-out viewer elsewhere waited behind one address");
  assert.ok(S.pending.at(-1)!.url.includes("/m998"), "the ninth fetch is not the other viewer's");
  await finishAll([...flood, viewer]);
});

test("a chat screen's avatars from one viewer all load: the rest queue on the viewer's own share", async () => {
  const screen = Array.from({ length: 150 }, (_, i) => ask("@viewer:site.test", "203.0.113.7", i).then(async (r) => {
    await r.arrayBuffer();
    return r.status;
  }));
  await tick();
  assert.equal(S.pending.length, 8);
  while (S.pending.length) {
    S.pending.shift()!.answer(new Response("png", { headers: { "content-type": "image/png" } }));
    await tick();
  }
  assert.deepEqual([...new Set(await Promise.all(screen))], [200], "a viewer's own avatar was refused");
});
