// POST /api/admin/chat/gifs, RUN: the real route with the database, the admin check and stream-api
// stubbed at their module seams. Whatever the Admin Panel changed (who may send, the gap, the rating)
// is told to stream-api as stored, so its `chat_settings` frame moves chats already open
// (stream-api/chat-settings.test.js proves the frame; chatGifs.render.test.ts the page's copy).
//
// Run: node --test app/api/admin/chat/gifs/route.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import "../../../../lib/testTsx.ts";

type State = { row: { gif_mode: string; gif_gap_seconds: number; gif_rating: string }; told: unknown[]; admin: boolean };
const S: State = { row: { gif_mode: "subscribers", gif_gap_seconds: 30, gif_rating: "pg" }, told: [], admin: true };
(globalThis as unknown as { __gifAdminTest: State }).__gifAdminTest = S;
const G = "globalThis.__gifAdminTest";

const STUBS: Record<string, string> = {
  "@/lib/db": `export default { query: async (sql, p) => {
      const s = ${G};
      if (/INSERT INTO site\\.chat_settings/.test(sql)) {
        s.row = { gif_mode: p[0] ?? s.row.gif_mode, gif_gap_seconds: p[1] ?? s.row.gif_gap_seconds, gif_rating: p[2] ?? s.row.gif_rating };
        return { rows: [] };
      }
      return { rows: [s.row] };
    } };`,
  "@/app/lib/instanceAdminServer": `
    export async function requireAdminResponse() { return ${G}.admin ? "@ada:site.test" : new Response("no", { status: 403 }); }
    export async function requireAdminMutation() { return ${G}.admin ? "@ada:site.test" : new Response("no", { status: 403 }); }`,
  "@/app/lib/streamApi": `export async function streamApiFetch(path, init) {
      ${G}.told.push({ path, body: JSON.parse(init.body) });
      return Response.json({ ok: true });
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

const { POST } = await import("./route.ts");
const post = (body: unknown) => POST(new Request("http://site.test/api/admin/chat/gifs", { method: "POST", body: JSON.stringify(body) }));

test.beforeEach(() => { S.told = []; S.admin = true; S.row = { gif_mode: "subscribers", gif_gap_seconds: 30, gif_rating: "pg" }; });

test("a changed gap, rating or mode is told to stream-api, as stored, and only what changed", async () => {
  assert.equal((await post({ gifGapSeconds: 45 })).status, 200);
  assert.equal((await post({ gifRating: "g" })).status, 200);
  assert.equal((await post({ gifMode: "everyone", gifRating: "pg-13" })).status, 200);
  assert.deepEqual(S.told, [
    { path: "/chat/settings", body: { gifGapSeconds: 45 } },
    { path: "/chat/settings", body: { gifRating: "g" } },
    { path: "/chat/settings", body: { gifMode: "everyone", gifRating: "pg-13" } },
  ]);
});

test("a refused change, or a caller who is not an admin, tells stream-api nothing", async () => {
  assert.equal((await post({ gifGapSeconds: 99999 })).status, 400);
  assert.equal((await post({})).status, 400);
  S.admin = false;
  assert.equal((await post({ gifRating: "g" })).status, 403);
  assert.deepEqual(S.told, []);
});
