// The Admin Panel's layout as data: its sections, each section's sub-tabs, and where every
// instance key lives. Pure, so adminLayout.test.ts can prove nothing falls out of the panel.

import { SETUP_GUIDES } from "../../lib/setup/setupGuideMap.ts";
import { INSTANCE_KEYS } from "../../lib/instanceSchema.generated.mjs";
import type { PanelPlace } from "../../lib/panelSearch.ts";
import { ON_NAMES } from "./keyRowText.ts";

/** The sections, in order — the rail's groups (adminRail walks them).
 *  @test-only adminLayout.test.ts walks every section's cards through it; the panel reads the
 *  sections through adminRail, in this file. */
export const ADMIN_SECTIONS = [
  { key: "ai", label: "AI" },
  { key: "utility", label: "Utility" },
  { key: "payments", label: "Payments" },
  { key: "platforms", label: "Platforms" },
  { key: "site", label: "Site" },
  // The doctor's checks.
  { key: "doctor", label: "Doctor" },
  // The update channel.
  { key: "updates", label: "Updates" },
] as const;
export type AdminSection = (typeof ADMIN_SECTIONS)[number]["key"];

/** Where the panel opens when nothing names a place: the site's own settings, not AI. */
export const ADMIN_HOME: AdminSection = "site";

// Each place's `id` is its ADDRESS (`/admin?at=<id>`): written here by hand and never derived from
// its label or its position, so a link made today still opens it after the place is renamed or
// moved to another group. adminAddress.test.ts holds every id unique and literal.
const AI_SUBS = [
  { key: "models", id: "models", label: "Models" },
  { key: "bot", id: "bot", label: "Chat Bot" },
  { key: "automod", id: "automod", label: "Automod" },
  { key: "helpdesk", id: "helpdesk", label: "Help Desk" },
  { key: "embeddings", id: "embeddings", label: "Embeddings" },
] as const;
/** An AI place: the product's, or "scoring" — the owner plugin's place for its score.* tasks
 *  (ADR 0128: a public install has none, so the product rail has no Scoring tab). */
export type AiSub = (typeof AI_SUBS)[number]["key"] | "scoring";

/** One place in a section. `depth: 1` nests it under the place before it in the rail. `id` is its
 *  address (above). */
export type AdminSub = { key: string; id: string; label: string; depth?: 0 | 1 };

/** Sub-tabs per section. An empty list = the section is one page of its own (Doctor, Updates).
 *  @test-only adminLayout.test.ts walks every section's places through it; the panel reads them
 *  through adminRail in this file (and an install's own tools may read it too). */
export const SUBS: Record<AdminSection, readonly AdminSub[]> = {
  ai: AI_SUBS,
  // The timer, the support bar and the stream effects live in OBS's own sub-sections, not the mod
  // panel.
  utility: [
    { key: "obs", id: "obs", label: "OBS" },
    { key: "timer", id: "timer", label: "Timer", depth: 1 },
    { key: "bar", id: "support-bar", label: "Support bar", depth: 1 },
    { key: "effects", id: "effects", label: "Effects", depth: 1 },
    { key: "tts", id: "voice", label: "TTS" },
    { key: "webhooks", id: "webhooks", label: "Webhooks" },
    { key: "announce", id: "announcements", label: "Announcements" },
    { key: "push", id: "notifications", label: "Notifications" },
  ],
  // "Payment history", not "History": no label is in both panels (the mod panel has Mod history).
  // Points and store: the admin's read-only view of balances and what the store sold (task 87).
  payments: [{ key: "history", id: "payment-history", label: "Payment history" }, { key: "economy", id: "points-economy", label: "Points and store" }, { key: "connections", id: "payment-connections", label: "Connections" }],
  // The Stream tab's embed switches have their home here too.
  platforms: [
    { key: "player", id: "player", label: "Player" },
    { key: "youtube", id: "youtube", label: "YouTube" }, { key: "twitch", id: "twitch", label: "Twitch" }, { key: "kick", id: "kick", label: "Kick" },
    { key: "streamplace", id: "streamplace", label: "Streamplace" }, { key: "emotes", id: "emotes", label: "Emotes" },
  ],
  // The site currency has its own screen beside the site's cards.
  // Badges and Support tickets live here, not in the mod panel.
  site: [
    { key: "general", id: "site-settings", label: "Site" }, { key: "community", id: "community", label: "Community" }, { key: "discord", id: "discord", label: "Discord", depth: 1 }, { key: "points", id: "points", label: "Points" }, { key: "leaderboard", id: "leaderboard", label: "Leaderboard" },
    { key: "badges", id: "badges", label: "Badges" }, { key: "tickets", id: "support-tickets", label: "Support tickets" }, { key: "moderators", id: "moderators", label: "Moderators" },
  ],
  doctor: [],
  updates: [],
};

