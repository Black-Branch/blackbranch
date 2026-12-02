// The per-message mod actions, written ONCE: the mod ⋯ menu on a live chat row and on a Chat
// history row, and the user card's action strip, all use these. The target rule lives here
// only: a site account goes by its Matrix id; a platform-only chatter by their canonical id,
// which the ban/purge routes upgrade to the linked site account server-side
// (app/api/mod/ban/route.ts linkedMatrixId).
import { postJson } from "./http.ts";
import { lsGet, lsSet } from "./safeLocalStorage.ts";
import { offerUndo } from "./modUndo.ts";
import { purgeRequest, PURGE_MAX_MINUTES } from "./modRequests.ts";
import { trackPropagation, type FanOut } from "./modPropagation.ts";
import { SITE_BANS_CHANGED } from "./siteBanSync.ts";

/** Tell an open community to reconcile its room bans now (siteBanSync.ts). */
export function siteBansChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new window.Event(SITE_BANS_CHANGED));
}

export type ModTargetMsg = {
  id: string | number;
  platform: string;
  matrixId?: string | null;
  canonicalId?: string | null;
};

/** Who an action on this message's sender targets, or null when nothing identifies them. */
export function banTargetOf(msg: ModTargetMsg): { targetId: string } | { canonicalId: string } | null {
  if (msg.matrixId) return { targetId: msg.matrixId };
  if (msg.canonicalId) return { canonicalId: msg.canonicalId };
  return null;
}

/** The timeout length a mod last used, remembered across cards and menus (minutes). */
const LAST_TIMEOUT_KEY = "modLastTimeoutMins";
export function lastTimeoutMins(): number {
  const n = Number(lsGet(LAST_TIMEOUT_KEY));
  return Number.isFinite(n) && n > 0 ? n : 10;
}
export function rememberTimeoutMins(n: number): void {
  if (Number.isFinite(n) && n > 0) lsSet(LAST_TIMEOUT_KEY, String(n));
}

/** Compact label for a timeout length. */
export function timeoutLabel(mins: number): string {
  if (mins % 1440 === 0) return `${mins / 1440}d`;
  if (mins % 60 === 0) return `${mins / 60}h`;
  return `${mins}m`;
}

/** A timeout's length in words: "10 minutes", "1 hour", "7 days". */
function timeoutWords(mins: number): string {
  const n = (v: number, unit: string) => `${v} ${unit}${v === 1 ? "" : "s"}`;
  if (mins % 1440 === 0) return n(mins / 1440, "day");
  if (mins % 60 === 0) return n(mins / 60, "hour");
  return n(mins, "minute");
}

/** What was done, in its own word: "Banned", "Timed out 10 minutes" — a timeout never reads as a ban. */
export function actionDone(minutes?: number | null): string {
  return minutes ? `Timed out ${timeoutWords(minutes)}` : "Banned";
}

/** "Banned · Bob · YouTube · id …a1b2c3 · last line 4 min ago": the result of an action by a typed
 *  name, naming the person the SERVER found (`who`, modWho.ts), never only what was typed. */
export function actedOn(done: string, who: string | null | undefined, typed: string): string {
  return `${done} · ${who || typed}`;
}

/** A ban's success also carries what its site-chat purge removed and its batch (banHistory.ts).
 *  A refusal carries the server's own words and, when a typed name matched several people, the
 *  choices to pick from. */
export type ModChoice = { id: string; label: string; accountIds?: string[] };

/** What a form sends for its target: a choice pressed goes back as its id — a site account's as
 *  `targetId`, a chatter's canonical as `canonicalId` — matched exactly, never searched again by
 *  name; anything else is what was typed, for the server to find (modTargetName.ts). */
