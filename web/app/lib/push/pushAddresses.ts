// A person's own push addresses (an ntfy topic; ntfyTarget.ts) and their quiet hours — the
// notification settings that are the PERSON'S, not one browser's. Pure over `query` and the
// transport; pushServer.ts wires the real ones. The account comes from the session, never the body.
//
// An address is used for real notifications only once the person typed back the code its test
// carried: proof they can read that topic, so nobody can aim the site at an address they cannot see
// and leave it there. Before that, the only thing ever sent to it is a test, and tests are capped —
// one per address per TEST_GAP_MS, TESTS_PER_DAY per person (kept on the person's row, so removing
// and adding again does not reset it), SITE_TESTS_PER_HOUR per process. At most MAX_ADDRESSES per
// account. The code is stored only as a hash, expires, and allows CODE_TRIES guesses. The access
// token is sealed (tokenCrypto) and never goes back out; every failure a person sees is a fixed
// sentence.

import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { ntfyAddress, ntfyToken, addressReason, type AddressTransport } from "./ntfyTarget.ts";
import { PUSH_KINDS, DEFAULT_KINDS, releaseHeld, type PushKind, type Query } from "./pushSender.ts";
import type { PushAnswer } from "./pushTarget.ts";
import type { Quiet } from "./quietHours.ts";

/** @test-only exported so the database test fills to it; add is its caller. */
export const MAX_ADDRESSES = 2;
/** @test-only exported so the database test waits it out; test is its caller. */
export const TEST_GAP_MS = 30_000;
/** @test-only exported so the database test reaches it; test is its caller. */
export const TESTS_PER_DAY = 6;
/** @test-only exported so the database test spends them; confirm is its caller. */
export const CODE_TRIES = 5;
const CODE_TTL_MS = 15 * 60_000;
const SITE_TESTS_PER_HOUR = 60;
const TEST_DEADLINE_MS = 12_000;
/** What an own address is called in the device list. */
export const ADDRESS_LABEL = "ntfy (your address)";

export type AddressView = {
  id: string; label: string; where: string; state: "unconfirmed" | "on" | "stopped"; kinds: PushKind[];
  hasToken: boolean; codeSent: boolean; lastError: string | null; lastSuccessAt: string | null; createdAt: string;
};
type Who = { matrixId: string; sessionId: string };
type Refusal = { ok: false; status: number; error: string };
export type AddressSettings = { on: boolean; site: string; icon: string; origin: string };

const iso = (v: unknown): string | null => (v ? new Date(v as string).toISOString() : null);
/** The host and the topic's first letters: enough to recognise it, not enough to read it. */
function where(url: string): string {
  const a = ntfyAddress(url);
  return a.ok ? `${a.host}/${a.topic.slice(0, 3)}…` : "an address";
}
function view(r: Record<string, unknown>, now: number): AddressView {
  return {
    id: String(r.id), label: ADDRESS_LABEL, where: where(String(r.url)), state: r.state as AddressView["state"], kinds: (r.kinds as PushKind[]) ?? [],
    hasToken: !!r.token, codeSent: !!r.code_hash && !!r.code_expires_at && new Date(r.code_expires_at as string).getTime() > now,
    lastError: (r.last_error as string | null) ?? null, lastSuccessAt: iso(r.last_success_at), createdAt: iso(r.created_at) ?? "",
  };
}
const codeHash = (id: string, code: string) => createHash("sha256").update(`${id}:${code}`).digest("base64url");
const ID = /^\d{1,18}$/;
const kindsOf = (v: unknown): PushKind[] | null => {
  if (!Array.isArray(v)) return null;
  const known = new Set(PUSH_KINDS.map((k) => k.id));
  if (!v.every((k) => typeof k === "string" && known.has(k as PushKind))) return null;
  return PUSH_KINDS.map((k) => k.id).filter((k) => v.includes(k));
};

/** Set (or clear) a person's quiet hours. Anything held under the old window arrives as the
 *  summary at once: a change never leaves a message waiting on a window that no longer exists. */