/** A place that was folded into another keeps its old address (links made before still open it):
 *  the old address → the place it opens now. Task 101: Platforms › Discord (the bridge's naming
 *  templates and its door) joined Site › Discord, which already held the bridge's links, so Discord
 *  is one place. */
export const PLACE_ALIASES: Readonly<Record<string, string>> = { "discord-bridge": "discord" };
/** The same for an old `/admin/<section>?sub=<sub>` link: `<section>/<sub>` → `<section>/<sub>`. */
const OLD_PLACES: Readonly<Record<string, string>> = { "platforms/discord": "site/discord" };

/** The address of a section that is one page of its own (no sub-tabs). */
const SECTION_PLACE_ID: Readonly<Record<string, string>> = { doctor: "doctor", updates: "updates" };

/** A plugin's Admin Panel place, as the layout reads it (app/lib/plugins/types.ts AdminPanelEntry). */
export type PluginPlace = { section: string; key: string; label: string; after?: string };

/** One item of the Admin Panel's rail: a section's place (or a section of its own). */
export type AdminRailItem = {
  /** `<section>/<sub>`, or the section alone when it has no places. */
  id: string;
  section: AdminSection;
  sub: string | null;
  label: string;
  group: string;
  depth: 0 | 1;
  /** Registered by the install's plugin. */
  plugin: boolean;
  /** Its address (`/admin?at=<address>`): the place's own id; a plugin place's is its key. */
  address: string;
};

const ADMIN_GROUP: Record<AdminSection, string> = {
  ai: "AI", utility: "Utility", payments: "Payments", platforms: "Platforms", site: "Site", doctor: "Install", updates: "Install",
};

/** The whole rail, in order: every section's places, with the plugin's places after the one each
 *  names (nested under it) — or at the section's end. Doctor and Updates are one item each. */
export function adminRail(plugins: readonly PluginPlace[] = []): AdminRailItem[] {
  const out: AdminRailItem[] = [];
  for (const sec of ADMIN_SECTIONS) {
    const group = ADMIN_GROUP[sec.key];
    if (!SUBS[sec.key].length) {
      out.push({ id: sec.key, section: sec.key, sub: null, label: sec.label, group, depth: 0, plugin: false, address: SECTION_PLACE_ID[sec.key] ?? "" });
      continue;
    }
    const mine = plugins.filter((p) => p.section === sec.key && !SUBS[sec.key].some((x) => x.key === p.key));
    const items: AdminRailItem[] = SUBS[sec.key].map((x) => ({ id: `${sec.key}/${x.key}`, section: sec.key, sub: x.key, label: x.label, group, depth: x.depth ?? 0, plugin: false, address: x.id }));
    for (const p of mine) {
      const item: AdminRailItem = { id: `${sec.key}/${p.key}`, section: sec.key, sub: p.key, label: p.label, group, depth: p.after ? 1 : 0, plugin: true, address: p.key };
      const at = p.after ? items.findIndex((x) => x.sub === p.after) : -1;
      if (at < 0) items.push({ ...item, depth: 0 });
      else {
        // After the named place AND anything already nested under it.
        let end = at + 1;
        while (end < items.length && items[end]!.depth === 1) end++;
        items.splice(end, 0, item);
      }
    }
    out.push(...items);
  }
  return out;
}

/** The rail item a URL names (`/admin/<section>?sub=<sub>`), or the section's first place. */
export function adminItemFor(items: readonly AdminRailItem[], section: AdminSection, sub: string | null | undefined): AdminRailItem {
  const moved = sub ? OLD_PLACES[`${section}/${sub}`] : undefined;
  if (moved) { const it = items.find((x) => x.id === moved); if (it) return it; }
  return items.find((x) => x.section === section && (sub ? x.sub === sub : true))
    ?? items.find((x) => x.section === section)
    ?? items[0]!;
}

