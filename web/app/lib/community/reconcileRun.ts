// Asking for a community reconciler run (apply after a change, report for "Check now"). SERVER ONLY.
//
// On the bundle the host starts it (requestHost: community-reconcile / community-report). An install
// that runs the reconciler under its own service manager instead names a folder in COMMUNITY_RUN_DIR:
// the site drops an empty `<mode>.req` there and the operator's path unit starts the run. Like the
// host's drop box, nothing but the name travels; the run's own result reaches the site's run log.
import { existsSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hostRequestsAvailable, requestHost } from "../hostRequests.ts";

export type RunAsk = { ok: true; requestedAt: string } | { ok: false; error: string };

/** The folder the operator's own runner watches, when it is set and there.
 *  @test-only exported for its own test; askRun and canAskRun are its callers */
export function runFolder(env: Record<string, string | undefined> = process.env): string | null {
  const d = env.COMMUNITY_RUN_DIR;
  if (!d || !d.startsWith("/")) return null;
  try { return existsSync(d) && statSync(d).isDirectory() ? d : null; } catch { return null; }
}

/** Can this install start a run at all (the bundle's host, or a runner folder)? */
export function canAskRun(env: Record<string, string | undefined> = process.env): boolean {
  return hostRequestsAvailable() || runFolder(env) !== null;
}

/** Ask for a run of `mode`. The bundle's host first; else the runner folder; else why not. */
export async function askRun(mode: "apply" | "report", env: Record<string, string | undefined> = process.env, host = { available: hostRequestsAvailable, request: requestHost }): Promise<RunAsk> {
  if (host.available()) return host.request(mode === "apply" ? "community-reconcile" : "community-report");
  const dir = runFolder(env);
  if (!dir) return { ok: false, error: "this install has no host request folder (it is not the bundle) and no runner folder (COMMUNITY_RUN_DIR)" };
  const requestedAt = new Date(Date.now() - 1000).toISOString().replace(/\.\d+Z$/, "Z");
  try {
    await writeFile(join(dir, `${mode}.req`), "");
  } catch {
    return { ok: false, error: "could not ask the community's runner" };
  }
  return { ok: true, requestedAt };
}
