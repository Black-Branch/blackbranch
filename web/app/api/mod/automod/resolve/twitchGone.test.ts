// POST /api/mod/automod/resolve for a Twitch hold, RUN: the real route with the database, sign-in,
// the broadcaster token, stream-api, the origin delete, the delivery ledger and Twitch stubbed at
// their seams. Twitch answers a hold that expired, or was already allowed or denied, with a 404 or
// with a 400 whose body says "message-status": both are "gone" — the moderator is told the hold
// expired and the row leaves the bar (410), or that it was resolved meanwhile (409). Any other
// refusal stays "twitch_rejected" (502) with the row still pending.
//
// Run: systemd-run --user --scope -p MemoryMax=6G env -u DATABASE_URL -u DB_PASSWORD npx tsx --test app/api/mod/automod/resolve/twitchGone.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { stubModules } from "../../../../lib/testStubs.ts";

type Row = {
  id: number; twitch_msg_id: string | null; source: string; status: string; platform: string | null;
  user_id: string | null; user_name: string | null; text: string; matrix_id: string | null; site_msg_id: number | null;
};
const S = {
  row: null as Row | null,
  /** What the re-read after Twitch's refusal sees (another mod, or Twitch's own view, resolved it). */
  reread: null as string | null,
  twitch: { status: 200, body: "" },
  arms: [] as Record<string, unknown>[],
  deletes: [] as number[],
  deliveries: [] as [string, string, unknown][],
  /** How many arm calls stream-api had seen when Twitch was asked. */
  armsAtTwitch: -1,
};
(globalThis as unknown as { __gone: typeof S }).__gone = S;
const G = "globalThis.__gone";

const STREAM_API = `export async function streamApiFetch(path, init) {
    if (path === "/chat/echo-copies") { ${G}.arms.push(JSON.parse(init.body)); return new Response(null, { status: 202 }); }
    return new Response("{}", { status: 404 });
  }
  export const streamApiBase = () => "http://stream-api.test";`;

stubModules({
  "@/lib/db": `export default { query: async (sql, params = []) => {
      const s = ${G};
      if (/^\\s*SELECT twitch_msg_id/.test(sql)) return { rows: s.row && s.row.id === params[0] ? [{ ...s.row }] : [] };
      if (/^\\s*SELECT status FROM site\\.automod_held/.test(sql)) {
        if (s.reread) s.row.status = s.reread;
        return { rows: [{ status: s.row.status }] };
      }
      if (/UPDATE site\\.automod_held SET status = 'expired'/.test(sql)) {
        if (s.row.status === "pending") s.row.status = "expired";
        return { rows: [], rowCount: 1 };
      }
      if (/UPDATE site\\.automod_held SET status = \\$2/.test(sql)) { s.row.status = params[1]; return { rows: [], rowCount: 1 }; }
      return { rows: [] };
    } };`,
  "@/app/lib/admin": `export async function requireMod() { return "@mod:site.test"; }
    export async function assertCanModerate() { return null; }`,
  "@/app/lib/modTargets": `export async function heldLineSubject() { return null; }`,
  "@/app/lib/platformRetry": `export async function bannedNow() { return false; }`,
  "@/app/lib/platformMod/shared": `export async function getBroadcasterToken() { return { token: "tok-made-up", actorPlatformId: "9001" }; }`,
  "@/app/lib/twitch": `export const twitchClientId = () => "client-made-up";`,
  "@/app/lib/streamApi": STREAM_API,
  "./streamApi.ts": STREAM_API,
  "@/app/lib/siteMessageDelete": `export async function deleteSiteMessageEverywhere(_mod, id) { ${G}.deletes.push(id); }`,
  "@/app/lib/instanceAdminView": `export const sameOriginRequest = (h) => h.get("sec-fetch-site") === "same-origin";`,
  "@/app/lib/modlog": `export async function appendModLog() {}`,
  "@/app/lib/deliveries": `export async function recordDelivery(path, outcome, d) { ${G}.deliveries.push([path, outcome, d]); }`,
  "next/server": `export class NextRequest {}`,
});

const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL) => {
  if (String(url) === "https://api.twitch.tv/helix/moderation/automod/message") {
    S.armsAtTwitch = S.arms.length;
    return new Response(S.twitch.body, { status: S.twitch.status });
  }
  return new Response("not in this test", { status: 599 });
}) as typeof fetch;
test.after(() => { globalThis.fetch = realFetch; });

const { POST } = await import("./route.ts");

/** Twitch's real answer (production, 2026-12-19) to an Allow of a hold past its window. */
const GONE_400 = JSON.stringify({ error: "Bad Request", status: 400,
  message: "message-status attempted to update a message status that was either already set or the new status was invalid" });