/** The link to an address: a place's id, a card's id or a setting's key (adminAddress.ts). */
export function adminAtHref(address: string): string {
  return `/admin?at=${encodeURIComponent(address)}`;
}

/** The URL of a rail item — the page form keeps it in the address bar: the place's address, so a
 *  link copied from there survives the place moving. A place the product rail does not know (a
 *  plugin's, named by section and sub alone) keeps the old `/admin/<section>?sub=<sub>` form,
 *  which still opens it. */
export function adminHref(item: Pick<AdminRailItem, "section" | "sub"> & { address?: string }): string {
  const address = item.address ?? adminRail().find((x) => x.section === item.section && x.sub === item.sub)?.address;
  if (address) return adminAtHref(address);
  return item.sub ? `/admin/${item.section}?sub=${encodeURIComponent(item.sub)}` : `/admin/${item.section}`;
}

// A switch renamed for what On does (keyRowText ON_NAMES) is matched by its new name and its old.
const KEY_LABEL = new Map<string, string>((INSTANCE_KEYS as readonly { key: string; label?: string }[]).map((e) => [e.key, `${ON_NAMES[e.key]?.label ?? ""} ${e.label ?? ""}`.trim()]));
// Each key's hint (its description) is searched too.
const KEY_HINT = new Map<string, string>((INSTANCE_KEYS as readonly { key: string; description?: string }[]).map((e) => [e.key, e.description ?? ""]));

/** Words the search also matches for a place with no key cards of its own. */
const EXTRA_WORDS: Record<string, string> = {
  "ai/models": "anthropic openai model provider key", "ai/bot": "bot name account trigger speak",
  "ai/automod": "moderation classify model",
  "ai/helpdesk": "help desk support answers", "ai/embeddings": "memory vectors embed",
  "utility/timer": "subathon clock countdown", "utility/bar": "goal colors shape overlay",
  "utility/effects": "alerts sounds overlay", "utility/webhooks": "webhook webhooks endpoint home assistant lights signature post http", "utility/announce": "announce announcement go live going live alerts discord everyone room ping", "utility/push": "notifications push phone devices web push vapid ntfy unifiedpush own address quiet hours", "utility/obs": "obs browser source overlay rig bubble poll sticker", "payments/history": "refunds failures totals donations", "payments/economy": "balances balance wallet wallets currency circulation earned bought purchases purchased sold store items points coins",
  "platforms/player": "embed embeds sources watch page", "site/badges": "badge price unlock", "site/community": "channels categories roles rooms spaces archive encryption retention runs put back", "site/discord": "discord bridge links link unlink channel server ooye", "site/tickets": "help requests bug reports", "site/points": "currency store prices", "site/leaderboard": "boards ranks home top", "platforms/emotes": "7tv bttv ffz emote sets refresh",
  doctor: "health checks logs", updates: "release version upgrade",
};

/** A place's own search words (above), for the settings search (adminFind.ts). */
export function placeWords(item: Pick<AdminRailItem, "id">): string {
  return EXTRA_WORDS[item.id] ?? "";
}

/** The rail items a search matches: the place's name, its group, its cards' titles and every key's
 *  label, name and hint on it. An empty query matches everything. */
export function adminSearch(items: readonly AdminRailItem[], query: string): AdminRailItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  return items.filter((it) => {
    const groups = KEY_GROUPS.filter((g) => g.section === it.section && g.sub === it.sub);
    const hay = [
      it.label, it.group, EXTRA_WORDS[it.id] ?? "",
      ...groups.flatMap((g) => [g.title, g.blurb ?? "", ...g.keys, ...g.keys.map((k) => KEY_LABEL.get(k) ?? ""), ...g.keys.map((k) => KEY_HINT.get(k) ?? "")]),
    ].join(" ").toLowerCase();
    return hay.includes(q);
  });
}

/** The Admin Panel places a query matches, for the mod panel's search. An
 *  empty query lists nothing — the other panel shows only search results. */
export function adminPlacesFor(query: string, plugins: readonly PluginPlace[] = []): PanelPlace[] {
  if (!query.trim()) return [];
  return adminSearch(adminRail(plugins), query).map((x) => ({ panel: "admin", id: x.id, label: x.label, group: x.group }));
}