export function chosenTarget(choice: ModChoice | undefined, typed: string): { name: string } | { targetId: string } | { canonicalId: string; accountIds?: string[] } {
  if (!choice) return { name: typed };
  if (choice.id.startsWith("@")) return { targetId: choice.id };
  // The "together" choice of several site accounts: each of them, matched exactly on the server.
  return choice.accountIds?.length ? { canonicalId: choice.id, accountIds: choice.accountIds } : { canonicalId: choice.id };
}
export type ModResult = { ok: true; purged?: number | null; batchId?: string | null } | { ok: false; error: string; choices?: ModChoice[] };

/** A refusal's words: the server's own (`{ error }` or a short text), else the fallback. */
export async function readRefusal(res: Response, fallback: string): Promise<{ error: string; choices?: ModChoice[] }> {
  const t = (await res.text().catch(() => "")).trim();
  try {
    const d = JSON.parse(t) as { error?: unknown; choices?: unknown };
    if (typeof d.error === "string" && d.error) {
      const choices = Array.isArray(d.choices) ? d.choices.filter((c): c is ModChoice => !!c && typeof (c as ModChoice).id === "string" && typeof (c as ModChoice).label === "string")
        .map((c) => ({ id: c.id, label: c.label, ...(Array.isArray(c.accountIds) && c.accountIds.every((a) => typeof a === "string") ? { accountIds: c.accountIds } : {}) })) : undefined;
      return { error: d.error.slice(0, 400), ...(choices?.length ? { choices } : {}) };
    }
  } catch { /* not JSON: the text itself */ }
  if (t && t.length < 200 && !t.startsWith("<")) return { error: t };
  return { error: fallback };
}

async function answer(res: Response | null, what: string): Promise<ModResult> {
  if (!res) return { ok: false, error: `${what}: the site could not be reached. Try again.` };
  if (!res.ok) return { ok: false, ...(await readRefusal(res, `${what}: refused (${res.status}).`)) };
  // The ban route keeps a stronger existing ban (applied: false) — say so, never "succeed".
  const d = (await res.clone().json().catch(() => ({}))) as { applied?: boolean; kept?: string };
  if (d.applied === false) return { ok: false, error: d.kept === "permanent" ? "Kept the existing permanent ban" : "Kept the existing longer timeout" };
  return { ok: true };
}

export async function modDelete(msg: ModTargetMsg): Promise<ModResult> {
  return answer(await postJson("/api/mod/delete", { messageId: msg.id, platform: msg.platform }).catch(() => null), "Delete");
}

/** What a purge removed, in words. */
export function purgeDone(purged: number | null | undefined): string {
  return purged ? `Removed ${purged} ${purged === 1 ? "message" : "messages"}` : "Nothing of theirs to remove";
}

/** Remove the sender's messages from the last `minutes` (24 h by default). The result stays on the
 *  status line (modPropagation.ts), with what each platform removed. */
export async function modPurge(msg: ModTargetMsg, minutes = PURGE_MAX_MINUTES): Promise<ModResult> {
  const target = banTargetOf(msg);
  if (!target) return { ok: false, error: "No account on this line" };
  return purgeTarget(target, minutes);
}

/** The purge of a target already known (the card, the menu). */
export async function purgeTarget(target: { targetId: string } | { canonicalId: string }, minutes = PURGE_MAX_MINUTES): Promise<ModResult> {
  const res = await postJson("/api/mod/purge", purgeRequest(target, minutes)).catch(() => null);
  const r = await answer(res, "Purge");
  if (!r.ok || !res) return r;
  const d = (await res.json().catch(() => ({}))) as { purged?: number; batchId?: string; who?: string };
  // The server names who it reached only when that was several site accounts: then it is said.
  trackPropagation(d.who ? actedOn(purgeDone(d.purged), d.who, "") : purgeDone(d.purged), { batchId: d.batchId, platforms: [], purged: d.purged ?? 0 });
  return { ok: true, purged: d.purged ?? 0, batchId: d.batchId ?? null };
}

/** What a ban replaced, as the ban route reports it: no earlier ban, or the earlier ban's end
 *  (null = it was permanent). */
