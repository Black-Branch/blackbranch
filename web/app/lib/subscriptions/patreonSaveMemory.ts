// The "press Save again" of the Patreon setup card (patreonSetup.ts patreonPairRefusal): which value
// was refused for which box a moment ago, kept as a hash in this process only (never the value), for
// AGAIN_MS. Saving that same value into that same box within the window is the owner's second press.
import { createHash } from "node:crypto";

const AGAIN_MS = 10 * 60_000;
const digest = (key: string, value: string) => createHash("sha256").update(key).update("\u0000").update(value.trim()).digest("hex");

/** @test-only exported so the test runs it on its own clock; patreonSaveMemory below is this file's one use */
export function createSaveMemory(now: () => number = Date.now) {
  // One entry per box (three boxes): a newer refusal replaces the older.
  const refused = new Map<string, { hash: string; until: number }>();
  return {
    /** Was this value refused for this box within the window? (Then this is the second press.) */
    again(key: string, value: unknown): boolean {
      const r = refused.get(key);
      return !!r && typeof value === "string" && r.until > now() && r.hash === digest(key, value);
    },
    refusedNow(key: string, value: unknown): void {
      if (typeof value === "string") refused.set(key, { hash: digest(key, value), until: now() + AGAIN_MS });
    },
    saved(key: string): void { refused.delete(key); },
  };
}

// One per process, on globalThis like the settings reader (instanceConfigServer.ts): Next can bundle
// a module twice, and a route with its own copy would treat the second press as a first one.
const G = globalThis as typeof globalThis & { __patreonSaveMemory?: ReturnType<typeof createSaveMemory> };
/** This process's memory (the site's one web process saves the settings). */
export const patreonSaveMemory = (G.__patreonSaveMemory ??= createSaveMemory());