/** The section + sub an Admin Panel place id names (`ai/bot` → ai, bot). */
export function adminPlaceParts(id: string): { section: AdminSection; sub: string | null } | null {
  const [section, sub] = id.split("/");
  return section && isAdminSection(section) ? { section, sub: sub ?? null } : null;
}

export function isAdminSection(s: string): s is AdminSection {
  return ADMIN_SECTIONS.some((x) => x.key === s);
}

/** One card of key rows: which section and sub-tab it sits in, its title, its keys in order. */
/** `ownerOnly`: shown only on an install with a site plugin (the OBS WebSocket path). */
export type KeyGroup = {
  /** The card's address (`/admin?at=<id>`): a literal, never made from its title or its place, so
   *  a link to it survives the card being renamed or moved (adminAddress.test.ts). */
  id: string;
  section: AdminSection; sub: string | null; title: string;
  /** What the card is for, in words: SEARCH words only (adminFind.ts, adminSearch) — never drawn on
   *  the page (task 101: no explainer text in the product). */
  blurb?: string;
  keys: readonly string[]; ownerOnly?: boolean;
  /** Every row shown, none edited here: the values the install was made with. */
  readOnly?: boolean;
  /** Under the page's Advanced fold. */
  advanced?: boolean;
  /** The card starts closed (a fold with its title as the summary). */
  folded?: boolean;
  /** Rows shown only once they hold a value (a fresh install never sets them). */
  hideUnset?: readonly string[];
  /** Rows shown only while another key holds one of these values. */
  onlyWhen?: Readonly<Record<string, { key: string; is: readonly string[] }>>;
};

/** Keys no card shows, each with why. Every other key the Credentials page lists is on exactly one
 *  card.
 *  @test-only adminLayout.test.ts holds every other key to exactly one card and each of these to a reason. */
export const UNPLACED: Readonly<Record<string, string>> = {
  "bugReports.enabled": "nothing sends bug reports yet; shown once a sender exists",
  "youtube.oauthClientId": "for posting into YouTube chat, which ships in a later release",
  "youtube.oauthClientSecret": "for posting into YouTube chat, which ships in a later release",
  // The OBS WebSocket path is the owner plugin's, set on the server.
  "obs.url": "the OBS WebSocket path, which the product does not use (the rig page replaces it)",
  "obs.password": "the OBS WebSocket path, which the product does not use (the rig page replaces it)",
  "obs.soundSource": "the OBS WebSocket path, which the product does not use (the rig page replaces it)",
  "obs.botScene": "the OBS WebSocket path, which the product does not use (the rig page replaces it)",
  "obs.botSource": "the OBS WebSocket path, which the product does not use (the rig page replaces it)",
  "obs.botShowScene": "the OBS WebSocket path, which the product does not use (the rig page replaces it)",
  "announce.roomId": "picked from the community's rooms in the Announcements page's own card, never typed",
  "announce.as": "chosen under Post as in the Announcements page's own card (Me, or A separate account)",
  "home.layout": "arranged on Home itself (Edit layout, then Use for everyone), never typed",
  "announce.meSession": "made by Use my account and ended by Stop using my account on the Announcements page; never typed",
  // The everyday controls of the go-live announcement live on the Stream tab, beside the stream.
  "announce.onGoLive": "edited in the Stream tab's Announcement card, beside the stream",
  "announce.ping": "edited in the Stream tab's Announcement card, beside the stream",
  "announce.template": "edited in the Stream tab's Announcement card, with a preview of the post",
  "push.vapidKey": "the site makes its own push key (stream-api push-keys.js); nobody types or sees it",
};

/** Every card, in order — the move table as code.
 *  @test-only adminLayout.test.ts checks every card against the schema and the sub-tab list; the
 *  panel itself reads cards through keyGroupsFor. */
/** The Sign-in providers card's rows: per slot its switch, then what it needs (ADR 0154). */
const SIGNIN_KEYS = ["google", "discord", "twitch", "oidc"].flatMap((s) => s === "oidc"
  ? [`signin.${s}.enabled`, `signin.${s}.issuer`, `signin.${s}.clientId`, `signin.${s}.clientSecret`, `signin.${s}.humanName`]
  : [`signin.${s}.enabled`, `signin.${s}.clientId`, `signin.${s}.clientSecret`]);

