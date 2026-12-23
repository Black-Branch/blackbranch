// POST /api/support/message, RUN: the help desk is told the asker is a Supporter when they hold ANY
// tier (a Gold subscriber is one too), and not when they hold none. Sign-in, identity, the database
// and stream-api are stubs; the route is the real one. Made-up people only.
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../../lib/testStubs.ts";

const S = { tier: null as string | null, sent: [] as { account: { supporter: boolean } }[] };
(globalThis as unknown as { __supportFlag: typeof S }).__supportFlag = S;
const G = "globalThis.__supportFlag";

stubModules({
  "@/lib/db": `export default { query: async () => ({ rows: [] }) };`,
  "@/app/lib/authGuard": `export async function requireUser() { return "@help-asker:site.test"; }`,
  "@/app/lib/chatIdentity": `export async function getChatIdentity() { return { username: "asker" }; }`,
  "@/app/lib/entitlements": `export const getActiveTier = async () => ${G}.tier;`,
  "@/app/lib/streamApi": `export async function streamApiFetch(_p, init) { ${G}.sent.push(JSON.parse(init.body)); return Response.json({ text: "ok" }); }`,
  "next/server": `export class NextRequest {}`,
});

const { POST } = await import("./route.ts");
const ask = async () => {
  await POST(new Request("https://site.test/api/support/message", { method: "POST", body: JSON.stringify({ text: "Am I subscribed?" }) }) as never);
  return S.sent.at(-1)?.account.supporter;
};

test("any tier is a Supporter to the help desk; no tier is not", async () => {
  S.tier = "t_gold";
  assert.equal(await ask(), true);
  S.tier = "supporter";
  assert.equal(await ask(), true);
  S.tier = null;
  assert.equal(await ask(), false);
});
