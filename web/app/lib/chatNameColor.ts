// The colour a name wears in the site chat. Native users carry a validated site colour or a
// member tint. A platform name wears the platform's own per-user colour as far as the admin's
// choice for that platform allows (nameColorPolicy.ts): everyone's; only a line carrying the
// platform's subscriber or member badge (`isMember`, set by stream-ingest from the badge); or
// nobody's. Readable on the dark theme (readableColor). Null = no colour of its own: the chat
// paints the viewer's "Names with no color" choice.
import { PLATFORM_COLORS } from "./platformColors.ts";
import { readableColor } from "./colors.ts";
import { isNativePlatform, normalizePlatform } from "./nativePlatform.ts";
import { nameColorPolicy, type NameColorPolicy } from "./nameColorPolicy.ts";

export function chatNameColor(
  m: { platform: string; usernameColor?: string | null; isMember?: boolean },
  policy: NameColorPolicy = nameColorPolicy(),
): string | null {
  if (isNativePlatform(m.platform)) {
    const own = m.usernameColor ?? (m.isMember ? PLATFORM_COLORS[normalizePlatform(m.platform)] ?? "#71717a" : null);
    return own == null ? null : readableColor(own);
  }
  const choice = policy[m.platform] ?? "everyone";
  if (choice === "nobody" || (choice === "subs" && !m.isMember)) return null;
  return m.usernameColor == null ? null : readableColor(m.usernameColor);
}