export type BanPrevious = { expiresAt: string | null } | null;

/** How an Undo puts back what a ban replaced: no earlier ban (or one that
 *  has run out since) → lift the ban; an earlier ban → put it back as it was.
 *  @test-only modBanAtOnce reads it; the test pins each case with a fixed clock. */
export function undoPlan(previous: BanPrevious | undefined, now = Date.now()): { kind: "lift" } | { kind: "restore"; minutes: number | null } {
  if (!previous) return { kind: "lift" };
  if (previous.expiresAt === null) return { kind: "restore", minutes: null };
  const left = Date.parse(previous.expiresAt) - now;
  return left > 0 ? { kind: "restore", minutes: Math.ceil(left / 60_000) } : { kind: "lift" };
}

/** Time out (minutes) or ban the sender AT ONCE, and offer an Undo that lifts the ban only — a
 *  removal cannot be taken back. Their lines of the last 24 hours go with the ban (the ban route's
 *  purge), and the clicked line by its id whatever its age; with `purge: false` only the clicked line goes. */
export async function modBanAtOnce(msg: ModTargetMsg, minutes?: number, opts: { purge?: boolean } = {}): Promise<ModResult> {
  const target = banTargetOf(msg);
  if (!target) return { ok: false, error: "No account on this line" };
  return banAtOnce(target, minutes, opts.purge !== false, { id: msg.id, platform: msg.platform });
}

/** Ban everywhere: the hold bar's answer to a ban made ON a platform (platformEvents.ts, task 112).
 *  It is the ordinary site ban of that person (the same route, ceiling, record, purge and Undo); the
 *  platform that banned them already answers "already banned there". */
export async function banEverywhere(canonicalId: string, name: string): Promise<ModResult> {
  return banAtOnce({ canonicalId }, undefined, true, null, name);
}

async function banAtOnce(
  target: { targetId: string } | { canonicalId: string }, minutes: number | undefined, purge: boolean,
  clicked: { id: string | number; platform: string } | null, name?: string,
): Promise<ModResult> {
  const what = minutes ? `Timeout ${timeoutLabel(minutes)}` : "Ban";
  // With the purge on, the clicked line rides in the ban (removed by id, in the purge's one mod-log
  // row, whatever its age); with it off, it is deleted on its own below.
  const message = clicked;
  const res = await postJson("/api/mod/ban", { ...target, ...(minutes ? { durationMinutes: minutes } : {}), purge, ...(purge && message ? { message } : {}) }).catch(() => null);
  const r = await answer(res, what);
  if (!r.ok || !res) return r;
  const d = (await res.json().catch(() => ({}))) as { previous?: BanPrevious; who?: string } & FanOut;
  // A line whose person has several site accounts reached each: the server's words name them.
  // The server's words name whom it reached; else the name the press was made on (the hold bar's offer).
  const who = d.who ?? name;
  const line = trackPropagation(who ? actedOn(actionDone(minutes), who, "") : actionDone(minutes), d);
  siteBansChanged();
  if (!purge && message) void postJson("/api/mod/delete", { messageId: message.id, platform: message.platform }).catch(() => {});
  const plan = undoPlan(d.previous);
  offerUndo(
    `${actionDone(minutes)}. Undo lifts the ${minutes ? "timeout" : "ban"}. Removed messages stay removed.`,
    async () => {
      const r = plan.kind === "lift"
        ? await answer(await postJson("/api/mod/ban", target, "DELETE").catch(() => null), "Undo")
        : await answer(await postJson("/api/mod/ban", {
          ...target, ...(plan.minutes ? { durationMinutes: plan.minutes } : {}), override: true, purge: false, reason: "Undo: the earlier ban put back",
        }).catch(() => null), "Undo");
      siteBansChanged();
      return r;
    },
    undefined, line,
  );
  return { ok: true, purged: typeof d.purged === "number" ? d.purged : null, batchId: d.batchId ?? null };
}
