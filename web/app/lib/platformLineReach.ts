// Which platforms Send-to SHOWS unable to take a chat line right now (task 89; the rule and the
// route's own decision: platformLineRule.ts — the server decides, this is the page's display). On 11-18 YouTube's broadcast ended
// 3 h 43 min before the rest of the stream and the site kept sending every line there: 292 copies
// refused `not_live`. The rule is "the platform cannot take a line", not "the stream is off":
// Twitch and Kick chat take lines while offline, and our stream.place sender writes its chat record
// either way; YouTube has a live chat only while its broadcast is live (a scheduled one refuses
// posts until it starts). So YouTube `offline` or `upcoming` = unavailable. `unknown` is never a
// reason: the send itself still answers, and a silence must not hide a platform.
//
// The states are the ones the page already reads (usePlatformStates: the server render, the
// `platformStates` frame and the status poll), published here so the composer and the send can
// read them. A module store, per document, like platformRefusals.ts. It never touches the
// person's saved destination: YouTube is left out of a send while it cannot take a line and comes
// back by itself when it is live again.
//
// `.ts` extensions: exercised under `node --test`.
import { useSyncExternalStore } from "react";
import type { PlatformStates } from "./livePlatforms.ts";
import { lineUnavailableReason } from "./platformLineRule.ts";

let current: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();

/** The page's newest per-platform states (usePlatformStates calls this on every change).
 *  `ownerIsTarget` false = a community streamer is the target (the owner offline): the install's
 *  states say nothing about that channel, so nothing is shown unavailable (review B1). */
export function publishPlatformStates(states: PlatformStates, ownerIsTarget = true): void {
  const next = new Map<string, string>();
  for (const [p, s] of Object.entries(ownerIsTarget ? states ?? {} : {})) {
    const why = lineUnavailableReason(p, (s as { state?: string } | undefined)?.state);
    if (why) next.set(p, why);
  }
  const same = next.size === current.size && [...next].every(([p, w]) => current.get(p) === w);
  if (same) return;
  current = next;
  for (const fn of listeners) fn();
}

/** The platforms shown unavailable right now. The send route decides for itself (platformLineRule.ts).
 *  @test-only platformLineReach.test.ts reads the store through it; the page reads useUnavailablePlatforms. */
export function unavailablePlatforms(): string[] {
  return [...current.keys()];
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

const NONE: ReadonlyMap<string, string> = new Map();

/** platform → why it cannot take a line, for the Send-to menu. */
export function useUnavailablePlatforms(): ReadonlyMap<string, string> {
  return useSyncExternalStore(subscribe, () => current, () => NONE);
}

/** What Send-to shows beside each name: a platform's refusal (banned there…) first, else why it
 *  cannot take a line now. */
export function sendToStates(refusals: ReadonlyMap<string, string>, unavailable: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
  if (unavailable.size === 0) return refusals;
  const out = new Map(unavailable);
  for (const [p, r] of refusals) out.set(p, r);
  return out;
}

/** @test-only each test starts as a fresh page does: nothing published yet. */
export function _resetLineReachForTests(): void {
  current = new Map();
  for (const fn of listeners) fn();
}