export const KEY_GROUPS: readonly KeyGroup[] = [
  { id: "ai-keys", section: "ai", sub: "models", title: "Built-in connection keys", blurb: "The keys for the built-in Anthropic and OpenAI connections above.", keys: ["anthropic.apiKey", "openai.apiKey"] },
  { id: "bot-account", section: "ai", sub: "bot", title: "Accounts", keys: ["bot.matrixId"] },
  { id: "bot-usernames", section: "ai", sub: "bot", title: "Bot usernames", keys: ["chat.botUsernames"], advanced: true },

  // Each module's switch sits on its own feature's page; there is no Modules tab.
  { id: "obs-switch", section: "utility", sub: "obs", title: "OBS", keys: ["modules.obs"] },
  { id: "timer-scene", section: "utility", sub: "obs", title: "Timer", keys: ["timer.pauseScene"] },
  // "ElevenLabs", not "Voice": the card holds a setting named Voice (task 88, rule 7: said once).
  { id: "tts-voice", section: "utility", sub: "tts", title: "ElevenLabs", keys: ["tts.enabled", "elevenlabs.apiKey", "tts.voiceCasual", "tts.voiceLoud"] },
  { id: "tts-playback", section: "utility", sub: "tts", title: "Playback", keys: ["tts.sink", "tts.dualVoice", "tts.clipsDir"] },
  // The endpoints themselves are the Webhooks page's own list (WebhooksPanel), not keys.
  { id: "webhooks-switch", section: "utility", sub: "webhooks", title: "Webhooks", keys: ["modules.webhooks"] },
  // The room is the Announcements page's own picker (AnnouncePanel): one of the community's rooms, never typed.
  { id: "announce-switch", section: "utility", sub: "announce", title: "Go-live announcements", keys: ["modules.announce"] },
  { id: "announce-account", section: "utility", sub: "announce", title: "The account it posts as", blurb: "An account of its own on the community's server. It gets only the power to post in the room, and to notify everyone while the ping is on: 40 where that asks more than a member has, below a mod's 50, which would also let it moderate. The community's runs set this; by hand, Check says what is missing. A room linked to a read-only Discord channel asks 50 to post: there it can moderate too.", keys: ["announce.accountId", "announce.matrixToken"],
    // Only while Post as is "A separate account" (the default, Me, needs neither).
    onlyWhen: { "announce.accountId": { key: "announce.as", is: ["account"] }, "announce.matrixToken": { key: "announce.as", is: ["account"] } } },
  { id: "push-devices", section: "utility", sub: "push", title: "Notifications on devices", blurb: "Each signed-in person turns notifications on for their own devices in Settings → Notifications: the stream going live, and an announcement posted from the Announcements page. Nobody gets one without pressing the button. A person on a phone without Google's push can send theirs to their own ntfy topic instead (the last switch here turns that off). The site makes its own push key; the Doctor's row says how the last notification went.", keys: ["modules.push", "push.extraHosts", "push.ownAddress"] },

  { id: "stripe", section: "payments", sub: "connections", title: "Stripe", keys: ["modules.stripe", "stripe.secretKey", "stripe.publishableKey", "stripe.webhookSecret", "stripe.supporterPriceId"] },
  { id: "paypal", section: "payments", sub: "connections", title: "PayPal", keys: ["modules.paypal", "paypal.env", "paypal.clientId", "paypal.clientSecret", "paypal.webhookId", "paypal.plans"] },
  { id: "patreon", section: "payments", sub: "connections", title: "Patreon", blurb: "The webhook secret counts new pledges on the support bar. The client and the creator token let patrons link their Patreon account here: their payments are then credited to them, and the perks card above decides what each tier gives. The site never shows a patron's real name: it reads only their Patreon account number and membership, and a pledge alert shows their Patreon username if they made one, else “A patron”.", keys: ["patreon.webhookSecret", "patreon.clientId", "patreon.clientSecret", "patreon.creatorRefreshToken", "patreon.tierMap"] },
  { id: "donation-services", section: "payments", sub: "connections", title: "Other", blurb: "Ko-fi and Streamlabs.", keys: ["kofi.verificationToken", "streamlabs.socketToken"] },
  { id: "support-links", section: "payments", sub: "connections", title: "Links", blurb: "Where support links point outside the site.", keys: ["money.subscribeUrl", "money.supportLine", "site.donateUrl"] },

  { id: "player-sources", section: "platforms", sub: "player", title: "Player", blurb: "Which live sources the watch page offers. The Stream tab switches the same setting.", keys: ["player.embedsOff"] },
  { id: "youtube-channel", section: "platforms", sub: "youtube", title: "YouTube", keys: ["modules.youtube", "platform.youtube.channelId", "platform.youtube.vodPlaylist", "youtube.apiKey"] },
  { id: "twitch-channel", section: "platforms", sub: "twitch", title: "Twitch", keys: ["platform.twitch.channel", "platform.twitch.broadcasterId", "twitch.clientId", "twitch.clientSecret"] },
  { id: "kick-channel", section: "platforms", sub: "kick", title: "Kick", keys: ["platform.kick.slug", "platform.kick.userId", "kick.clientId", "kick.clientSecret", "kick.chatroomId", "kick.channelId"] },
  { id: "streamplace-channel", section: "platforms", sub: "streamplace", title: "Streamplace", keys: ["platform.streamplace.did", "platform.streamplace.channel"] },

  // The streamer's name first: the one row here a new install edits from the start.
  { id: "streamer", section: "site", sub: "general", title: "Streamer", keys: ["streamer.displayName", "streamer.matrixId"] },
  { id: "site-name", section: "site", sub: "general", title: "Site", keys: ["site.name", "site.shortName", "site.description", "site.tagline", "site.homeHeading", "site.homeIntro", "site.iconSet"] },
  { id: "legal", section: "site", sub: "general", title: "Legal", blurb: "Who runs the site, as the Terms, Privacy and About pages name it, and the liability cap the Terms state.", keys: ["legal.operator", "legal.contactEmail", "legal.governingLaw", "legal.effectiveDate", "legal.liabilityCapUsd"] },
  // Federation and sign-in from other servers are two cards on purpose (on two pages): they read as
  // one switch when they share a heading, and they are not one.
  { id: "federated-signin", section: "site", sub: "general", title: "Sign-in from other servers", blurb: "Who may sign in HERE with an account made on another Matrix server. This is not federation, which is about servers exchanging messages. This site's own server always signs in. Server names are matched exactly; a change applies at once, to people already signed in too.", keys: ["auth.federatedSignin", "auth.federatedAllow", "auth.federatedDeny"] },
  // The install's own account that runs those rooms: set when the site was installed, never here.
  { id: "community-service", section: "site", sub: "general", title: "Community service", readOnly: true,
    blurb: "The account this install uses to run the community. Nothing to change here.",
    keys: ["community.serviceLocalpart", "community.reconciler"] },
  { id: "channel-rules", section: "site", sub: "general", title: "Channels",
    blurb: "How the server looks after the community's channels.",
    keys: ["community.keepElementEdits", "community.retentionCapDays"] },
  { id: "auto-pin", section: "site", sub: "general", title: "Auto-pin", blurb: "A chat message with enough upvotes pins itself at the top of chat. It never replaces a moderator's pin. A change applies at the next vote.",
    keys: ["chat.autoPin.off", "chat.autoPin.votes", "chat.autoPin.chattersPerVote", "chat.autoPin.maxVotes", "chat.autoPin.minutes"] },
  { id: "streamer-highlight", section: "site", sub: "general", title: "Streamer highlight", blurb: "An admin clicks a chat message to show everyone which one is being answered on stream. A change applies at the next click.",
    keys: ["chat.spotlight.off"] },
  { id: "phone-alerts", section: "site", sub: "general", title: "Alerts to your phone", blurb: "Where alerts for whoever runs the site are pushed: urgent ones and quiet ones, the server's own (a failed backup or update, low disk) included.", keys: ["ntfy.wakeUrl", "ntfy.quietUrl"] },
  { id: "running", section: "site", sub: "general", title: "Running the site", keys: ["site.timeZone", "site.dataSince", "updates.quietHour"] },
  { id: "mail", section: "site", sub: "general", title: "Mail", blurb: "Optional. With a mail server, people can reset a forgotten password by mail, and a new account confirms its address. Without one, neither (as on a new install). A change applies when the server re-renders the sign-in service, which saving asks for; run sudo blackbranch mail test <your address> on the server to try it.",
    keys: ["mail.smtp.host", "mail.smtp.port", "mail.smtp.mode", "mail.smtp.username", "mail.smtp.password", "mail.from"] },
  { id: "signin-providers", section: "site", sub: "general", title: "Sign-in providers", blurb: "Optional. Each one switched on adds a \"Continue with …\" button to the sign-in page, so people can sign in with an account they already have. Make the app at the provider, paste the redirect URL shown under its switch there, then fill in its id and secret here. A change applies when the server re-renders the sign-in service, which saving asks for. Switched off, its button goes; people who signed in with it keep the link and use it again once it is back on (for your own OpenID server: at the same address — another address is another server, and nobody's link carries over to it).",
    keys: SIGNIN_KEYS,
    onlyWhen: Object.fromEntries(SIGNIN_KEYS.filter((k) => !k.endsWith(".enabled")).map((k) => [k, { key: `${k.slice(0, k.lastIndexOf("."))}.enabled`, is: ["true"] }])) },
  { id: "backups", section: "site", sub: "general", title: "Backups", blurb: "Where the nightly backup goes. A change applies at the next backup; run sudo blackbranch backup on the server to try it now.",
    keys: ["backup.target", "backup.repository", "backup.s3.region", "backup.s3.accessKeyId", "backup.s3.secretAccessKey", "backup.keepDaily", "backup.keepWeekly"],
    onlyWhen: Object.fromEntries(["backup.s3.region", "backup.s3.accessKeyId", "backup.s3.secretAccessKey"].map((k) => [k, { key: "backup.target", is: ["s3"] }])) },
  // Every value the install was made with, in one closed card at the bottom: the addresses, the
  // homeserver and its sign-in client, the two rooms the bootstrap made. Changed on the server.
  { id: "install-values", section: "site", sub: "general", title: "Install values", folded: true, readOnly: true,
    blurb: "Set when this site was installed. The addresses, the server name and the sign-in client are the install's identity and never change.",
    keys: ["site.origin", "site.apiOrigin", "site.apiWsOrigin", "matrix.serverName", "matrix.baseUrl", "matrix.federationServer",
      "matrix.oauth.issuer", "matrix.oauth.clientId", "matrix.oauth.clientSecret", "site.legacyId", "matrix.legacyNamespace"],
    hideUnset: ["site.legacyId", "matrix.legacyNamespace"] },

  // Site → Community: the channels, roles and runs are CommunityPanel's own; these cards sit under them.
  { id: "federation", section: "site", sub: "community", title: "Federation and sign-up", blurb: "Federation lets other Matrix servers exchange messages with this community's rooms. It does not decide who may sign in here: the Sign-in from other servers card on the Site page does.", keys: ["matrix.federation", "matrix.registration"] },
  // The two rooms the server's community setup made. The installer passes neither id to any
  // service: `blackbranch matrix bootstrap` records them in the database. Facts, not settings.
  { id: "community-rooms", section: "site", sub: "community", title: "Community rooms", readOnly: true,
    blurb: "The community space and #general, as the server made them.",
    keys: ["matrix.rooms.hub", "matrix.rooms.general"] },
  // The accounts the community's server treats as a chat bridge's own: listed here, never taken from a room.
  { id: "bridge-accounts", section: "site", sub: "community", title: "Bridge accounts",
    blurb: "Accounts that belong to a chat bridge; their power is left alone and they are never kicked. A room that looks bridged by an account not listed here is named in the community's runs.",
    keys: ["community.bridgeAccounts"] },

  // Site → Discord: the bridge's own settings, under the links (DiscordLinksPage). Until task 101 this
  // card was Platforms › Discord, a second Discord place; its address `discord-bridge` still opens here.
  { id: "discord-bridge-settings", section: "site", sub: "discord", title: "Bridge", blurb: "The Discord bridge on the community server: how it names Discord people, and its address and key when it runs on another machine than this site.", keys: ["discordBridge.usernameTemplate", "discordBridge.displaynameTemplate", "discordBridge.doorUrl", "discordBridge.doorKey"] },

  // Site → Leaderboard: Home's Leaderboard on or off, and which boards it offers.
  { id: "leaderboard-boards", section: "site", sub: "leaderboard", title: "Leaderboard", keys: ["leaderboard.off", "leaderboard.hidden"] },

  // Site → Moderators: the accounts treated as staff besides the streamer and the bot (staff.ts). Not the
  // Staff role (site.users.is_staff), which is the Staff list above this card.
  { id: "house-accounts", section: "site", sub: "moderators", title: "House accounts", blurb: "Always Supporters, with badges set by hand, and listed with the bots in the community.", keys: ["staff.extraMatrixIds"] },

  // Site → Points. The Store prices card is PointsPanel's own (it is a table, not keys).
  { id: "points-name", section: "site", sub: "points", title: "Name and look", blurb: "What people read wherever points show.", keys: ["currency.name", "currency.namePlural", "currency.symbol", "currency.icon", "community.scoreName"] },
  { id: "points-buying", section: "site", sub: "points", title: "Buying", keys: ["currency.purchasable"] },
  { id: "points-earning", section: "site", sub: "points", title: "Earning", blurb: "What each kind of taking part pays, and the caps on it. Changes apply to the next award.", keys: [
    "currency.earn.firstMessage", "currency.earn.message", "currency.earn.messageCooldownMinutes",
    "currency.earn.voteCast", "currency.earn.votesPerStream",
    "currency.earn.upvoteReceived", "currency.earn.paidUpvotesPerVoter",
    "currency.earn.watchCap", "currency.earn.watchMinutesPerPoint", "currency.earn.clockMultiplier",
  ] },

];

