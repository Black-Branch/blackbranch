// What a post's answer means, in words: the setup page's Test and the Stream tab's announcement say
// it the same way. Pure; client-safe.
import type { AnnouncementView } from "./announcer.ts";

/** A go-live post skipped because the owner switched go-live posts off: their own choice, never a
 *  fault (the announcer writes it; the Stream tab leaves it out of "Last post not sent"). */
export const SKIPPED_SWITCHED_OFF = "the go-live post is switched off";

/** The line for a post the route answered with; null when it answered no post. */
export function postOutcome(p: AnnouncementView | undefined, sentWords: string): string | null {
  if (!p) return null;
  if (p.status === "sent") return sentWords;
  if (p.status === "pending") return `Not posted yet: ${p.error ?? "waiting"} — it is tried again.`;
  return `Not posted: ${p.error ?? p.status}.`;
}
