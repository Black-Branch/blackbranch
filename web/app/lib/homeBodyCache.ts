// Home's shared 60 s body and the install's choices (its forums and feeds, task 102), cached
// APART (second review, finding 4): a failed forum or feed read used to make the whole body
// uncacheable, so every request rebuilt the stream status, last stream, RSS, VODs and boards.
// Now the body is built once a minute whatever the choices do; a good choices answer is kept a
// minute too, and a failed one is tried again only after a short wait (each answer in between
// says it failed, so the caller serves no choices this once and remembers nothing). Single flight
// for both. Pure: homeCache.ts hands in the real loaders, the test fakes and a clock.

import { createTtlCache } from "./ttlCache.ts";

/** How long a failed choices read waits before it is tried again. */
const FAILED_MS = 10_000;

export function homeBodyCache<B, C>({ body, choices, none, now = Date.now, ttlMs = 60_000 }: {
  body: () => Promise<{ data: B; cacheable: boolean }>;
  choices: () => Promise<C>;
  /** What the choices are while a read has failed. */
  none: C;
  now?: () => number;
  ttlMs?: number;
}) {
  const bodies = createTtlCache<B>({ ttlMs, load: body, now });
  let held: { at: number; ok: boolean; data: C } | null = null;
  let inflight: Promise<{ ok: boolean; data: C }> | null = null;
  const choicesNow = (): Promise<{ ok: boolean; data: C }> => {
    if (held && now() - held.at < (held.ok ? ttlMs : FAILED_MS)) return Promise.resolve(held);
    inflight ??= choices()
      .then((data) => ({ ok: true, data }), () => ({ ok: false, data: none }))
      .then((r) => { held = { at: now(), ...r }; inflight = null; return r; });
    return inflight;
  };
  return {
    async get(): Promise<{ body: B; choices: C; choicesOk: boolean }> {
      const [b, c] = await Promise.all([bodies.get(), choicesNow()]);
      return { body: b, choices: c.data, choicesOk: c.ok };
    },
  };
}