/** A key as a card reads it: what each service holds. */
type CardKey = { key: string; packages: readonly { package: string; display?: unknown }[] };

/** What a key holds now: the website's value where it reads the key, else the first service's. */
function heldValue(k: CardKey): unknown {
  return (k.packages.find((p) => p.package === "web") ?? k.packages[0])?.display ?? null;
}
const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

/** The rows a card shows, in its order: keys this install has (an owner-only module's keys need the
 *  site plugin), minus a `hideUnset` key that holds nothing and an `onlyWhen` key whose condition
 *  does not hold. */
export function shownKeys<K extends CardKey>(g: KeyGroup, keys: readonly K[], installed: (key: string) => boolean = () => true): K[] {
  const byKey = new Map(keys.map((k) => [k.key, k]));
  return g.keys.filter(installed).map((key) => byKey.get(key)).filter((k): k is K => {
    if (!k) return false;
    if (g.hideUnset?.includes(k.key) && isEmpty(heldValue(k))) return false;
    const when = g.onlyWhen?.[k.key];
    if (when) {
      const other = byKey.get(when.key);
      if (!other || !when.is.includes(String(heldValue(other) ?? ""))) return false;
    }
    return true;
  });
}

export function guidesFor(section: AdminSection, sub: string | null): string[] {
  // SETUP_GUIDES lives beside the server code that builds the guides (lib/setup/setupGuides.ts).
  return SETUP_GUIDES.filter((g) => g.section === section && g.sub === sub).map((g) => g.list);
}

export function keyGroupsFor(section: AdminSection, sub: string | null, ownerPlugin = true): KeyGroup[] {
  return KEY_GROUPS.filter((g) => g.section === section && g.sub === sub && (ownerPlugin || !g.ownerOnly));
}

// `radio`: the radio DJ is not one of the layout's AI features, so it shows under Models → Other tasks.
const AI_PREFIX: Record<string, AiSub> = { bot: "bot", automod: "automod", helpdesk: "helpdesk", embeddings: "embeddings", score: "scoring" };

/** The AI sub-tab a task (or a plugin's prompt) belongs to, by the first part of its id. An
 *  unmatched plugin task goes with the chat bot; an unmatched product task goes to Models. */
export function aiSubOf(id: string, group: "product" | "plugin"): AiSub {
  return AI_PREFIX[id.split(".")[0] ?? ""] ?? (group === "plugin" ? "bot" : "models");
}

/** Plain names for the three services, shown wherever a per-service status is listed. */
const SERVICE_NAME: Record<string, string> = {
  web: "website",
  "stream-api": "chat service",
  "stream-ingest": "ingest service",
};
export function serviceName(pkg: string): string {
  return SERVICE_NAME[pkg] ?? pkg;
}
