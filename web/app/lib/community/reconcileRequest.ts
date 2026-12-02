// Ask for a community reconciler run (the host, or the runner folder: reconcileRun.ts) after a site change the reconciler applies (a ban, a
// timeout, a lift). SERVER ONLY. Best effort: the change is saved either way, and the timer's next
// run applies it.
import { askRun } from "./reconcileRun.ts";
import { reconcilerOn } from "./reconcilerOn.ts";

type Ask = () => Promise<{ ok: boolean }>;

/** True when the host was asked. An install without the reconciler is never asked. */
export async function requestReconcile(on: boolean = reconcilerOn(), ask: Ask = () => askRun("apply")): Promise<boolean> {
  if (!on) return false;
  try {
    return (await ask()).ok;
  } catch {
    return false;
  }
}
