// The Patreon setup card's two guards (task 85, item 2): a value pasted into the wrong one of the
// three client inputs is refused at Save with the sentence that names the right one, and a refusal
// by Patreon is said as WHICH value it refused, from Patreon's fixed OAuth error code — never its text.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { patreonPairRefusal, patreonRefusalWords } from "./patreonSetup.ts";

const stored = (m: Record<string, string | null>) => (k: string) => m[k] ?? null;
const SET = stored({ "patreon.clientId": "client-id-value", "patreon.clientSecret": "client-secret-value", "patreon.creatorRefreshToken": "refresh-token-value" });

test("from the right state, pasting one box's saved value into another is refused at the first press: it names the right box first, then the swap", () => {
  const secret = patreonPairRefusal("patreon.creatorRefreshToken", "client-secret-value", SET);
  assert.ok(secret, "the client secret pasted as the refresh token");
  assert.match(secret!, /^Not saved: this is the value already saved as the client secret, so copy the one labeled Creator's Refresh Token .+ and paste that here instead\. Only if the two were saved the wrong way round, press Save again to keep this one here, then save the client secret in its own box\.$/);
  assert.ok(secret!.indexOf("paste that here instead") < secret!.indexOf("wrong way round"), "the likely case first, the swap second");
  assert.doesNotMatch(secret!, /Clear/, "never a Clear the owner cannot guess");
  assert.match(patreonPairRefusal("patreon.creatorRefreshToken", "  client-id-value\n", SET) ?? "", /saved as the client id, so copy the one labeled Creator's Refresh Token/);
  assert.match(patreonPairRefusal("patreon.clientSecret", "refresh-token-value", SET) ?? "", /saved as the creator refresh token, so copy the one labeled Client Secret/);
  assert.match(patreonPairRefusal("patreon.clientId", "refresh-token-value", SET) ?? "", /saved as the creator refresh token, so copy the one labeled Client ID/);
});

test("a real, different value is saved; nothing stored to compare with is not a refusal; other keys are never judged", () => {
  assert.equal(patreonPairRefusal("patreon.creatorRefreshToken", "a-new-refresh-token", SET), null);
  assert.equal(patreonPairRefusal("patreon.creatorRefreshToken", "client-secret-value", stored({})), null);
  assert.equal(patreonPairRefusal("patreon.webhookSecret", "client-secret-value", SET), null);
  assert.equal(patreonPairRefusal("patreon.clientId", "client-id-value", SET), null, "saving the same id again is fine");
  assert.equal(patreonPairRefusal("patreon.creatorRefreshToken", "", SET), null, "an empty value is the schema's to judge");
});

// ── The owner's seat: three boxes, every state they can be in (the reviewer's should-fix) ─────────
// Values: the client's three right ones (I, S, R), an old wrong value (X) and empty. A move is one
// Save of a right value into one box; a "second press" is the same Save repeated after a refusal.
const KEYS = ["patreon.clientId", "patreon.clientSecret", "patreon.creatorRefreshToken"] as const;
const RIGHT = ["value-I", "value-S", "value-R"];
const POOL = [...RIGHT, "value-X", ""];
type State = readonly [string, string, string];
const readOf = (st: State) => (k: string) => st[KEYS.indexOf(k as (typeof KEYS)[number])] || null;
const allStates: State[] = POOL.flatMap((a) => POOL.flatMap((b) => POOL.map((c) => [a, b, c] as const)));
/** Every state one Save reaches from `st`: [next, presses needed]. */
function moves(st: State): { next: State; presses: 1 | 2 }[] {
  const out: { next: State; presses: 1 | 2 }[] = [];
  for (let i = 0; i < 3; i++) for (const v of RIGHT) {
    if (st[i] === v) continue;
    const next = [...st] as unknown as [string, string, string]; next[i] = v;
    if (patreonPairRefusal(KEYS[i]!, v, readOf(st)) === null) out.push({ next, presses: 1 });
    else if (patreonPairRefusal(KEYS[i]!, v, readOf(st), { again: true }) === null) out.push({ next, presses: 2 });
  }
  return out;
}
const key = (st: State) => st.join("|");
/** The way from `st` to the right state with the fewest second presses, then the fewest Saves
 *  (Dijkstra over the 125 states), or null when there is none. */
function path(st: State): { saves: number; seconds: number } | null {
  const goal = RIGHT.join("|");
  const best = new Map([[key(st), { saves: 0, seconds: 0 }]]);
  const open: State[] = [st];
  const cost = (c: { saves: number; seconds: number }) => c.seconds * 1000 + c.saves;
  const done = new Set<string>();
  while (open.length) {
    open.sort((a, b) => cost(best.get(key(a))!) - cost(best.get(key(b))!));
    const cur = open.shift()!;
    if (done.has(key(cur))) continue;
    done.add(key(cur));
    const at = best.get(key(cur))!;
    if (key(cur) === goal) return at;
    for (const m of moves(cur)) {
      const c = { saves: at.saves + 1, seconds: at.seconds + (m.presses === 2 ? 1 : 0) };
      const was = best.get(key(m.next));
      if (!was || cost(c) < cost(was)) { best.set(key(m.next), c); open.push(m.next); }
    }
  }
  return null;
}

test("table: from EVERY state the three boxes can be in, plain Saves (no Clear) reach the right state", () => {
  assert.equal(allStates.length, 125, "vacuity: every state");
  const stuck = allStates.filter((st) => path(st) === null);
  assert.deepEqual(stuck, []);
});

test("table: the case found on production (the secret saved in both boxes) and every state with a duplicate are fixed with first presses only", () => {
  const prod: State = ["value-I", "value-S", "value-S"];
  assert.deepEqual(path(prod), { saves: 1, seconds: 0 }, "save the refresh token: done");
  // Saving the correct secret again first is not refused either (the reviewer's trap).
  assert.equal(patreonPairRefusal("patreon.clientSecret", "value-S", readOf(prod)), null);
  // Every state where two boxes share a value needs no second press at all.
  for (const st of allStates) {
    const filled = st.filter(Boolean);
    if (new Set(filled).size === filled.length) continue;
    assert.equal(path(st)?.seconds, 0, key(st));
  }
});

test("table: a swap (two boxes holding each other's values) takes one second press, said by the sentence; that is the only kind of state that needs one", () => {
  const swap: State = ["value-I", "value-R", "value-S"];
  const first = patreonPairRefusal("patreon.clientSecret", "value-S", readOf(swap));
  assert.match(first ?? "", /press Save again to keep this one here, then save the creator refresh token in its own box/);
  assert.deepEqual(path(swap), { saves: 2, seconds: 1 });
  for (const st of allStates) {
    if ((path(st)?.seconds ?? 0) === 0) continue;
    // Some box holds another box's right value, and no two boxes share one: a swap, nothing else.
    const misplaced = st.some((v, i) => RIGHT.includes(v) && RIGHT[i] !== v);
    const filled = st.filter(Boolean);
    assert.ok(misplaced && new Set(filled).size === filled.length, key(st));
  }
});

test("table: from the right state every paste of one box's value into another is refused at the first press", () => {
  const right: State = ["value-I", "value-S", "value-R"];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    if (i === j) continue;
    assert.ok(patreonPairRefusal(KEYS[i]!, right[j]!, readOf(right)), `${KEYS[j]} pasted into ${KEYS[i]}`);
  }
});

test("the second press is remembered as a hash, for that box and that value only, for ten minutes", async () => {
  const { createSaveMemory } = await import("./patreonSaveMemory.ts");
  let t = 0;
  const m = createSaveMemory(() => t);
  assert.equal(m.again("patreon.clientSecret", "value-S"), false);
  m.refusedNow("patreon.clientSecret", "value-S");
  assert.equal(m.again("patreon.clientSecret", " value-S "), true);
  assert.equal(m.again("patreon.clientSecret", "value-R"), false, "another value is a first press");
  assert.equal(m.again("patreon.creatorRefreshToken", "value-S"), false, "another box is a first press");
  t += 10 * 60_000 + 1;
  assert.equal(m.again("patreon.clientSecret", "value-S"), false, "past the window: a first press again");
  m.refusedNow("patreon.clientSecret", "value-S");
  m.saved("patreon.clientSecret");
  assert.equal(m.again("patreon.clientSecret", "value-S"), false, "a save ends it");
  const src = readFileSync(join(process.cwd(), "app", "lib", "subscriptions", "patreonSaveMemory.ts"), "utf8");
  assert.match(src, /createHash\("sha256"\)/, "only a hash is kept");
});

test("one memory per process, held on globalThis: a second copy of the module (a route bundled apart) sees the first press", async () => {
  const a = await import("./patreonSaveMemory.ts");
  const b = await import(`./patreonSaveMemory.ts?copy=${Date.now()}`);
  assert.notEqual(a, b, "vacuity: two module instances");
  a.patreonSaveMemory.refusedNow("patreon.clientSecret", "value-shared");
  assert.equal(b.patreonSaveMemory.again("patreon.clientSecret", "value-shared"), true);
  a.patreonSaveMemory.saved("patreon.clientSecret");
  assert.equal(b.patreonSaveMemory.again("patreon.clientSecret", "value-shared"), false);
});

test("Patreon's refusal, said by its fixed code: invalid_grant = the refresh token, invalid_client = the client id or secret", () => {
  const grant = patreonRefusalWords({ code: "invalid_grant" });
  assert.match(grant, /refresh token/);
  assert.doesNotMatch(grant, /client secret/);
  const client = patreonRefusalWords({ code: "invalid_client" });
  assert.match(client, /client id/);
  assert.match(client, /client secret/);
  assert.match(patreonRefusalWords({ code: "unauthorized_client" }), /client id/);
  const other = patreonRefusalWords({ code: null });
  assert.match(other, /client or the creator token/, "no code: the old sentence, both named");
  for (const w of [grant, client, other]) assert.doesNotMatch(w, /free text|description/i);
});

test("wiring: Save runs the check before the value goes to stream-api, and the tiers card says the refusal by its code", () => {
  const server = readFileSync(join(process.cwd(), "app", "lib", "instanceAdminServer.ts"), "utf8");
  const fn = server.slice(server.indexOf("export async function writeInstanceValue"));
  const check = fn.indexOf("patreonPairRefusal("), send = fn.indexOf("return forward(");
  assert.ok(check > 0 && send > 0 && check < send, "the pair check comes before the write");
  assert.match(fn, /again: patreonSaveMemory\.again\(key, parsed\.value\)/, "the second press is read from the memory");
  assert.ok(fn.indexOf("patreonSaveMemory.refusedNow(") > check && fn.indexOf("patreonSaveMemory.refusedNow(") < send, "a refusal is remembered before anything is written");
  const tiers = readFileSync(join(process.cwd(), "app", "api", "admin", "patreon", "tiers", "route.ts"), "utf8");
  assert.match(tiers, /patreonRefusalWords\(e\)/);
  assert.match(tiers.trimEnd(), /\}$/, "vacuity: the route was read to its end");
  assert.match(server.trimEnd(), /\}$/, "vacuity: the server file was read to its end");
});
