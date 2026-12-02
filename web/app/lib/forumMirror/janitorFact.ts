// The Doctor's fact for the forum mirror's media janitor (row discord.janitor, config/doctor.mjs): the
// door's report, read once, judged by janitorState — the same reading the Forum card shows. SERVER ONLY.
import { forumMirrorSwitchedOn, mirrorAdminDeps } from "./mirrorServer.ts";
import { janitorState, type JanitorState } from "./janitorState.ts";

export type ForumJanitorFact = { enabled: boolean; janitor: JanitorState };

export async function forumJanitorFact(): Promise<ForumJanitorFact> {
  const d = mirrorAdminDeps();
  if (!d.transport) return { enabled: false, janitor: { state: "none" } };
  const st = await d.transport.status().catch(() => null);
  return { enabled: (await forumMirrorSwitchedOn()) === true, janitor: janitorState(!!st, st?.janitor, Date.now()) };
}