export async function setQuiet(query: Query, matrixId: string, q: Quiet | null, nowMs: number): Promise<void> {
  await query(
    `INSERT INTO site.push_person (matrix_id, quiet_zone, quiet_start, quiet_end, updated_at) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (matrix_id) DO UPDATE SET quiet_zone = $2, quiet_start = $3, quiet_end = $4, updated_at = $5`,
    [matrixId, q?.zone ?? null, q?.start ?? null, q?.end ?? null, new Date(nowMs)]);
  await releaseHeld(query, matrixId, nowMs);
}

/** The rooms one of the person's browsers has on screen (their own addresses skip those). */
export async function setViewingPerson(query: Query, matrixId: string, rooms: string[], until: Date): Promise<void> {
  await query(`INSERT INTO site.push_person (matrix_id, viewing_rooms, viewing_until) VALUES ($1, $2::text[], $3)
               ON CONFLICT (matrix_id) DO UPDATE SET viewing_rooms = $2::text[], viewing_until = $3`, [matrixId, [...new Set(rooms)], until]);
}

/** A person's quiet hours as stored (null = off). */
export async function getQuiet(query: Query, matrixId: string): Promise<Quiet | null> {
  const { rows } = await query(`SELECT quiet_zone, quiet_start, quiet_end FROM site.push_person WHERE matrix_id = $1`, [matrixId]);
  const r = rows[0];
  return r?.quiet_zone ? { zone: String(r.quiet_zone), start: Number(r.quiet_start), end: Number(r.quiet_end) } : null;
}

