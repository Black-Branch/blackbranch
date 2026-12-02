// The Admin Panel search's words: how a query is read (spelling, small typos, filler words), the
// everyday words people type for a place, a card or a setting, and the answers that point OUT of
// the panel (a person's own settings). Pure data and text functions; adminFind.ts builds the
// results from them, adminLayout.ts's rail filter reads the same matcher.
//
// The everyday words come from what people were measured typing that found nothing (the second
// seat's flows: "password", "logo", "who can join", "text size", "refund", "colour") and from the
// words the setup guides and the Doctor use for each place — never invented synonyms. Each target
// is an ADDRESS (a place id, a card id or a setting key: adminAddress.ts), so a word keeps finding
// its setting after the regroup moves it.

import { foldSpelling } from "../../lib/spellingFold.ts";

/** One way to write a word: British and American spellings read as one (spellingFold.ts, shared
 *  with the settings search), and these everyday variants. */
const SPELLING: readonly [RegExp, string][] = [
  [/e-mail/g, "email"], [/sign-in/g, "signin"], [/sign in/g, "signin"], [/sign-up/g, "signup"], [/sign up/g, "signup"],
  [/log in/g, "login"], [/log-in/g, "login"],
];

/** Words a question is wrapped in ("how do I change the …"), dropped before matching. */
const FILLER = new Set([
  "a", "an", "the", "to", "of", "for", "my", "our", "i", "how", "do", "does", "can", "where", "is", "are",
  "what", "which", "change", "set", "setting", "settings", "make", "it", "in", "on", "me", "we", "be",
]);

