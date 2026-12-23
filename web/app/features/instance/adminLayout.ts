// The Admin Panel's layout as data: its groups, each group's places, and where every instance key
// lives. Pure, so adminLayout.test.ts can prove nothing falls out of the panel.

import { SETUP_GUIDES } from "../../lib/setup/setupGuideMap.ts";
import { INSTANCE_KEYS } from "../../lib/instanceSchema.generated.mjs";
import type { PanelPlace } from "../../lib/panelSearch.ts";
import { ON_NAMES } from "./keyRowText.ts";
import { isOldSection, movedPlace, oldSectionPlace } from "./adminMoves.ts";

/** The groups, in order — the rail's headings (adminRail walks them).
 *  @test-only adminLayout.test.ts walks every group's places through it; the panel reads the
 *  groups through adminRail, in this file. */
export const ADMIN_SECTIONS = [
  { key: "overview", label: "Overview" },
  { key: "site", label: "Site" },
  { key: "community", label: "Community" },
  { key: "moderation", label: "Moderation" },
  { key: "stream", label: "Stream" },
  { key: "platforms", label: "Platforms" },
  { key: "payments", label: "Payments" },
  { key: "announcements", label: "Announcements" },
  { key: "ai", label: "AI" },
  { key: "system", label: "System" },
] as const;
export type AdminSection = (typeof ADMIN_SECTIONS)[number]["key"];

/** Where the panel opens when nothing names a place (and this person left it nowhere): the Overview. */
export const ADMIN_HOME = "overview";

/** One place: its `id` is its ADDRESS (`/admin?at=<id>`), written here by hand and never derived
 *  from its label or its position, so a link made today still opens it after the place is renamed
 *  or moved to another group (an id that is gone stays an alias in adminMoves.ts).
 *  adminAddress.test.ts holds every id unique and literal. */
export type AdminPlaceDef = { id: string; label: string };

/** Places per group, one level deep.
 *  @test-only adminLayout.test.ts walks every group's places through it; the panel reads them
 *  through adminRail in this file. */
export const PLACES: Record<AdminSection, readonly AdminPlaceDef[]> = {
  // What needs attention and every place with its state (OverviewPanel): state and links, no setting.
  overview: [{ id: "overview", label: "Overview" }],
  site: [
    { id: "name-and-look", label: "Name and look" }, { id: "sign-in", label: "Sign-in and accounts" },
    { id: "chat", label: "Chat" }, { id: "legal-pages", label: "Legal" },
    { id: "points", label: "Points and leaderboard" }, { id: "badges", label: "Badges" },
  ],
  community: [{ id: "community", label: "Channels and roles" }, { id: "discord", label: "Discord" }, { id: "support-tickets", label: "Support tickets" }],
  moderation: [{ id: "moderators", label: "Moderators" }, { id: "automod", label: "Automod" }],
  stream: [
    { id: "player", label: "Player" }, { id: "past-streams", label: "Past streams" }, { id: "obs", label: "Alerts and TTS control" }, { id: "timer", label: "Timer" },
    { id: "support-bar", label: "Support bar and effects" }, { id: "voice", label: "Voice for alerts" }, { id: "webhooks", label: "Webhooks" },
  ],
  platforms: [
    { id: "youtube", label: "YouTube" }, { id: "twitch", label: "Twitch" }, { id: "kick", label: "Kick" },
    { id: "streamplace", label: "Streamplace" }, { id: "peertube", label: "PeerTube" }, { id: "emotes", label: "Emotes" },
  ],
  // "Payment history", not "History": no label is in both panels (the mod panel has Mod history).
  payments: [
    { id: "payments-stripe", label: "Stripe" }, { id: "payments-paypal", label: "PayPal" }, { id: "payments-tiers", label: "Tiers" }, { id: "payments-services", label: "Ko-fi, Patreon, Streamlabs" },
    { id: "payment-history", label: "Payment history" }, { id: "points-economy", label: "Points and store" },
  ],
  announcements: [{ id: "announcements", label: "Going live and devices" }],
  ai: [{ id: "models", label: "Models" }, { id: "bot", label: "Chat bot" }, { id: "helpdesk", label: "Help desk" }, { id: "embeddings", label: "Memory" }],
  system: [{ id: "doctor", label: "Doctor" }, { id: "updates", label: "Updates" }, { id: "server", label: "Server settings" }],
};

