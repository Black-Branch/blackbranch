// GET /api/admin/captions, RUN: the real route with the admin check and stream-api stubbed at their
// module seams. The Live subtitles card gets this stream's translation spend and the last stream's
// after-stream text spend, each against its cap, as stream-api reports them.
//
// Run: node --test app/api/admin/captions/route.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import "../../../lib/testTsx.ts";

type State = { answer: unknown; status: number; admin: boolean };
const S: State = { answer: null, status: 200, admin: true };
(globalThis as unknown as { __captionsAdminTest: State }).__captionsAdminTest = S;
const G = "globalThis.__captionsAdminTest";

const STUBS: Record<string, string> = {
  "@/app/lib/instanceAdminServer": `
    export async function requireAdminResponse() { return ${G}.admin ? "@ada:site.test" : new Response("no", { status: 403 }); }`,
  "@/app/lib/streamApi": `export async function streamApiFetch(path) {
      if (path !== "/captions/translate") throw new Error("unexpected " + path);
      return Response.json(${G}.answer, { status: ${G}.status });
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

const { GET } = await import("./route.ts");

test.beforeEach(() => { S.admin = true; S.status = 200; S.answer = null; });

test("the card gets the after-stream text's spend on the last stream and its cap beside the live spend", async () => {
  S.answer = { spentUsd: 0.12, capUsd: 1, capped: false, priced: true, after: { spentUsd: 1.5, capUsd: 2 } };
  const res = await GET();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { on: true, spentUsd: 0.12, capUsd: 1, capped: false, priced: true, after: { spentUsd: 1.5, capUsd: 2 } });
});

test("no transcript yet, or an older stream-api that does not report it: no after-stream figure", async () => {
  for (const after of [null, undefined, { spentUsd: "1" }]) {
    S.answer = { spentUsd: 0, capUsd: 1, capped: false, priced: false, after };
    assert.equal((await (await GET()).json()).after, null);
  }
});

test("the module off reads as off; a caller who is not an admin is refused", async () => {
  S.status = 404;
  S.answer = { error: "not found" };
  assert.deepEqual(await (await GET()).json(), { on: false });
  S.admin = false;
  assert.equal((await GET()).status, 403);
});