/** Lower case, one spelling, and only letters, digits and spaces. */
export function normalize(s: string): string {
  let t = foldSpelling(s);
  for (const [re, to] of SPELLING) t = t.replace(re, to);
  return t.replace(/[^a-z0-9#]+/g, " ").trim();
}

/** The words of a text, normalized. */
export function words(s: string): string[] {
  const t = normalize(s);
  return t ? t.split(" ") : [];
}

/** The words of a query that carry meaning; all of them when every word is filler ("who"). */
export function queryWords(q: string): string[] {
  const all = words(q);
  const kept = all.filter((w) => !FILLER.has(w));
  return kept.length ? kept : all;
}

/** Edit distance with a swap of two neighbours counted as one edit (optimal string alignment). */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
}

/** How well one query word matches one text word: 1 the same, 0.9 its plural, 0.8 the start of it
 *  (four letters, or most of a short word: "ban" is not "banner"), 0.6 a typo of it (one edit from
 *  five letters, two from nine; `typos: false` turns that off), else 0.
 *  @test-only adminFind.test.ts pins the typo and short-word rules on it directly; the search
 *  reaches it through bestMatch and phraseMatch in this file. */
export function wordMatch(q: string, w: string, typos = true): number {
  if (q === w) return 1;
  // A plural or a verb ending is the same word.
  if (q.length >= 2 && (q === `${w}s` || q === `${w}es` || w === `${q}s` || w === `${q}es`)) return 0.9;
  if (q.length >= 2 && w.startsWith(q) && (q.length >= 4 || q.length * 5 >= w.length * 3)) return 0.8;
  const max = !typos ? 0 : q.length >= 9 ? 2 : q.length >= 5 ? 1 : 0;
  if (max && distance(q, w, max) <= max) return 0.6;
  return 0;
}

/** The best match of a query word among a text's words. */
export function bestMatch(q: string, ws: readonly string[], typos = true): number {
  let best = 0;
  for (const w of ws) { const m = wordMatch(q, w, typos); if (m > best) best = m; if (best === 1) break; }
  return best;
}

/** Everyday words per address. A query matching one of these phrases ranks its target first. */
export const EVERYDAY: Readonly<Record<string, readonly string[]>> = {
  // Measured: "password" landed on the top of Site → Site with nothing marked; "password reset" is the mail card's job.
  mail: ["password", "password reset", "reset password", "forgot password", "forgotten password", "email", "mail", "smtp", "confirm address"],
  "mail.smtp.password": ["mail password", "smtp password"],
  // Measured: "logo" found nothing. The site's icons are the Icon folder; the community's picture is its banner.
  "site.iconSet": ["logo", "icon", "icons", "favicon", "app icon", "picture", "brand"],
  community: ["banner", "community picture", "channels", "rooms", "roles", "encryption", "spaces"],
  "site-name": ["site name", "title", "name of the site", "description", "home page text", "brand"],
  // Measured: "who can join" found nothing.
  "matrix.registration": ["who can join", "who can signup", "signup", "join", "new accounts", "registration", "register", "invite only", "open signup", "close signup"],
  "federated-signin": ["who can join", "who can signin", "other servers", "matrix accounts from elsewhere", "block a server"],
  "signin-providers": ["login", "signin", "google", "discord login", "twitch login", "openid", "sso", "continue with"],
  // Measured: "refund" found the history only through its place words.
  "payment-history": ["refund", "refunds", "chargeback", "dispute", "failed payment", "payments", "money", "income", "earnings", "donations"],
  stripe: ["stripe", "card payments", "credit card", "money", "payments", "subscription", "subscribers", "supporter", "webhook"],
  paypal: ["paypal", "venmo", "money", "payments", "subscription"],
  "donation-services": ["kofi", "ko fi", "streamlabs", "tips", "donations", "money"],
  patreon: ["patreon", "patrons", "pledges", "link patreon", "membership", "creator token"],
  "support-links": ["donate link", "donate button", "subscribe link", "dono", "money"],
  "stripe.supporterPriceId": ["supporter price", "subscription price", "price"],
  discord: ["discord", "discord bot", "discord server", "bridge", "forum", "link discord", "import discord"],
  "discord-bridge-settings": ["discord bridge", "bridge address"],
  "signin.discord.enabled": ["discord login", "signin with discord"],
  announcements: ["go live", "going live", "live announcement", "announce", "ping everyone", "everyone"],
  notifications: ["go live", "push", "phone", "notifications", "devices", "ntfy"],
  "phone-alerts": ["alerts", "phone", "ntfy", "notify me", "problems", "outage"],
  backups: ["backup", "backups", "restore", "s3", "bucket", "sftp", "snapshot"],
  running: ["time zone", "timezone", "clock", "quiet hour", "update time"],
  "site.timeZone": ["time zone", "timezone"],
  "updates.quietHour": ["quiet hour", "update time", "night"],
  legal: ["terms", "privacy policy", "legal", "operator", "contact", "liability", "law"],
  "legal.contactEmail": ["contact email", "email"],
  moderators: ["mods", "moderators", "admins", "admin", "staff", "add a mod", "make admin"],
  "house-accounts": ["staff accounts", "house accounts"],
  timer: ["timer", "subathon", "countdown", "clock"],
  "support-bar": ["support bar", "goal", "progress bar"],
  effects: ["alerts", "sounds", "effects", "low timer"],
  voice: ["tts", "voice", "read aloud", "text to speech", "elevenlabs"],
  obs: ["obs", "overlay", "overlays", "browser source", "stream layout"],
  webhooks: ["webhook", "lights", "home assistant", "integration"],
  points: ["points", "currency", "coins", "store", "shop", "prices", "economy"],
  "points-earning": ["earn points", "points per message", "watch points"],
  leaderboard: ["leaderboard", "ranks", "top chatters"],
  badges: ["badges", "badge"],
  "support-tickets": ["tickets", "bug reports", "help requests", "support"],
  "auto-pin": ["pin", "pinned", "auto pin", "upvotes"],
  "streamer-highlight": ["highlight", "spotlight", "answering"],
  player: ["player", "embeds", "watch page", "video sources"],
  emotes: ["emotes", "7tv", "bttv", "ffz", "emoji"],
  youtube: ["youtube", "yt"],
  twitch: ["twitch"],
  kick: ["kick"],
  streamplace: ["streamplace", "bluesky"],
  bot: ["bot", "chat bot", "ai bot"],
  automod: ["automod", "filter", "spam", "auto moderation"],
  models: ["ai", "model", "openai", "anthropic", "api key", "claude", "gpt"],
  helpdesk: ["help desk", "helpdesk", "support answers"],
  embeddings: ["memory", "remember"],
  doctor: ["doctor", "health", "problems", "broken", "not working", "check", "status", "logs"],
  updates: ["update", "updates", "upgrade", "version", "release"],
  "install-values": ["domain", "address", "url", "server name"],
  federation: ["federation", "other matrix servers"],
  "streamer": ["streamer name", "my name", "display name"],
};

/** Questions whose answer is not in the Admin Panel at all: each person's own settings. A query
 *  matching one of the words gets the sentence instead of "nothing matches". Measured: "text size"
 *  found nothing; the viewer's Settings had "name color", "delete account" and "encryption" as misses. */
export const OUTSIDE: readonly { words: readonly string[]; says: string }[] = [
  { words: ["text size", "font", "font size", "line height", "theme", "dark mode", "light mode", "chat color", "text color", "timestamps", "chat look"],
    says: "Text size, fonts and the chat's colors are each person's own: their profile card → Settings." },
  { words: ["name color", "username color", "avatar", "profile picture", "pronouns", "my display name"],
    says: "Each person sets their own name color, picture and pronouns: their profile card → Edit profile." },
  { words: ["delete account", "delete my account", "remove my account", "close account"],
    says: "Each person deletes their own account: their profile card → Privacy → Delete my account." },
  { words: ["encryption", "security key", "recovery key", "verify device", "my devices"],
    says: "Each person's encryption and devices: their profile card → Devices & Security." },
  { words: ["link twitch", "link youtube", "link kick", "linked accounts", "link account", "link my account"],
    says: "Each person links their own platform accounts: their profile card → Linked accounts." },
  { words: ["my notifications", "notifications", "notify"],
    says: "Each person turns notifications on for their own devices: their profile card → Notifications." },
];

/** Whether a query and a phrase name the same thing: every meaning word of the query is in the
 *  phrase and covers at least half of it ("password" ~ "password reset"), or every word of the
 *  phrase is in the query ("how do I reset my password" ~ "reset password"). Typos count. */
export function phraseMatch(query: string, phrase: string): boolean {
  const q = queryWords(query);
  const p = queryWords(phrase);
  if (!q.length || !p.length) return false;
  const inPhrase = q.filter((x) => bestMatch(x, p) > 0).length;
  if (inPhrase === q.length && inPhrase * 2 >= p.length) return true;
  return p.every((x) => q.some((y) => wordMatch(y, x) > 0));
}

/** The out-of-panel answers a query asks for. */
export function outsideAnswers(query: string): string[] {
  if (!queryWords(query).length) return [];
  return OUTSIDE.filter((o) => o.words.some((w) => phraseMatch(query, w))).map((o) => o.says);
}

/** What the search says when nothing matches: never a dead end. */
export function nothingFound(query: string): string {
  return `Nothing in the Admin Panel is called “${query.trim()}”. Try one word for what it does (password, logo, payments, Discord, backup), or open the Doctor if something is broken.`;
}