/** The places whose page is the AI page's (AiPanel), by id; "scoring" is the owner plugin's place
 *  for its score.* tasks (ADR 0128: a public install has none). */
export type AiSub = "models" | "bot" | "automod" | "helpdesk" | "embeddings" | "scoring";
const AI_PLACES: readonly string[] = ["models", "bot", "automod", "helpdesk", "embeddings"];
export function isAiPlace(id: string): id is AiSub {
  return AI_PLACES.includes(id);
}

/** The one state word the Overview gives a place, and where it is read, by place id: a module's
 *  switch on one of the place's cards (On / Off), or a setup list shown on the place, done or not
 *  (Connected / Not set up; keyRowText guideDone, the guide's own verdict). A place not here gets no
 *  word. adminLayout.test.ts holds every switch to a card of its place and every list to its place. */
export type OverviewState = { switch: string } | { list: string };
export const OVERVIEW_STATE: Readonly<Record<string, OverviewState>> = {
  obs: { switch: "modules.obs" }, webhooks: { switch: "modules.webhooks" }, announcements: { switch: "modules.announce" },
  youtube: { switch: "modules.youtube" }, peertube: { switch: "modules.peertube" }, "payments-stripe": { switch: "modules.stripe" }, "payments-paypal": { switch: "modules.paypal" },
  twitch: { list: "core:twitch" }, kick: { list: "core:kick" }, streamplace: { list: "core:streamplace" },
  "payments-services": { list: "core:donations" }, voice: { list: "core:voice" },
};

/** A plugin's Admin Panel place, as the layout reads it (app/lib/plugins/types.ts AdminPanelEntry). */
export type PluginPlace = { section: string; key: string; label: string; after?: string };

/** One item of the Admin Panel's rail: a place, under its group. */
export type AdminRailItem = {
  /** Its address (`/admin?at=<id>`): the place's own id; a plugin place's is its key. */
  id: string;
  section: AdminSection;
  label: string;
  /** The group's label. */
  group: string;
  /** Registered by the install's plugin. */
  plugin: boolean;
};

/** The whole rail, in order: every group's places, with a plugin's place right after the one it
 *  names (at the same depth) — or at its group's end. A plugin key that is a product place's id
 *  is left out. */
export function adminRail(plugins: readonly PluginPlace[] = []): AdminRailItem[] {
  const own = new Set(ADMIN_SECTIONS.flatMap((s) => PLACES[s.key].map((x) => x.id)));
  const out: AdminRailItem[] = [];
  for (const sec of ADMIN_SECTIONS) {
    const items: AdminRailItem[] = PLACES[sec.key].map((x) => ({ id: x.id, section: sec.key, label: x.label, group: sec.label, plugin: false }));
    for (const p of plugins.filter((x) => x.section === sec.key && !own.has(x.key))) {
      const item: AdminRailItem = { id: p.key, section: sec.key, label: p.label, group: sec.label, plugin: true };
      const at = p.after ? items.findIndex((x) => x.id === p.after) : -1;
      if (at < 0) items.push(item);
      else items.splice(at + 1, 0, item);
    }
    out.push(...items);
  }
  return out;
}

/** Whether `/admin/<section>` names a group, or a section an old link used. */
export function isAdminSection(s: string): boolean {
  return ADMIN_SECTIONS.some((x) => x.key === s) || isOldSection(s);
}

/** The place an `/admin/<section>?sub=<sub>` link names: an old pair's new place (adminMoves.ts),
 *  a place of that group by its id (a plugin's place too), an old section's first place, else the
 *  group's first place — and the panel's home for a name nothing knows. */
export function legacyAddress(rail: readonly AdminRailItem[], section: string, sub: string | null | undefined): string {
  return movedPlace(section, sub)
    ?? (sub ? rail.find((x) => x.section === section && x.id === sub)?.id : undefined)
    ?? oldSectionPlace(section)
    ?? rail.find((x) => x.section === section)?.id
    ?? ADMIN_HOME;
}

/** The link to an address: a place's id, a card's id or a setting's key (adminAddress.ts). */
export function adminAtHref(address: string): string {
  return `/admin?at=${encodeURIComponent(address)}`;
}

