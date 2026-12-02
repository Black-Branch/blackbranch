// A site route other than the token route said the Matrix session ENDED (its 401 "revoked" /
// "signed_out", endedSessionResponse): hand that answer to the ONE handler that acts on it —
// MatrixClientContext.tsx (wipe only that device's store on a confirmed revoke, else sign out and
// keep it). A page with no Matrix provider keeps the answer for the next one that mounts: the
// session row is already gone, so a later token request would only ever say "signed_out", and a
// confirmed revoke must not be lost to that. No second wipe path lives here.

import { dispatchClaimable } from "./claimableEvent.ts";
import { sessionEndFrom } from "./matrixSessionEnd.ts";

export const SESSION_END_EVENT = "bb:session-ended";
const PENDING = "bb-session-end-pending";
const PENDING_MS = 10 * 60_000;

export type SessionEndAnswer = { status: number; body: unknown };

/** Pass a route's answer here; true when it said the session ended (and the handler has it). */
export function reportSessionEnd(status: number, body: unknown): boolean {
  if (!sessionEndFrom(status, body)) return false;
  if (dispatchClaimable(SESSION_END_EVENT, { status, body })) return true;
  try { localStorage.setItem(PENDING, JSON.stringify({ status, body, at: Date.now() })); } catch { /* private mode */ }
  return true;
}

/** A sign-in finishing in this browser: a kept answer was about the session that ended BEFORE it,
 *  never the new one — so it is dropped (the sign-in completion page, the one place every sign-in
 *  ends). Otherwise a sign-in within PENDING_MS would hand the new session the old one's ending. A
 *  revoked device's own store is still found and discarded at boot (bootKeyVerdict). */
export function discardPendingSessionEnd(): void {
  try { localStorage.removeItem(PENDING); } catch { /* private mode */ }
}

/** The answer a page without the provider kept, once (MatrixClientContext reads it on mount). */
export function takePendingSessionEnd(): SessionEndAnswer | null {
  let raw: string | null = null;
  try { raw = localStorage.getItem(PENDING); localStorage.removeItem(PENDING); } catch { return null; }
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as { status?: unknown; body?: unknown; at?: unknown };
    if (typeof p.status !== "number" || typeof p.at !== "number" || Date.now() - p.at > PENDING_MS) return null;
    return { status: p.status, body: p.body };
  } catch {
    return null;
  }
}
