// GET/POST /api/admin/stream/chapters, RUN: the real route with the admin check, the past streams
// list and the store stubbed at their module seams (the store itself: streamChapters.db.test.ts).
// Admins only, both ways; the card's streams are the site's own, newest first; a refused block is
// answered in one line with nothing stored; an empty box clears.
//
// Run: node --test app/api/admin/stream/chapters/route.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import "../../../../lib/testTsx.ts";

type State = { admin: boolean; stored: { target: unknown; block: string }[] };
const S: State = { admin: true, stored: [] };
(globalThis as unknown as { __chaptersAdminTest: State }).__chaptersAdminTest = S;
const G = "globalThis.__chaptersAdminTest";

const STUBS: Record<string, string> = {
  "@/app/lib/instanceAdminServer": `
    const gate = () => ${G}.admin ? "@ada:site.test" : Response.json({ error: "admins only" }, { status: 403 });
    export async function requireAdminResponse() { return gate(); }
    export async function requireAdminMutation() { return gate(); }`,
  "@/app/lib/pastStreamsServer": `export async function pastStreams() {
      return [
        { id: "stream:sa-2", streamId: "sa-2", title: "A made-up newer stream", when: "Dec 2", duration: "1:00:00" },
        { id: "sa-mirror", title: "An older mirror row", when: "Oct 1", duration: null },
        { id: "stream:sa-1", streamId: "sa-1", title: "A made-up older stream", when: "Dec 1", duration: "2:00:00" },
      ];
    }`,
  "@/app/lib/streamChaptersServer": `
    export async function chaptersBlockOnSite(id) { return id === "sa-2" ? "0:00 Opening\\n10:00 Middle\\n20:00 End" : null; }
    export async function storeChapters(target, block) {
      if (target.streamId !== "sa-2") return null;
      ${G}.stored.push({ target, block });
      return { streamId: "sa-2", stored: block.trim() ? 3 : 0, pieces: 0, written: 0 };
    }`,
};
type Hooks = {
  resolve(s: string, c: unknown, next: (s: string, c: unknown) => { url: string }): { url: string; shortCircuit?: boolean };
  load(u: string, c: unknown, next: (u: string, c: unknown) => unknown): unknown;
};
(nodeModule as unknown as { registerHooks: (h: Hooks) => void }).registerHooks({
  resolve(specifier, context, next) {
    return specifier in STUBS ? { url: `stub:${specifier}`, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    return url.startsWith("stub:") ? { format: "module", source: STUBS[url.slice(5)], shortCircuit: true } : next(url, context);
  },
});

const { GET, POST } = await import("./route.ts");
const URL_ = "http://site.test/api/admin/stream/chapters";
const post = (body: unknown) => POST(new Request(URL_, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));

test.beforeEach(() => { S.admin = true; S.stored = []; });

test("the card's streams are the site's own past streams, newest first, by date and title", async () => {
  const res = await GET(new Request(URL_));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { streams: [
    { streamId: "sa-2", title: "A made-up newer stream", when: "Dec 2" },
    { streamId: "sa-1", title: "A made-up older stream", when: "Dec 1" },
  ] });
  assert.deepEqual(await (await GET(new Request(`${URL_}?stream=sa-2`))).json(), { block: "0:00 Opening\n10:00 Middle\n20:00 End" });
  assert.equal((await GET(new Request(`${URL_}?stream=sa-nobody`))).status, 404);
});

test("Save stores the block by stream id; an empty box clears; a block that is not a chapter list is refused in one line", async () => {
  const block = "0:00 Opening\n12:30 Middle\n1:05:00 End";
  const ok = await post({ streamId: "sa-2", block });
  assert.equal(ok.status, 200);
  assert.deepEqual(S.stored, [{ target: { streamId: "sa-2" }, block }]);
  assert.equal((await post({ streamId: "sa-2", block: "" })).status, 200);
  assert.equal(S.stored.at(-1)?.block, "");
  const refused = await post({ streamId: "sa-2", block: "0:00 Only one line" });
  assert.equal(refused.status, 422);
  assert.match(String(((await refused.json()) as { error: string }).error), /three chapters/);
  assert.equal(S.stored.length, 2);
  assert.equal((await post({ streamId: "sa-nobody", block })).status, 404);
  assert.equal((await post({ block })).status, 400);
});

test("a caller who is not an admin is refused both ways, and nothing is stored", async () => {
  S.admin = false;
  assert.equal((await GET(new Request(URL_))).status, 403);
  assert.equal((await GET(new Request(`${URL_}?stream=sa-2`))).status, 403);
  assert.equal((await post({ streamId: "sa-2", block: "" })).status, 403);
  assert.deepEqual(S.stored, []);
});
