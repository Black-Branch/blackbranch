// Mod history's words for the rows a platform's own moderation leaves (task 112): stream-api writes
// action platform_<kind> with performed_by "platform:<platform>" (stream-api/chat-mod.js); a
// moderator's Dismiss of the offer is platform_ban_dismissed (platformEvents.ts). Pure.
import { platformLabel } from "./platforms.ts";

const VERB: Readonly<Record<string, string>> = {
  platform_ban: "Banned on",
  platform_timeout: "Timed out on",
  platform_unban: "Unbanned on",
  platform_removed: "Removed on",
};

/** The row's action and who did it, in words; null for a row that is not a platform's. */
export function platformEventWords(action: string, performedBy: string): { action: string; by: string | null } | null {
  if (action === "platform_ban_dismissed") return { action: "Platform ban dismissed", by: null };
  const verb = VERB[action];
  const m = /^platform:([a-z]+)$/.exec(performedBy);
  if (!verb || !m) return null;
  const where = platformLabel(m[1]!);
  return { action: `${verb} ${where}`, by: where };
}
