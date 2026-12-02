"use client";

// The Twitch automod hold queue, shared by the mod panel and the inline chat bar.
//
// ── Why this exists ──────────────────────────────────────────────────────────
// A hold queue rendered only in the mod panel is almost never acted on: Twitch
// drops an unresolved hold after ~5 minutes, and nobody has the mod panel open
// at the moment a message is flagged — most holds simply expire. That is a
// visibility failure, not a broken pipeline, so the fix is not more polling,
// it is putting the queue where mods already are: chat.
//
// ONE poller regardless of how many components mount this. The panel section
// and the inline bar can be on screen at once, and two independent 5s polls
// would double the load AND let the two surfaces disagree about what is pending
// — showing a mod an Allow button for something the other view already resolved.
// The module-level store is what makes them the same queue rather than two
// views of two fetches.

import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, postJson } from "./http";
import { banEverywhere, readRefusal } from "./modQuickActions";

export type HeldMessage = {
  id: number;
  /** Twitch's message id — null for every row OUR producers wrote. */
  msgId: string | null;
  userLogin: string | null;
  userName: string | null;
  text: string;
  category: string | null;
  level: number | null;
  heldAt: string;
  /**
   * Which producer wrote the row: 'twitch' (their AutoMod) or one of ours —
   * 'blocklist' | 'account_age' | 'link_gate'. Only Twitch rows have a
   * deadline (the ~5-minute hold window); ours sit until resolved.
   */
  source?: string;
  /**
   * 'pending' — withheld, awaiting allow/deny.
   * 'blocked' — never delivered (severity 4); shown so a mod can act on the
   *             PERSON. Allow/Deny are meaningless for it: there is no message
   *             waiting to be published.
   */
  status?: string;
  /** Which blocklist term fired — the evidence for changing the list. */
  matchedTerm?: string | null;
  matrixId?: string | null;
  /**
   * The sender's id in whatever namespace the producer had: our blocklist rows
   * carry the CANONICAL stream id, Twitch rows carry Twitch's user id. Needed
   * because a platform-only chatter has no `matrixId` — and they are exactly
   * the people a mod most needs to reach.
   */
  userId?: string | null;
  /** Origin platform (the site's own id for native sends — nativePlatform.ts). */
  platform?: string | null;
  /**
   * Set when this Twitch hold is the COPY of a cross-posted native message —
   * the origin site.chat_messages id. Deny on such a row removes the origin
   * (and its other platform copies) too, so the UI must say so.
   */
  siteMsgId?: number | null;
  /** Automod (source 'ai') only: the model's confidence, 0–1. Its reason rides `matchedTerm`. */
  confidence?: number | null;
};

/** Automod's own state, for the "degraded since" header. null = off or unknown. */
export type AutomodState = { degraded: boolean; degradedSince: string | null; holdExpiry?: number | null } | null;

// Twitch expires holds at ~5 minutes, so staleness costs real response time —
// this is deliberately faster than a "background data" poll would be.
const POLL_MS = 5_000;

/** A ban made ON a platform, offered to moderators (platformEvents.ts PlatformOffer, task 112). */
export type PlatformBanOffer = {
  canonicalId: string; matrixId: string | null; name: string;
  /** Every site account Ban everywhere reaches (two or more are named on the offer). */
  accounts?: { id: string; name: string }[];
  platforms: { platform: string; kind: "ban" | "removed"; byName: string | null }[];
  at: string;
};

type Store = { held: HeldMessage[] | null; automod: AutomodState; offers: PlatformBanOffer[]; offersTotal: number; subs: Set<() => void>; timer: ReturnType<typeof setInterval> | null };
const store: Store = { held: null, automod: null, offers: [], offersTotal: 0, subs: new Set(), timer: null };

function emit() {
  for (const fn of store.subs) fn();
}

async function refresh(): Promise<void> {
  try {
    const d = await getJson<{ held: HeldMessage[]; automod?: AutomodState; platformBans?: PlatformBanOffer[]; platformBansTotal?: number }>("/api/mod/automod");
    store.held = d.held;
    store.automod = d.automod ?? null;
    store.offers = Array.isArray(d.platformBans) ? d.platformBans : [];
    // Every open person, also those past the 20 listed.
    store.offersTotal = Math.max(store.offers.length, Number(d.platformBansTotal) || 0);
    emit();
  } catch {
    // Leave the last known queue in place. Blanking it on a transient failure
    // would read as "nothing held" — the exact wrong answer for this feature.
  }
}

