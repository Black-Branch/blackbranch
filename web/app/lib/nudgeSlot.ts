"use client";

// One first-run prompt at a time. The prompts that greet a new viewer (the
// encryption ask in a conversation, install the app, the help desk's hello) share a single slot:
// among those wanting it in the same tick the earlier in ORDER holds it; a
// holder keeps it until it stops wanting (its dismissal, or it unmounts); after
// that the slot stays empty for the rest of the page load, so dismissing one
// prompt never makes the next one appear in its place.

import { useEffect, useSyncExternalStore } from "react";

export type NudgeId = "secure-account" | "pwa-install" | "help-desk";

const ORDER: readonly NudgeId[] = ["secure-account", "pwa-install", "help-desk"];

const wanting = new Set<NudgeId>();
const listeners = new Set<() => void>();
let holder: NudgeId | null = null;
let spent = false;
let settling = false;

function emit() {
  for (const l of listeners) l();
}

// Deferred to a microtask so every wanter of one commit is counted before the
// order decides.
function settle() {
  settling = false;
  if (spent || holder) return;
  const next = ORDER.find((id) => wanting.has(id));
  if (!next) return;
  holder = next;
  emit();
}

function want(id: NudgeId) {
  wanting.add(id);
  if (spent || holder || settling) return;
  settling = true;
  queueMicrotask(settle);
}

function release(id: NudgeId) {
  wanting.delete(id);
  if (holder !== id) return;
  holder = null;
  spent = true;
  emit();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** True while this prompt holds the one first-run slot. */
export function useNudgeSlot(id: NudgeId, wants: boolean): boolean {
  useEffect(() => {
    if (!wants) return;
    want(id);
    return () => release(id);
  }, [id, wants]);
  const current = useSyncExternalStore(subscribe, () => holder, () => null);
  return wants && current === id;
}

// Asks the person answered in this page load. Their own storage keeps the answer across loads; this
// keeps it when that storage refuses the write (private mode, a full quota), so one visit never
// asks twice.
const answered = new Set<NudgeId>();

/** The person answered `id` (Later, or did the thing): it is not asked again in this page load. */
export function markNudgeAnswered(id: NudgeId): void {
  answered.add(id);
}

/**
 * An ask shown INSIDE the thing it is about (the encryption ask in an encrypted conversation), so
 * the person's own action brought it: it takes the slot at once rather than waiting its turn, and a
 * prompt dismissed earlier in the load does not keep it out. It still never stacks: while another
 * prompt holds the slot it answers false. True while it holds the slot, or nothing does.
 */
export function useNudgeSlotInline(id: NudgeId, wants: boolean): boolean {
  const live = wants && !answered.has(id);
  useEffect(() => {
    if (!live) return;
    wanting.add(id);
    if (!holder) { holder = id; emit(); }
    return () => release(id);
  }, [id, live]);
  const current = useSyncExternalStore(subscribe, () => holder, () => null);
  return live && (current === id || current === null);
}

/**
 * @test-only The slot lives for a page load (module state); node --test runs a
 * file's tests in one process, so each test starts a fresh "load" with this.
 */
export function _resetNudgeSlotForTests(): void {
  answered.clear();
  wanting.clear();
  holder = null;
  spent = false;
  settling = false;
  emit();
}
