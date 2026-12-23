// Every Admin Panel address from before the regroup, and the place each opens now. ONE table: the
// old `/admin/<section>?sub=<sub>` links, the old bare `/admin/<section>` pages, and the place ids
// that no longer exist. adminMoves.test.ts walks the old layout, written out literally, through it:
// each old place opens the place that now holds what it held.
// Pure, no imports, so the page route and the layout both read it.

/** An old `<section>/<sub>` → the place id it opens now. */
const OLD_PAIRS: Readonly<Record<string, string>> = {
  "ai/models": "models", "ai/bot": "bot", "ai/automod": "automod", "ai/helpdesk": "helpdesk", "ai/embeddings": "embeddings",
  "utility/obs": "obs", "utility/timer": "timer", "utility/bar": "support-bar", "utility/effects": "support-bar",
  "utility/tts": "voice", "utility/webhooks": "webhooks", "utility/announce": "announcements", "utility/push": "announcements",
  "payments/history": "payment-history", "payments/economy": "points-economy", "payments/connections": "payments-stripe",
  "platforms/player": "player", "platforms/youtube": "youtube", "platforms/twitch": "twitch", "platforms/kick": "kick",
  "platforms/streamplace": "streamplace", "platforms/emotes": "emotes", "platforms/discord": "discord",
  "site/general": "name-and-look", "site/community": "community", "site/discord": "discord", "site/points": "points",
  "site/leaderboard": "points", "site/badges": "badges", "site/tickets": "support-tickets", "site/moderators": "moderators",
};

/** An old bare section page (or an old section with a sub it never had) → the place it opened on. */
const OLD_SECTIONS: Readonly<Record<string, string>> = {
  ai: "models", utility: "obs", payments: "payment-history", platforms: "player", site: "name-and-look", doctor: "doctor", updates: "updates",
};

/** A place id that is gone → the place that holds its content now. */
const PLACE_ALIASES: Readonly<Record<string, string>> = {
  "site-settings": "name-and-look", leaderboard: "points", effects: "support-bar", notifications: "announcements",
  "payment-connections": "payments-stripe", "discord-bridge": "discord",
};

/** The place id an address names now: an old place id's new one, else the address itself. */
export function placeAlias(at: string): string {
  return Object.hasOwn(PLACE_ALIASES, at) ? PLACE_ALIASES[at]! : at;
}

/** Whether a section name is one an old link used (`/admin/utility`). */
export function isOldSection(s: string): boolean {
  return Object.hasOwn(OLD_SECTIONS, s);
}

/** The place an old `<section>` + `<sub>` names, or null when the table does not know it (a new
 *  group's name, a plugin's place). An old section with an unknown sub opens its old first place. */
export function movedPlace(section: string, sub: string | null | undefined): string | null {
  const pair = `${section}/${sub ?? ""}`;
  if (sub && Object.hasOwn(OLD_PAIRS, pair)) return OLD_PAIRS[pair]!;
  return null;
}

/** The place an old bare section opened on, or null. */
export function oldSectionPlace(section: string): string | null {
  return Object.hasOwn(OLD_SECTIONS, section) ? OLD_SECTIONS[section]! : null;
}
