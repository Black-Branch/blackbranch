"use client";
// A moderator's view of who a chat line is: its canonical id and linked site account, resolved
// from the line's public id (POST /api/mod/identity/resolve). Chat lines carry only per-platform
// public ids; the moderation tools act by canonical and site account.
//
// Resolved when the line is RENDERED for a moderator, not when a control is clicked: every id on
// screen joins one batched request per tick, and the answer is cached for the page, so a mod's
// controls already hold their target by the time they are used — never a wait on the click.
// A moderator's history page carries the canonical already; that wins and costs nothing.
// A lookup that FAILED (a network error, a 5xx, a session that lapsed) is not an answer: its state is
// "failed", it is asked again on its own after RETRY_MS, and at once when a menu or card opens on
// that line (askAgain) — a failed answer used to leave the line without its Ban item for the page.
import { useEffect, useSyncExternalStore } from "react";
import { cardSenderKey } from "./modCardKey.ts";

export type ModIds = { canonicalId: string | null; matrixId: string | null };

const cache = new Map<string, ModIds | null>();   // publicId → ids (null = does not resolve)
const queued = new Set<string>();
const failed = new Set<string>();                  // asked, and the request failed: not an answer
const inFlight = new Set<string>();
const RETRY_MS = 10_000;
let flushing = false;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

function flush(): void {
  flushing = false;
  const ids = [...queued].slice(0, 200);
  for (const id of ids) { queued.delete(id); inFlight.add(id); }
  if (ids.length === 0) return;
  fetch("/api/mod/identity/resolve", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }),
  })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((d: { ids?: Record<string, ModIds> }) => {
      for (const id of ids) { cache.set(id, d.ids?.[id] ?? null); failed.delete(id); }
    })
    .catch(() => {
      // Not cached: marked failed (the item says it is still looking) and asked again.
      for (const id of ids) failed.add(id);
      const t = setTimeout(() => { for (const id of ids) if (failed.has(id)) askAgain(id); }, RETRY_MS);
      (t as { unref?: () => void }).unref?.();
    })
    .finally(() => {
      for (const id of ids) inFlight.delete(id);
      emit();
      if (queued.size) schedule();
    });
}
function schedule(): void {
  if (flushing) return;
  flushing = true;
  setTimeout(flush, 0);
}

/** What a moderator's chat asks the resolver for: the line's public id, else — for a tip card
 *  that wears no account (ADR 0145) — its row (`card:<id>`, modCardSender.ts). */
export function modLookupKey(msg: { publicId?: string | null; matrixId?: string | null; id?: string | number; system?: string | null }): string | null {
  if (msg.publicId) return msg.publicId;
  if (msg.system === "donation" && !msg.matrixId && typeof msg.id === "number") return cardSenderKey(msg.id);
  return null;
}

/** Ask for one public id (no-op when cached, already asked, or failed — askAgain re-asks those). */
function want(id: string): void {
  if (cache.has(id) || queued.has(id) || inFlight.has(id) || failed.has(id)) return;
  queued.add(id);
  schedule();
}

/** Ask again for an id whose lookup failed (a menu or card opening on its line); a no-op for one
 *  that is known, or being asked now. */
export function askAgain(id: string | null | undefined): void {
  if (!id || cache.has(id)) return;
  failed.delete(id);
  want(id);
}

/** Where one id's lookup stands: known (ids or not), looking (asked, no answer yet), failed (the
 *  request failed; asked again soon), none (it names nobody). */
export type ModLookupState = "known" | "looking" | "failed" | "none";
/** One id's state now.
 *  @test-only useModLookup reads it; the test drives the store through it without React. */
export function modLookupState(id: string | null | undefined): ModLookupState {
  if (!id) return "none";
  if (cache.has(id)) return cache.get(id) ? "known" : "none";
  return failed.has(id) ? "failed" : "looking";
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** The ids a moderator's controls act on for this line; `enabled` false (not a mod) asks nothing
 *  and answers only what the line itself carries. */
type LookupMsg = { publicId?: string | null; canonicalId?: string | null; matrixId?: string | null; id?: string | number; system?: string | null };

export function useModIds(msg: LookupMsg, enabled: boolean): ModIds {
  return useModLookup(msg, enabled).ids;
}

/** The ids, and where finding them stands — what a menu needs to show Ban as waiting, failed or
 *  off. A line that carries its own ids (a site line's account, a history row's canonical) is known. */
export function useModLookup(msg: LookupMsg, enabled: boolean): { ids: ModIds; state: ModLookupState; key: string | null } {
  const pid = enabled && !msg.canonicalId ? modLookupKey(msg) : null;
  useEffect(() => { if (pid) want(pid); }, [pid]);
  const hit = useSyncExternalStore(subscribe, () => (pid ? cache.get(pid) ?? null : null), () => null);
  const state = useSyncExternalStore(subscribe, () => (pid ? modLookupState(pid) : "none"), () => "looking" as ModLookupState);
  const ids = {
    canonicalId: msg.canonicalId ?? hit?.canonicalId ?? null,
    matrixId: msg.matrixId ?? hit?.matrixId ?? null,
  };
  return { ids, state: ids.canonicalId || ids.matrixId ? "known" : state, key: pid };
}

/** The cached answer for one id, outside React (the mod panel's followed frames); null when not
 *  resolved yet, and it asks. */
export function modIdsNow(publicId: string | null | undefined): ModIds | null {
  if (!publicId) return null;
  const hit = cache.get(publicId);
  if (hit === undefined) want(publicId);
  return hit ?? null;
}
