// A setting the server's own environment sets is LOCKED (task 101): the Admin Panel shows its value
// with a lock mark and no control, and the writer refuses it. Before, the row stayed editable
// under a yellow paragraph, and a saved value was then ignored where the environment won — the
// owner saved a Patreon token three times that way.
//
// The refusal lives in the writers, not in a route: stream-api's `write` (instance-config.js
// lockRefusal: its own environment and stream-ingest's report, failing closed) and web's
// `writeInstanceValue` (web's own environment, the one place that can see it). Every path that
// saves a setting goes through both. This file is the panel's half: pure, so a test reads it.

type Pkg = { package: string; envOverrides: boolean; display: unknown };

/** The writers' refusal, word for word (stream-api's LOCKED_ERROR says the same). */
export const LOCKED_ERROR = "Locked: set on the server.";

/** Locked when ANY service that reads the setting takes it from its own environment: a save would
 *  be ignored there and the services would hold different values. */
export function lockedByServer(k: { packages: readonly Pick<Pkg, "envOverrides">[] }): boolean {
  return k.packages.some((p) => p.envOverrides);
}

/** What a locked row shows as its value: the value in force where the environment sets it (the
 *  website's own when the website is one of those), never a saved value hidden under the lock and
 *  never another service's value shown as if it were the truth. */
export function lockedValue(k: { packages: readonly Pkg[] }): unknown {
  const lockers = k.packages.filter((p) => p.envOverrides);
  return (lockers.find((p) => p.package === "web") ?? lockers[0])?.display ?? null;
}

/** Web's writer's half (instanceAdminServer.ts webLockRefusal): web's own environment sets this key
 *  — one of web's keys, an env name of it won in web's own resolution. A key no environment can set
 *  (`env: []`, every pattern key) is never locked, and an install value is not "locked", it is
 *  install-tier (refused as such). */
export function lockedInWeb(e: { key: string; tier: string; env: readonly string[]; packages: readonly string[] }, resolve: (key: string) => { source: string }): boolean {
  return e.tier !== "install" && e.env.length > 0 && e.packages.includes("web") && resolve(e.key).source === "env";
}