// A switch renamed for what On does (keyRowText ON_NAMES) is matched by its new name and its old.
const KEY_LABEL = new Map<string, string>((INSTANCE_KEYS as readonly { key: string; label?: string }[]).map((e) => [e.key, `${ON_NAMES[e.key]?.label ?? ""} ${e.label ?? ""}`.trim()]));
// Each key's hint (its description) is searched too.
const KEY_HINT = new Map<string, string>((INSTANCE_KEYS as readonly { key: string; description?: string }[]).map((e) => [e.key, e.description ?? ""]));

/** Words the search also matches for a place, beside its cards' own, by place id. */
const EXTRA_WORDS: Record<string, string> = {
  overview: "home start summary attention status",
  models: "anthropic openai model provider key", bot: "bot name account trigger speak",
  automod: "moderation classify model",
  helpdesk: "help desk support answers", embeddings: "memory vectors embed",
  timer: "subathon clock countdown", "support-bar": "goal colors shape overlay alerts sounds effects",
  webhooks: "webhook webhooks endpoint home assistant lights signature post http",
  announcements: "announce announcement go live going live alerts discord everyone room ping notifications push phone devices web push vapid ntfy unifiedpush own address quiet hours",
  obs: "obs browser source overlay rig bubble poll sticker", voice: "tts text to speech elevenlabs",
  "payment-history": "refunds failures totals donations", "points-economy": "balances balance wallet wallets currency circulation earned bought purchases purchased sold store items points coins",
  "payments-services": "donations tips",
  "payments-tiers": "perks patreon twitch kick youtube",
  "past-streams": "chapters vods recordings replays timestamps", player: "embed embeds sources watch page", badges: "badge price unlock",
  community: "channels categories roles rooms spaces archive encryption retention runs put back", discord: "discord bridge links link unlink channel server ooye",
  "support-tickets": "help requests bug reports", points: "currency store prices boards ranks home top leaderboard",
  emotes: "7tv bttv ffz emote sets refresh", chat: "gif gifs giphy pin upvotes highlight",
  "sign-in": "login log in google discord twitch openid federated", "legal-pages": "terms privacy about",
  server: "mail backups phone alerts time zone install values",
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
    const groups = KEY_GROUPS.filter((g) => g.place === it.id);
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

/** One card of key rows: the place it sits on (a place id), its title, its keys in order. */
/** `ownerOnly`: shown only on an install with a site plugin (the OBS WebSocket path). */
export type KeyGroup = {
  /** The card's address (`/admin?at=<id>`): a literal, never made from its title or its place, so
   *  a link to it survives the card being renamed or moved (adminAddress.test.ts). */
  id: string;
  place: string; title: string;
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

/** Why the OBS WebSocket's own keys are on no card. */
const OBS_WEBSOCKET = "the OBS WebSocket path, which the product does not use (the rig page replaces it)";

/** Keys no card shows, each with why. Every other key the Credentials page lists is on exactly one
 *  card.
 *  @test-only adminLayout.test.ts holds every other key to exactly one card and each of these to a reason. */
export const UNPLACED: Readonly<Record<string, string>> = {
  "billing.tiers": "set in the Tiers list",
  "patreon.tierMap": "set in Counts as",
  "bugReports.enabled": "nothing sends bug reports yet; shown once a sender exists",
  "youtube.oauthClientId": "for posting into YouTube chat, which ships in a later release",
  "youtube.oauthClientSecret": "for posting into YouTube chat, which ships in a later release",
  // The OBS WebSocket path is the owner plugin's, set on the server.
  "obs.url": OBS_WEBSOCKET,
  "obs.password": OBS_WEBSOCKET,
  "obs.audioScene": OBS_WEBSOCKET,
  "obs.soundSource": OBS_WEBSOCKET,
  "obs.botScene": OBS_WEBSOCKET,
  "obs.botSource": OBS_WEBSOCKET,
  "obs.botShowScene": OBS_WEBSOCKET,
  "announce.roomId": "picked from the community's rooms in the Announcements page's own card, never typed",
  "announce.as": "chosen under Post as in the Announcements page's own card (Me, or A separate account)",
  "home.layout": "arranged on Home itself (Edit layout, then Use for everyone), never typed",
  "announce.meSession": "made by Use my account and ended by Stop using my account on the Announcements page; never typed",
  // The everyday controls of the go-live announcement live on the Stream tab, beside the stream.
  "announce.onGoLive": "edited in the Stream tab's Announcement card, beside the stream",
  "announce.ping": "edited in the Stream tab's Announcement card, beside the stream",
  "announce.template": "edited in the Stream tab's Announcement card, with a preview of the post",
  "push.vapidKey": "the site makes its own push key (stream-api push-keys.js); nobody types or sees it",
  // Edited in the Tiers place's Counts as table, one row per outside level, never typed as JSON.
  "money.countsAs": "the Tiers place, Counts as",
};

/** Every card, in order — the move table as code.
 *  @test-only adminLayout.test.ts checks every card against the schema and the sub-tab list; the
 *  panel itself reads cards through keyGroupsFor. */
/** The Sign-in providers card's rows: per slot its switch, then what it needs (ADR 0154). */
const SIGNIN_KEYS = ["google", "discord", "twitch", "oidc"].flatMap((s) => s === "oidc"
  ? [`signin.${s}.enabled`, `signin.${s}.issuer`, `signin.${s}.clientId`, `signin.${s}.clientSecret`, `signin.${s}.humanName`]
  : [`signin.${s}.enabled`, `signin.${s}.clientId`, `signin.${s}.clientSecret`]);

export const KEY_GROUPS: readonly KeyGroup[] = [
  { id: "ai-keys", place: "models", title: "Built-in connection keys", blurb: "The keys for the built-in Anthropic and OpenAI connections above.", keys: ["anthropic.apiKey", "openai.apiKey"] },
  { id: "bot-account", place: "bot", title: "Accounts", keys: ["bot.matrixId"] },
  { id: "bot-usernames", place: "bot", title: "Bot usernames", keys: ["chat.botUsernames"], advanced: true },

  // Each module's switch sits on its own feature's page; there is no Modules tab.
  { id: "obs-switch", place: "obs", title: "OBS", keys: ["modules.obs"] },
  // On the OBS place, not the Timer's: the OBS setup list's pause step fills it, and a guide's
  // fields sit on the guide's own place.
  { id: "timer-scene", place: "obs", title: "Timer", keys: ["timer.pauseScene"] },
  // On the OBS place: its bubble is an overlay, whose address is on that page.
  { id: "support-reminder", place: "obs", title: "Support reminder", keys: ["support.reminderMinutes"] },
  // "ElevenLabs", not "Voice": the card holds a setting named Voice (task 88, rule 7: said once).
  { id: "tts-voice", place: "voice", title: "ElevenLabs", keys: ["tts.enabled", "elevenlabs.apiKey", "tts.voiceCasual", "tts.alertModel", "tts.botModel", "tts.fallbackModel"] },
  { id: "tts-playback", place: "voice", title: "Playback", keys: ["audio.satelliteUrl", "tts.sink", "tts.clipsDir"] },
  // The endpoints themselves are the Webhooks page's own list (WebhooksPanel), not keys.
  { id: "webhooks-switch", place: "webhooks", title: "Webhooks", keys: ["modules.webhooks"] },
  // The room is the Announcements page's own picker (AnnouncePanel): one of the community's rooms, never typed.
  { id: "announce-switch", place: "announcements", title: "Go-live announcements", keys: ["modules.announce"] },
  { id: "announce-account", place: "announcements", title: "The account it posts as", blurb: "An account of its own on the community's server. It gets only the power to post in the room, and to notify everyone while the ping is on: 40 where that asks more than a member has, below a mod's 50, which would also let it moderate. The community's runs set this; by hand, Check says what is missing. A room linked to a read-only Discord channel asks 50 to post: there it can moderate too.", keys: ["announce.accountId", "announce.matrixToken"],
    // Only while Post as is "A separate account" (the default, Me, needs neither).
    onlyWhen: { "announce.accountId": { key: "announce.as", is: ["account"] }, "announce.matrixToken": { key: "announce.as", is: ["account"] } } },
  { id: "push-devices", place: "announcements", title: "Notifications on devices", blurb: "Each signed-in person turns notifications on for their own devices in Settings → Notifications: the stream going live, and an announcement posted from the Announcements page. Nobody gets one without pressing the button. A person on a phone without Google's push can send theirs to their own ntfy topic instead (the last switch here turns that off). The site makes its own push key; the Doctor's row says how the last notification went.", keys: ["modules.push", "push.extraHosts", "push.ownAddress"] },

  { id: "stripe", place: "payments-stripe", title: "Stripe", keys: ["modules.stripe", "stripe.secretKey", "stripe.publishableKey", "stripe.webhookSecret", "stripe.supporterPriceId"] },
  { id: "paypal", place: "payments-paypal", title: "PayPal", keys: ["modules.paypal", "paypal.env", "paypal.clientId", "paypal.clientSecret", "paypal.webhookId", "paypal.plans"] },
  { id: "patreon", place: "payments-services", title: "Patreon", blurb: "The webhook secret counts new pledges on the support bar. The client and the creator token let patrons link their Patreon account here: their payments are then credited to them. The site never shows a patron's real name: it reads only their Patreon account number and membership, and a pledge alert shows their Patreon username if they made one, else “A patron”.", keys: ["patreon.webhookSecret", "patreon.clientId", "patreon.clientSecret", "patreon.creatorRefreshToken"] },
  { id: "donation-services", place: "payments-services", title: "Other", blurb: "Ko-fi and Streamlabs.", keys: ["kofi.verificationToken", "streamlabs.socketToken"] },
  { id: "support-links", place: "payments-services", title: "Links", blurb: "Where support links point outside the site.", keys: ["money.subscribeUrl", "money.supportLine", "site.donateUrl"] },

  { id: "player-sources", place: "player", title: "Player", blurb: "Which live sources the watch page offers. The Stream tab switches the same setting.", keys: ["player.embedsOff", "player.fallbackTitle"] },
  { id: "captions-switch", place: "player", title: "Live subtitles",
    keys: ["modules.captions", "captions.readAloud", "captions.spokenLanguage", "captions.translateLanguages", "captions.translateCapUsd", "captions.translatePriceInPerM", "captions.translatePriceOutPerM", "captions.afterCapUsd", "captions.readingPriceInPerM", "captions.readingPriceOutPerM", "captions.youtubeTrack", "captions.youtubeTrackName"] },
  { id: "youtube-channel", place: "youtube", title: "YouTube", keys: ["modules.youtube", "platform.youtube.channelId", "platform.youtube.vodPlaylist", "youtube.apiKey"] },
  { id: "twitch-channel", place: "twitch", title: "Twitch", keys: ["platform.twitch.channel", "platform.twitch.broadcasterId", "twitch.clientId", "twitch.clientSecret"] },
  { id: "kick-channel", place: "kick", title: "Kick", keys: ["platform.kick.slug", "platform.kick.userId", "kick.clientId", "kick.clientSecret", "kick.chatroomId", "kick.channelId"] },
  { id: "streamplace-channel", place: "streamplace", title: "Streamplace", keys: ["platform.streamplace.did", "platform.streamplace.channel"] },
  { id: "peertube-switch", place: "peertube", title: "PeerTube", keys: ["modules.peertube", "pastStreams.playOrder", "platform.peertube.restrictEmbeds"] },
  { id: "peertube-channel", place: "peertube", title: "Address and channel", keys: ["platform.peertube.url", "platform.peertube.channel"] },
  // Under the Chat page's own GIFs card (GifSettingsCard): the one service the picker's Gif tab
  // searches, and each service's key.
  { id: "giphy", place: "chat", title: "GIF search", keys: ["gifs.provider", "giphy.apiKey", "klipy.apiKey"] },

  // The streamer's name first: the one row here a new install edits from the start.
  { id: "streamer", place: "name-and-look", title: "Streamer", keys: ["streamer.displayName", "streamer.picture", "streamer.matrixId"] },
  { id: "site-name", place: "name-and-look", title: "Site", keys: ["site.name", "site.shortName", "site.description", "site.tagline", "site.homeHeading", "site.homeIntro", "site.iconSet"] },
  { id: "legal", place: "legal-pages", title: "Legal", blurb: "Who runs the site, as the Terms, Privacy and About pages name it, and the liability cap the Terms state.", keys: ["legal.operator", "legal.contactEmail", "legal.governingLaw", "legal.effectiveDate", "legal.liabilityCapUsd"] },
  // Federation and sign-in from other servers are two cards on purpose (on two pages): they read as
  // one switch when they share a heading, and they are not one.
  { id: "federated-signin", place: "sign-in", title: "Sign-in from other servers", blurb: "Who may sign in HERE with an account made on another Matrix server. This is not federation, which is about servers exchanging messages. This site's own server always signs in. Server names are matched exactly; a change applies at once, to people already signed in too.", keys: ["auth.federatedSignin", "auth.federatedAllow", "auth.federatedDeny"] },
  // The install's own account that runs those rooms: set when the site was installed, never here.
  { id: "community-service", place: "community", title: "Community service", readOnly: true,
    blurb: "The account this install uses to run the community. Nothing to change here.",
    keys: ["community.serviceLocalpart", "community.reconciler"] },
  { id: "channel-rules", place: "community", title: "Channels",
    blurb: "How the server looks after the community's channels.",
    keys: ["community.keepElementEdits", "community.retentionCapDays"] },
  { id: "auto-pin", place: "chat", title: "Auto-pin", blurb: "A chat message with enough upvotes pins itself at the top of chat. It never replaces a moderator's pin. A change applies at the next vote.",
    keys: ["chat.autoPin.off", "chat.autoPin.votes", "chat.autoPin.chattersPerVote", "chat.autoPin.maxVotes", "chat.autoPin.minutes"] },
  { id: "own-name-colors", place: "chat", title: "Name colors", blurb: "platform subscriber member username color",
    keys: ["chat.ownNameColor.twitch", "chat.ownNameColor.kick", "chat.ownNameColor.youtube", "chat.ownNameColor.streamplace"] },
  { id: "streamer-highlight", place: "chat", title: "Streamer highlight", blurb: "An admin clicks a chat message to show everyone which one is being answered on stream. A change applies at the next click.",
    keys: ["chat.spotlight.off"] },
  { id: "phone-alerts", place: "server", title: "Alerts to your phone", blurb: "Where alerts for whoever runs the site are pushed: urgent ones and quiet ones, the server's own (a failed backup or update, low disk) included.", keys: ["ops.notifyEnabled", "ntfy.wakeUrl", "ntfy.quietUrl"] },
  { id: "running", place: "server", title: "Running the site", keys: ["site.timeZone", "site.dataSince", "updates.quietHour"] },
  { id: "mail", place: "server", title: "Mail", blurb: "Optional. With a mail server, people can reset a forgotten password by mail, and a new account confirms its address. Without one, neither (as on a new install). A change applies when the server re-renders the sign-in service, which saving asks for; run sudo blackbranch mail test <your address> on the server to try it.",
    keys: ["mail.smtp.host", "mail.smtp.port", "mail.smtp.mode", "mail.smtp.username", "mail.smtp.password", "mail.from"] },
  { id: "signin-providers", place: "sign-in", title: "Sign-in providers", blurb: "Optional. Each one switched on adds a \"Continue with …\" button to the sign-in page, so people can sign in with an account they already have. Make the app at the provider, paste the redirect URL shown under its switch there, then fill in its id and secret here. A change applies when the server re-renders the sign-in service, which saving asks for. Switched off, its button goes; people who signed in with it keep the link and use it again once it is back on (for your own OpenID server: at the same address — another address is another server, and nobody's link carries over to it).",
    keys: SIGNIN_KEYS,
    onlyWhen: Object.fromEntries(SIGNIN_KEYS.filter((k) => !k.endsWith(".enabled")).map((k) => [k, { key: `${k.slice(0, k.lastIndexOf("."))}.enabled`, is: ["true"] }])) },
  { id: "backups", place: "server", title: "Backups", blurb: "Where the nightly backup goes. A change applies at the next backup; run sudo blackbranch backup on the server to try it now.",
    keys: ["backup.target", "backup.repository", "backup.s3.region", "backup.s3.accessKeyId", "backup.s3.secretAccessKey", "backup.keepDaily", "backup.keepWeekly"],
    onlyWhen: Object.fromEntries(["backup.s3.region", "backup.s3.accessKeyId", "backup.s3.secretAccessKey"].map((k) => [k, { key: "backup.target", is: ["s3"] }])) },
  // Every value the install was made with, in one closed card at the bottom: the addresses, the
  // homeserver and its sign-in client, the two rooms the bootstrap made. Changed on the server.
  { id: "install-values", place: "server", title: "Install values", folded: true, readOnly: true,
    blurb: "Set when this site was installed. The addresses, the server name and the sign-in client are the install's identity and never change.",
    keys: ["site.origin", "site.apiOrigin", "site.apiWsOrigin", "matrix.serverName", "matrix.baseUrl", "matrix.federationServer",
      "matrix.oauth.issuer", "matrix.oauth.clientId", "matrix.oauth.clientSecret", "site.legacyId", "matrix.legacyNamespace"],
    hideUnset: ["site.legacyId", "matrix.legacyNamespace"] },

  // Community → Channels and roles: the channels, roles and runs are CommunityPanel's own; these cards sit under them.
  { id: "federation", place: "community", title: "Federation and sign-up", blurb: "Federation lets other Matrix servers exchange messages with this community's rooms. It does not decide who may sign in here: the Sign-in from other servers card on the Sign-in and accounts page does.", keys: ["matrix.federation", "matrix.registration"] },
  // The two rooms the server's community setup made. The installer passes neither id to any
  // service: `blackbranch matrix bootstrap` records them in the database. Facts, not settings.
  { id: "community-rooms", place: "community", title: "Community rooms", readOnly: true,
    blurb: "The community space and #general, as the server made them.",
    keys: ["matrix.rooms.hub", "matrix.rooms.general"] },
  // The accounts the community's server treats as a chat bridge's own: listed here, never taken from a room.
  { id: "bridge-accounts", place: "community", title: "Bridge accounts",
    blurb: "Accounts that belong to a chat bridge; their power is left alone and they are never kicked. A room that looks bridged by an account not listed here is named in the community's runs.",
    keys: ["community.bridgeAccounts"] },

  // Community → Discord: the bridge's own settings, under the links (DiscordLinksPage). Until task 101
  // this card was Platforms › Discord, a second Discord place; its address `discord-bridge` still opens here.
  { id: "discord-bridge-settings", place: "discord", title: "Bridge", blurb: "The Discord bridge on the community server: how it names Discord people, and its address and key when it runs on another machine than this site.", keys: ["discordBridge.usernameTemplate", "discordBridge.displaynameTemplate", "discordBridge.doorUrl", "discordBridge.doorKey"] },

  // Moderation → Moderators: the accounts treated as staff besides the streamer and the bot (staff.ts). Not the
  // Staff role (site.users.is_staff), which is the Staff list above this card.
  { id: "house-accounts", place: "moderators", title: "House accounts", blurb: "Always Supporters, with badges set by hand, and listed with the bots in the community.", keys: ["staff.extraMatrixIds"] },

  // Site → Points and leaderboard. The Store prices card is PointsPanel's own (it is a table, not keys).
  { id: "points-name", place: "points", title: "Name and look", blurb: "What people read wherever points show.", keys: ["currency.name", "currency.namePlural", "currency.symbol", "currency.icon", "community.scoreName"] },
  { id: "points-buying", place: "points", title: "Buying", keys: ["currency.purchasable"] },
  { id: "points-earning", place: "points", title: "Earning", blurb: "What each kind of taking part pays, and the caps on it. Changes apply to the next award.", keys: [
    "currency.earn.firstMessage", "currency.earn.message", "currency.earn.messageCooldownMinutes",
    "currency.earn.voteCast", "currency.earn.votesPerStream",
    "currency.earn.upvoteReceived", "currency.earn.paidUpvotesPerVoter",
    "currency.earn.watchCap", "currency.earn.watchMinutesPerPoint", "currency.earn.clockMultiplier",
  ] },
  // Home's Leaderboard on or off, and which boards it offers: under the points cards.
  { id: "leaderboard-boards", place: "points", title: "Leaderboard", keys: ["leaderboard.off", "leaderboard.hidden"] },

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

/** The setup lists shown as guides on a place. */
export function guidesFor(place: string): string[] {
  // SETUP_GUIDES lives beside the server code that builds the guides (lib/setup/setupGuides.ts).
  return SETUP_GUIDES.filter((g) => g.at === place).map((g) => g.list);
}

/** The cards on a place, in order. */
export function keyGroupsFor(place: string, ownerPlugin = true): KeyGroup[] {
  return KEY_GROUPS.filter((g) => g.place === place && (ownerPlugin || !g.ownerOnly));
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