export function createPushAddresses(deps: {
  query: Query; transport: AddressTransport; settings: () => AddressSettings;
  /** Seal an access token for storage, and open a sealed one to send (tokenCrypto in the product). */
  seal: (token: string) => string | null; open: (sealed: string | null) => string | null;
  now?: () => number; log?: Pick<Console, "warn">;
}) {
  const { query } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? console;
  let hour = { at: 0, n: 0 };

  async function list(matrixId: string): Promise<AddressView[]> {
    const { rows } = await query(`SELECT * FROM site.push_addresses WHERE matrix_id = $1 ORDER BY created_at, id`, [matrixId]);
    return rows.map((r) => view(r, now()));
  }

  async function row(matrixId: string, id: unknown): Promise<Record<string, unknown> | null> {
    if (typeof id !== "string" || !ID.test(id)) return null;
    const { rows } = await query(`SELECT * FROM site.push_addresses WHERE id = $1 AND matrix_id = $2`, [id, matrixId]);
    return rows[0] ?? null;
  }

  /** Send this address a test: with a code to type back while it is not confirmed yet. */
  async function test(who: Who, id: unknown): Promise<{ ok: true; sent: true; address: AddressView } | Refusal> {
    const s = deps.settings();
    if (!s.on) return { ok: false, status: 409, error: "sending to your own push address is switched off on this site" };
    const r0 = await row(who.matrixId, id);
    if (!r0) return { ok: false, status: 404, error: "that address is no longer on your account" };
    const at = new Date(now());
    // One claim decides the gap, whatever presses arrive at once.
    const claimed = await query(
      `UPDATE site.push_addresses SET last_test_at = $3 WHERE id = $1 AND matrix_id = $2 AND (last_test_at IS NULL OR last_test_at <= $4) RETURNING id`,
      [r0.id, who.matrixId, at, new Date(now() - TEST_GAP_MS)]);
    if (!claimed.rows.length) return { ok: false, status: 429, error: "wait half a minute before sending another test" };
    const day = at.toISOString().slice(0, 10);
    const counted = await query(
      `INSERT INTO site.push_person (matrix_id, tests_day, tests_n) VALUES ($1, $2::date, 1)
       ON CONFLICT (matrix_id) DO UPDATE SET tests_n = CASE WHEN site.push_person.tests_day = $2::date THEN site.push_person.tests_n + 1 ELSE 1 END, tests_day = $2::date
        WHERE site.push_person.tests_day IS DISTINCT FROM $2::date OR site.push_person.tests_n < $3
       RETURNING tests_n`, [who.matrixId, day, TESTS_PER_DAY]);
    if (!counted.rows.length) return { ok: false, status: 429, error: "that is the most tests for today: try again tomorrow" };
    if (now() - hour.at > 3600_000) hour = { at: now(), n: 0 };
    if (++hour.n > SITE_TESTS_PER_HOUR) return { ok: false, status: 429, error: "the site is sending a lot of tests right now: try again in a while" };

    const needsCode = r0.state !== "on";
    const code = needsCode ? String(randomInt(0, 1_000_000)).padStart(6, "0") : null;
    if (code) {
      await query(`UPDATE site.push_addresses SET code_hash = $2, code_expires_at = $3, code_tries = 0 WHERE id = $1`,
        [r0.id, codeHash(String(r0.id), code), new Date(now() + CODE_TTL_MS)]);
    }
    const token = r0.token ? deps.open(r0.token as string) : null;
    const answer = await Promise.race([
      deps.transport({
        url: String(r0.url), token, origin: s.origin, urgent: false,
        payload: { title: s.site, body: code ? `Your code: ${code}. Type it on the site to start notifications here.` : "A test: notifications from the site arrive here.", url: "/", tag: "test", icon: s.icon },
      }).catch((): PushAnswer => ({ status: 0, error: "the send failed" })),
      new Promise<PushAnswer>((resolve) => { const t = setTimeout(() => resolve({ status: 0, error: "did not answer in time" }), TEST_DEADLINE_MS); t.unref?.(); }),
    ]);
    if (answer.status >= 200 && answer.status < 300) {
      const { rows } = await query(`UPDATE site.push_addresses SET last_success_at = $2, last_error = NULL WHERE id = $1 RETURNING *`, [r0.id, at]);
      return { ok: true, sent: true, address: view(rows[0]!, now()) };
    }
    const reason = addressReason(answer);
    if ("error" in answer) log.warn(`[push] a test to an own address was not delivered: ${answer.error}`);
    await query(`UPDATE site.push_addresses SET last_failure_at = $2, last_error = $3 WHERE id = $1`, [r0.id, at, reason]);
    const hint = answer.status === 401 || answer.status === 403 ? ": a protected topic needs its access token" : "";
    return { ok: false, status: 502, error: `${reason}${hint}` };
  }

  /** Add an address (or the same one again, with a new token) and send its test. */
  async function add(who: Who, body: { url?: unknown; token?: unknown }):
    Promise<{ ok: true; address: AddressView; sent: boolean; error: string | null } | Refusal> {
    if (!deps.settings().on) return { ok: false, status: 409, error: "sending to your own push address is switched off on this site" };
    const a = ntfyAddress(body.url);
    if (!a.ok) return { ok: false, status: 400, error: a.error };
    const tk = ntfyToken(body.token);
    if (!tk.ok) return { ok: false, status: 400, error: tk.error };
    const sealed = tk.token ? deps.seal(tk.token) : null;
    if (tk.token && !sealed) return { ok: false, status: 503, error: "the site can't keep an access token right now: try again later" };
    const others = await query(`SELECT count(*)::int AS n FROM site.push_addresses WHERE matrix_id = $1 AND url <> $2`, [who.matrixId, a.url]);
    if (Number(others.rows[0]?.n ?? 0) >= MAX_ADDRESSES) return { ok: false, status: 409, error: `you already have ${MAX_ADDRESSES} addresses: stop one first` };
    // The same address again starts over: a new token or a new owner of the topic needs a new code.
    const { rows } = await query(
      `INSERT INTO site.push_addresses (matrix_id, url, token) VALUES ($1, $2, $3)
       ON CONFLICT (matrix_id, url) DO UPDATE SET token = EXCLUDED.token, state = 'unconfirmed', code_hash = NULL, code_expires_at = NULL, code_tries = 0, fails = 0, last_error = NULL
       RETURNING *`, [who.matrixId, a.url, sealed]);
    const id = String(rows[0]!.id);
    const t = await test(who, id);
    const fresh = await row(who.matrixId, id);
    return { ok: true, address: view(fresh ?? rows[0]!, now()), sent: t.ok, error: t.ok ? null : t.error };
  }

  /** The code the test carried, typed back → the address is on. */
  async function confirm(who: Who, id: unknown, code: unknown): Promise<{ ok: true; address: AddressView } | Refusal> {
    const r0 = await row(who.matrixId, id);
    if (!r0) return { ok: false, status: 404, error: "that address is no longer on your account" };
    if (r0.state === "on") return { ok: true, address: view(r0, now()) };
    const typed = typeof code === "string" ? code.replace(/\s+/g, "") : "";
    if (!/^\d{6}$/.test(typed)) return { ok: false, status: 400, error: "type the six numbers from the test notification" };
    const t = await query(
      `UPDATE site.push_addresses SET code_tries = code_tries + 1 WHERE id = $1 AND matrix_id = $2 AND code_hash IS NOT NULL AND code_tries < $3
       RETURNING code_hash, code_expires_at`, [r0.id, who.matrixId, CODE_TRIES]);
    const c = t.rows[0];
    if (!c) return { ok: false, status: r0.code_hash ? 429 : 410, error: r0.code_hash ? "too many wrong codes: send a new test" : "no code is waiting: send a test" };
    if (new Date(c.code_expires_at as string).getTime() <= now()) return { ok: false, status: 410, error: "that code has expired: send a new test" };
    const want = Buffer.from(String(c.code_hash));
    const got = Buffer.from(codeHash(String(r0.id), typed));
    if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, status: 400, error: "that is not the code from the test" };
    const { rows } = await query(
      `UPDATE site.push_addresses SET state = 'on', confirmed_at = $3, fails = 0, code_hash = NULL, code_expires_at = NULL, code_tries = 0, last_error = NULL,
              kinds = CASE WHEN cardinality(kinds) = 0 THEN $4::text[] ELSE kinds END
        WHERE id = $1 AND matrix_id = $2 RETURNING *`, [r0.id, who.matrixId, new Date(now()), [...DEFAULT_KINDS]]);
    return rows[0] ? { ok: true, address: view(rows[0], now()) } : { ok: false, status: 404, error: "that address is no longer on your account" };
  }

  /** Choose the kinds one of THIS account's addresses gets. `matrix`: its pusher as it now is
   *  (null = none; undefined leaves it). */
  async function setKinds(matrixId: string, id: unknown, kinds: unknown, matrix?: { pushkey: string; hash: string; device: string; session: string } | null):
    Promise<{ ok: true; address: AddressView } | Refusal> {
    const k = kindsOf(kinds);
    if (!k) return { ok: false, status: 400, error: "unknown notification kind" };
    if (typeof id !== "string" || !ID.test(id)) return { ok: false, status: 400, error: "which address?" };
    const { rows } = matrix === undefined
      ? await query(`UPDATE site.push_addresses SET kinds = $3::text[] WHERE id = $1 AND matrix_id = $2 AND state <> 'unconfirmed' RETURNING *`, [id, matrixId, k])
      : await query(
        `UPDATE site.push_addresses SET kinds = $3::text[], matrix_pushkey = $4, matrix_pushkey_hash = $5, pusher_device = $6, pusher_session = $7
          WHERE id = $1 AND matrix_id = $2 AND state <> 'unconfirmed' RETURNING *`,
        [id, matrixId, k, matrix?.pushkey ?? null, matrix?.hash ?? null, matrix?.device ?? null, matrix?.session ?? null]);
    return rows[0] ? { ok: true, address: view(rows[0], now()) } : { ok: false, status: 404, error: "type the code from the test first" };
  }

  /** Remove one of THIS account's addresses (already gone is not an error). */
  async function stop(matrixId: string, id: unknown): Promise<{ ok: true } | Refusal> {
    if (typeof id !== "string" || !ID.test(id)) return { ok: false, status: 400, error: "which address?" };
    await query(`DELETE FROM site.push_addresses WHERE id = $1 AND matrix_id = $2`, [id, matrixId]);
    return { ok: true };
  }

  return { list, row, add, test, confirm, setKinds, stop };
}