function start() {
  if (store.timer) return;
  void refresh();
  store.timer = setInterval(() => {
    // A hidden tab can't be acted on, and holds expire anyway.
    if (!document.hidden) void refresh();
  }, POLL_MS);
}

function stop() {
  if (store.subs.size > 0 || !store.timer) return;
  clearInterval(store.timer);
  store.timer = null;
}

export type AutomodQueue = {
  /** null until the first fetch resolves — distinct from an empty queue. */
  held: HeldMessage[] | null;
  automod: AutomodState;
  pending: number;
  /** Keyed on the ROW id — a blocklist row has no Twitch message id. */
  resolve: (id: number, action: "allow" | "deny") => Promise<ResolveOutcome>;
  /** Bans made on a platform, waiting for a moderator's Ban everywhere or Dismiss (at most 20). */
  offers: PlatformBanOffer[];
  /** How many people such offers are open for in all. */
  offersTotal: number;
  /** Answer one offer. `null` when it went through; else the words to show in the bar. */
  answerOffer: (o: PlatformBanOffer, answer: "ban" | "dismiss") => Promise<string | null>;
};

/**
 * @param enabled  Mods only. A non-mod would poll a 403 endpoint forever, so
 *                 callers MUST pass their real mod flag rather than gating the
 *                 render alone — an invisible component that still fetches is
 *                 the classic version of this mistake.
 */
export function useAutomodQueue(enabled: boolean): AutomodQueue {
  const [, force] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const cb = () => force((n) => n + 1);
    store.subs.add(cb);
    start();
    return () => {
      store.subs.delete(cb);
      stop();
    };
  }, [enabled]);

  const resolve = useCallback(
    async (id: number, action: "allow" | "deny"): Promise<ResolveOutcome> => {
      // Drop it locally first: the mod has decided, and leaving the row on
      // screen for up to a poll invites a second click on a resolved hold.
      store.held = (store.held ?? []).filter((m) => m.id !== id);
      emit();
      try {
        const res = await postJson("/api/mod/automod/resolve", { id, action });
        void refresh();
        if (res.status === 410) return "expired";
        if (res.status === 403) {
          const t = await res.text().catch(() => "");
          return { refused: t && t.length < 120 ? t : "That one goes to another moderator." };
        }
        if (res.status === 409) {
          const b = (await res.json().catch(() => ({}))) as { error?: string };
          if (b.error === "sender_banned") return { refused: "Not posted — the sender is banned." };
          if (b.error === "sender_gone") return { refused: "Not posted — the sender's chat identity no longer exists here." };
          if (b.error === "already_resolved") return { refused: "That one was already resolved." };
        }
        return res.ok ? "ok" : "failed";
      } catch {
        void refresh();   // resync — the optimistic removal may have been wrong
        return "failed";
      }
    },
    []
  );

  const answerOffer = useCallback(async (o: PlatformBanOffer, answer: "ban" | "dismiss"): Promise<string | null> => {
    let note: string | null = null;
    if (answer === "ban") {
      const r = await banEverywhere(o.canonicalId, o.name);
      if (!r.ok) note = r.error;
    } else {
      const res = await postJson("/api/mod/platform-bans", { canonicalId: o.canonicalId }).catch(() => null);
      if (!res) note = "Dismiss: the site could not be reached. Try again.";
      else if (!res.ok && res.status !== 409) note = (await readRefusal(res, `Dismiss: refused (${res.status}).`)).error;
    }
    // Answered: off the bar now, not at the next poll (a second press would act twice).
    if (!note) { store.offers = store.offers.filter((x) => x.canonicalId !== o.canonicalId); store.offersTotal = Math.max(store.offers.length, store.offersTotal - 1); emit(); }
    void refresh();
    return note;
  }, []);

  return { held: store.held, automod: store.automod, pending: store.held?.length ?? 0, resolve, offers: store.offers, offersTotal: store.offersTotal, answerOffer };
}

/** What resolving a held line came to. `refused` carries the words the mod is shown: the line is
 *  not theirs to resolve (the moderation ceiling), or it can no longer be posted (its sender was
 *  banned or deleted since) — in which case it was dropped. */
