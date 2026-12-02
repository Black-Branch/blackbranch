// The process's one live feed (forumLive.ts), shared by every route that reads or writes it — on
// globalThis, so the vote route and the stream route reach the same watcher. SERVER ONLY.
import { createForumLive, type ForumLive } from "./forumLive.ts";
import { forumReader } from "./forumReader.ts";
import { shutdownSignal } from "./shutdownSignal.ts";

const G = globalThis as typeof globalThis & { __forumLive?: ForumLive };

export function forumLive(): ForumLive {
  if (!G.__forumLive) G.__forumLive = createForumLive({ changes: forumReader.changes, stop: shutdownSignal() });
  return G.__forumLive;
}

/** A vote or a pin changed what a room's readers see: every open Forums tab refetches it. */
export function forumChanged(roomId: string): void {
  forumLive().publish(roomId);
}