function linkedRow(): Row {
  return { id: 41, twitch_msg_id: "twitch-held-1", source: "twitch", status: "pending", platform: "twitch",
    user_id: "4242", user_name: "Robin", text: "a made-up line", matrix_id: null, site_msg_id: 700 };
}
async function resolve(action: "allow" | "deny") {
  const req = new Request("http://site.test/api/mod/automod/resolve", {
    method: "POST", headers: { "sec-fetch-site": "same-origin" }, body: JSON.stringify({ id: 41, action }),
  });
  const res = await POST(req as never);
  return { status: res.status, json: await res.json().catch(() => null) as Record<string, unknown> | null };
}
test.beforeEach(() => {
  S.row = linkedRow(); S.reread = null; S.twitch = { status: 200, body: "" };
  S.arms = []; S.deletes = []; S.deliveries = []; S.armsAtTwitch = -1;
});

test("Allow Twitch accepts: stream-api is armed before Twitch is asked, and the arm stays", async () => {
  const r = await resolve("allow");
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(S.armsAtTwitch, 1, "Twitch was asked before the copy was armed");
  assert.deepEqual(S.arms, [{ nativeMsgId: 700, heldCopy: { platform: "twitch", platformUserId: "4242", message: "a made-up line" } }]);
  assert.equal(S.row!.status, "allowed");
  assert.deepEqual(S.deliveries, [["automod/twitch", "ok", {}]]);
});

test("Allow of a hold past its window (Twitch 400 message-status): told it expired, the row leaves the bar, the arm is taken back", async () => {
  S.twitch = { status: 400, body: GONE_400 };
  const r = await resolve("allow");
  assert.equal(r.status, 410, JSON.stringify(r.json));
  assert.deepEqual(r.json, { error: "expired" });
  assert.equal(S.row!.status, "expired", "the row stays on the bar");
  assert.deepEqual(S.arms.map((a) => a.cancel === true), [false, true], "the arm was not taken back, once");
  assert.deepEqual(S.deliveries, [["automod/twitch", "refused", { code: "http_400" }]]);
  assert.deepEqual(S.deletes, []);
});

test("Deny of a linked hold past its window: the origin is deleted once and the answer says so", async () => {
  S.twitch = { status: 400, body: GONE_400 };
  const r = await resolve("deny");
  assert.equal(r.status, 410, JSON.stringify(r.json));
  assert.deepEqual(r.json, { error: "expired", originDeleted: true });
  assert.deepEqual(S.deletes, [700]);
  assert.equal(S.row!.status, "expired");
  assert.equal(S.arms.length, 0, "a Deny armed a copy");
});

test("resolved meanwhile (the re-read sees denied): already_resolved, nothing deleted", async () => {
  S.twitch = { status: 400, body: GONE_400 };
  S.reread = "denied";
  const r = await resolve("deny");
  assert.equal(r.status, 409, JSON.stringify(r.json));
  assert.deepEqual(r.json, { error: "already_resolved", status: "denied" });
  assert.deepEqual(S.deletes, []);
  assert.equal(S.row!.status, "denied");
});

test("any other 400 stays twitch_rejected: the row is still pending, nothing deleted, unexplained", async () => {
  S.twitch = { status: 400, body: JSON.stringify({ error: "Bad Request", status: 400, message: "The user_id field is required." }) };
  const r = await resolve("deny");
  assert.equal(r.status, 502, JSON.stringify(r.json));
  assert.deepEqual(r.json, { error: "twitch_rejected", status: 400 });
  assert.equal(S.row!.status, "pending");
  assert.deepEqual(S.deletes, []);
  assert.deepEqual(S.deliveries, [["automod/twitch", "unexplained", { code: "http_400" }]]);
  // The same refusal of an Allow: Twitch posts nothing, so the arm is taken back.
  const allow = await resolve("allow");
  assert.equal(allow.status, 502);
  assert.equal(S.row!.status, "pending");
  assert.deepEqual(S.arms.map((a) => a.cancel === true), [false, true]);
});

test("a 404 behaves as before: expired, the row leaves the bar, refused", async () => {
  S.twitch = { status: 404, body: "" };
  const r = await resolve("allow");
  assert.equal(r.status, 410, JSON.stringify(r.json));
  assert.equal(S.row!.status, "expired");
  assert.deepEqual(S.deliveries, [["automod/twitch", "refused", { code: "http_404" }]]);
  assert.deepEqual(S.arms.map((a) => a.cancel === true), [false, true]);
});