export type ResolveOutcome = "ok" | "expired" | "failed" | { refused: string };

/** The note a resolve outcome leaves for the mod, or null when there is nothing to say. */
export function resolveNote(r: ResolveOutcome): string | null {
  if (r === "ok") return null;
  if (r === "expired") return "That hold already expired on Twitch.";
  if (r === "failed") return "Couldn't resolve that — try again.";
  return r.refused;
}

/** A row with nothing waiting to publish — a 'blocked' word hit, or automod's 'flagged' platform
 *  message (already public there). Allow would mean nothing, so it is dismiss-only. */
export function isDismissOnly(m: HeldMessage): boolean {
  return m.status === "blocked" || m.status === "flagged";
}

/** The "degraded" header line, or null. */
export function degradedLine(a: AutomodState): string | null {
  if (!a || !a.degraded) return null;
  const at = a.degradedSince ? new Date(a.degradedSince).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : null;
  return `Automod degraded${at ? ` since ${at}` : ""} — messages are being delivered unchecked`;
}

/** How long a resolved line stays in its place, fading, before it goes (ticket #262). The slow
 *  motion token, `--anim-slower` in globals.css — the two move together.
 *  @test-only exported so the render tests step past THIS number, not a copy of it. */
export const LEAVE_MS = 500;

/** One line as a surface draws it: live, or resolved and fading out of its slot. */
export type ShownHeld = { m: HeldMessage; leaving: boolean };

/**
 * Keeps a resolved line on screen, in its own slot, for LEAVE_MS after the mod's click.
 *
 * Without it the line vanished the moment Allow or Deny was pressed, and what slid under the
 * cursor was the NEXT held line's Allow (or, on the last one, the chat as the bar collapsed): a
 * reflex second click acted on something the mod had not read. The surface draws a leaving line
 * faded with its buttons dead, so that click lands on nothing. The queue itself is not delayed:
 * the store drops the row at once, as before, so the other surface and the poll agree.
 *
 * A line the store has again (the resolve failed and the poll put it back) is live, not leaving.
 * Unmounting clears the timers; nothing is kept across mounts.
 */
export function useLeavingHeld(held: HeldMessage[] | null): {
  rows: ShownHeld[];
  /** Call BEFORE `resolve`, with the line's index in what is drawn now. */
  markLeaving: (m: HeldMessage, index: number) => void;
  fading: boolean;
} {
  const [leaving, setLeaving] = useState<{ m: HeldMessage; index: number }[]>([]);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const live = timers.current;
    return () => {
      for (const t of live) clearTimeout(t);
      live.clear();
    };
  }, []);
  const markLeaving = useCallback((m: HeldMessage, index: number) => {
    setLeaving((prev) => (prev.some((x) => x.m.id === m.id) ? prev : [...prev, { m, index }]));
    const t = setTimeout(() => {
      timers.current.delete(t);
      setLeaving((prev) => prev.filter((x) => x.m.id !== m.id));
    }, LEAVE_MS);
    timers.current.add(t);
  }, []);
  const live = held ?? [];
  const liveIds = new Set(live.map((m) => m.id));
  const rows: ShownHeld[] = live.map((m) => ({ m, leaving: false }));
  const ghosts = leaving.filter((x) => !liveIds.has(x.m.id)).sort((a, b) => a.index - b.index);
  for (const g of ghosts) rows.splice(Math.min(g.index, rows.length), 0, { m: g.m, leaving: true });
  return { rows, markLeaving, fading: ghosts.length > 0 };
}

/** Classes for a held line's row: a leaving one fades over LEAVE_MS (reduced motion: no fade, just
 *  dimmed) and is dead to the pointer's intent — its buttons are disabled by the surface. */
export function heldRowMotion(leaving: boolean): string {
  return leaving
    ? "transition-opacity duration-(--anim-slower) opacity-0 motion-reduce:transition-none motion-reduce:opacity-40"
    : "transition-opacity duration-(--anim-slower)";
}

/** Swallows a click on a leaving line so it can reach nothing (capture phase, on the row). */
export function swallowClick(e: { preventDefault: () => void; stopPropagation: () => void }): void {
  e.preventDefault();
  e.stopPropagation();
}
