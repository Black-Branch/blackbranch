// What the setup pages add to the setup lists (config/modules.mjs `setup`, config/setup-core.mjs)
// before a person reads them. Pure. The lists themselves are generated into every package, so a
// page-only change — a value's format, a step only the setup pages show — lives here, beside the
// pages that draw it. How to do a step is not here: it is the wiki's (PAGE_DOCS).
//
//   STEP_HELP       per step: a one-line warning, paste lines that are shown for reference (nothing
//                   to paste, so no Copy button), and the scopes an app needs.
//   WIZARD_STEPS    steps only the setup pages show, appended to a list (none today).
//   WIZARD_LISTS    the "where you stream, and other services" choices: the product's lists, with
//                   Ko-fi, Patreon and Streamlabs as three separate choices, and the read-aloud voice.
//   FIELD_FORMATS   the shape of every value a page takes, checked before it is saved.
//
// Every key named here is a settings key (setupExtras.test.ts holds each to the schema).
import { DOCTOR } from "../doctor.generated.mjs";
import { MODULES } from "../instanceSchema.generated.mjs";

export type RawStep = {
  id: string; title: string; need: "required" | "optional"; explain: string;
  links: { label: string; url: string }[]; paste: { label: string; value: string }[];
  fields: string[]; test: string | null;
  /** Shown only on an install with a site plugin (config/setup-core.mjs). */
  ownerOnly?: boolean;
};

export type StepHelp = {
  /** One line under the title, only for a warning about something that cannot be taken back or
   *  costs money; how to do a step is the wiki's (the guide's one link). */
  note?: string;
  /** Paste lines that are for reference only — shown without a Copy button, under a new label. */
  info?: Record<string, string>;
  /** Lines shown like paste values (with Copy) after the step's own. */
  extraPaste?: { label: string; value: string }[];
};

/** The scopes the site asks for when someone links an account (web/app/lib/platformOAuth.ts):
 *  everyone, moderators on top, and the streamer's own account on top of that.
 *  @test-only exported so setupPages.test.ts can hold both lists equal to platformOAuth.ts (the pages use them here). */
export const TWITCH_SCOPES = { everyone: ["user:read:email", "chat:read", "user:write:chat", "user:read:emotes"],
  moderators: ["moderator:manage:banned_users", "moderator:manage:chat_messages", "moderator:manage:chat_settings", "moderator:manage:automod"],
  streamer: ["channel:manage:broadcast", "channel:read:subscriptions"] } as const;
/** @test-only exported so setupPages.test.ts can hold it equal to platformOAuth.ts (the pages use it here). */
export const KICK_SCOPES ={ everyone: ["user:read", "chat:write"], moderators: ["moderation:ban", "moderation:chat_message:manage"], streamer: ["channel:write"] } as const;

/** Help per step, by `<list>/<step>` (list = `module:<id>` or `core:<id>`). */
export const STEP_HELP: Record<string, StepHelp> = {
  "core:twitch/app": {
    extraPaste: [
      { label: "Scopes the site asks every viewer for (nothing to tick at Twitch)", value: TWITCH_SCOPES.everyone.join(" ") },
      { label: "…and moderators, on top", value: TWITCH_SCOPES.moderators.join(" ") },
      { label: "…and the streamer's own account", value: TWITCH_SCOPES.streamer.join(" ") },
    ],
  },
  "core:kick/app": {
    extraPaste: [
      { label: "Scopes to tick on the Kick app — for everyone", value: KICK_SCOPES.everyone.join(" ") },
      { label: "…and for moderation from the site", value: KICK_SCOPES.moderators.join(" ") },
      { label: "…and for the Stream tab's Stream info card (the streamer's own account)", value: KICK_SCOPES.streamer.join(" ") },
    ],
  },
  "core:streamplace/account": {
    info: {
      "Client id (nothing to paste anywhere)": "This site's app description. Streamplace reads it itself when a viewer links an account",
      "Redirect URL": "Where Streamplace sends people back after they link. Nothing to paste",
    },
  },
  "module:stripe/keys": {
    note: "Never paste the full secret key (sk_…) unless a restricted key cannot work for you: it can do anything on your account.",
  },
};

/** Modules the setup pages leave out altogether, with the sentence they say instead: each manifest's
 *  `adminOnly` (config/modules.mjs), the one place the public docs' generator reads it too. */
export const ADMIN_ONLY_SETUP: Record<string, string> = Object.fromEntries(
  (MODULES as unknown as { id: string; adminOnly?: unknown }[])
    .filter((m) => typeof m.adminOnly === "string").map((m) => [m.id, m.adminOnly as string]));

/** The guide on blackbranch.app for each setup page, by page id: links go to its slug (the docs
 *  site's slug rule: /docs/<section>/<page>/, fixed once published). */
export const PAGE_DOCS: Record<string, string> = {
  youtube: "platforms/youtube", peertube: "platforms/peertube", stripe: "platforms/stripe", paypal: "platforms/paypal",
  twitch: "platforms/twitch", kick: "platforms/kick", streamplace: "platforms/streamplace",
  kofi: "platforms/donations", patreon: "platforms/donations", streamlabs: "platforms/donations",
  donations: "platforms/donations", voice: "features/alerts-and-tts#switching-tts-on", discord: "platforms/discord",
  obs: "platforms/obs", announce: "features/announcements", gifs: "features/gifs",
  captions: "features/live-subtitles",
};
/** The setup pages' own guide, for every page without one of its own. */
export const SETUP_DOCS = "install/the-setup-wizard";
/** A guide's address (the docs' base is the project's one copy, the doctor list's HELP); a slug
 *  may end in `#heading`, which goes after the page's closing slash. */
export function docsUrl(slug: string): string {
  const [page, heading] = slug.split("#");
  return `${DOCTOR.HELP.docs}${page}/${heading ? `#${heading}` : ""}`;
}

/** Steps only the setup pages show, appended to a list (after `after`, else at the end). None
 *  today: the Stripe price, Kick's ids and the voice are in the lists themselves, so the Admin
 *  Panel's guides and the public platform pages carry them too. */
export const WIZARD_STEPS: Record<string, { after?: string; step: RawStep }[]> = {};

/** Fields with a live check of the setup pages' own, not the schema's (the Stripe price: setupTest
 *  in setupServer.ts asks Stripe for it). A step that fills one gets that field as its test. */
export const OWN_CHECKS: readonly string[] = ["stripe.supporterPriceId"];

/** A field whose Check is another key's: the value the site finds from it on save (derivedIds.ts).
 *  The Streamplace handle is checked through the account found from it. */
export const CHECK_VIA: Readonly<Record<string, string>> = { "platform.streamplace.channel": "platform.streamplace.did" };

type WizardList = { id: string; label: string; description: string; source: string | null; steps?: string[]; own?: RawStep[] };

/** The setup pages' choices of what else to set up, in order. `source` is the config list a page is
 *  drawn from (`steps`: only those of its steps); `own` is a list only the setup pages have. */
export const WIZARD_LISTS: WizardList[] = [
  { id: "twitch", label: "", description: "", source: "twitch" },
  { id: "kick", label: "", description: "", source: "kick" },
  { id: "streamplace", label: "", description: "", source: "streamplace" },
  { id: "kofi", label: "Ko-fi", description: "Ko-fi tips and memberships shown as alerts and counted on the support bar.", source: "donations", steps: ["kofi"] },
  { id: "patreon", label: "Patreon", description: "New Patreon members shown as alerts and counted on the support bar; patrons can link their Patreon account to be credited, and get perks for the tiers you pick.", source: "donations", steps: ["patreon", "patreon-link"] },
  { id: "streamlabs", label: "Streamlabs", description: "Streamlabs tips shown as alerts and counted on the support bar.", source: "donations", steps: ["streamlabs"] },
  { id: "voice", label: "", description: "", source: "voice" },
  { id: "gifs", label: "", description: "", source: "gifs" },
];

/** An older setup's choice of the one combined donations page → the three it became. */
export function expandChosen(chosen: readonly string[]): string[] {
  return [...new Set(chosen.flatMap((c) => (c === "donations" ? ["kofi", "patreon", "streamlabs"] : [c])))];
}

// ── the shape of a value ────────────────────────────────────────────────────────────────────

const https = (v: string) => { try { const u = new URL(v); return u.protocol === "https:" && !!u.hostname && !u.username && !u.password; } catch { return false; } };

/** Per key: what a value must look like, and how to say what is wrong. Lenient where a provider
 *  does not document its format: a shape that refuses a real value is worse than none.
 *  @test-only exported so setupExtras.test.ts can hold every key to the schema and every page field to a check (the pages read it through formatProblem). */
export const FIELD_FORMATS: Record<string, { ok: (v: string) => boolean; says: string }> = {
  "stripe.secretKey": { ok: (v) => /^(rk|sk)_(live|test)_[A-Za-z0-9]{8,}$/.test(v), says: "a Stripe key starts rk_live_ or rk_test_ (restricted) — sk_ also works" },
  "stripe.publishableKey": { ok: (v) => /^pk_(live|test)_[A-Za-z0-9]{8,}$/.test(v), says: "the publishable key starts pk_live_ or pk_test_" },
  "giphy.apiKey": { ok: (v) => /^[A-Za-z0-9]{16,64}$/.test(v), says: "letters and digits only" },
  "gifs.provider": { ok: (v) => v === "giphy" || v === "klipy", says: "giphy or klipy" },
  // KLIPY does not document its key's shape; it rides in the address's path, so one word of the
  // characters a path keeps as they are.
  "klipy.apiKey": { ok: (v) => /^[A-Za-z0-9_-]{8,128}$/.test(v), says: "letters, digits, - and _" },
  "stripe.webhookSecret": { ok: (v) => /^whsec_[A-Za-z0-9]+$/.test(v), says: "the signing secret starts whsec_ (Webhooks → your destination → Reveal)" },
  "stripe.supporterPriceId": { ok: (v) => /^price_[A-Za-z0-9]{4,}$/.test(v), says: "a price id starts price_ (not the product id, prod_)" },
  "paypal.clientId": { ok: (v) => /^[A-Za-z0-9_-]{20,128}$/.test(v), says: "PayPal's client id: one long word of letters, digits, - and _" },
  "paypal.clientSecret": { ok: (v) => /^[A-Za-z0-9_-]{20,128}$/.test(v), says: "PayPal's secret: one long word of letters, digits, - and _" },
  "paypal.webhookId": { ok: (v) => /^[A-Z0-9]{8,40}$/.test(v), says: "the webhook id PayPal shows: capital letters and digits" },
  "twitch.clientId": { ok: (v) => /^[a-z0-9]{20,40}$/.test(v), says: "Twitch's client id: about 30 lower-case letters and digits" },
  "twitch.clientSecret": { ok: (v) => /^[a-z0-9]{20,40}$/.test(v), says: "Twitch's client secret: about 30 lower-case letters and digits" },
  "platform.twitch.channel": { ok: (v) => /^[A-Za-z0-9_]{3,25}$/.test(v), says: "the channel name only, as in twitch.tv/<name>" },
  "platform.twitch.broadcasterId": { ok: (v) => /^\d{1,20}$/.test(v), says: "digits only — the id Check shows" },
  "platform.kick.slug": { ok: (v) => /^[A-Za-z0-9_-]{2,40}$/.test(v), says: "the channel name only, as in kick.com/<name>" },
  "kick.clientId": { ok: (v) => /^[A-Za-z0-9]{10,128}$/.test(v), says: "Kick's client id: one word of letters and digits" },
  "kick.clientSecret": { ok: (v) => /^[A-Za-z0-9]{10,128}$/.test(v), says: "Kick's client secret: one word of letters and digits" },
  "platform.kick.userId": { ok: (v) => /^\d{1,20}$/.test(v), says: "digits only — the id Check shows" },
  "kick.chatroomId": { ok: (v) => /^\d{1,20}$/.test(v), says: "digits only" },
  "kick.channelId": { ok: (v) => /^\d{1,20}$/.test(v), says: "digits only" },
  "platform.youtube.channelId": { ok: (v) => /^UC[A-Za-z0-9_-]{22}$/.test(v), says: "a channel id is UC followed by 22 letters, digits, - or _ (not the @handle)" },
  "youtube.apiKey": { ok: (v) => /^AIza[A-Za-z0-9_-]{35}$/.test(v), says: "a Google API key starts AIza and is 39 characters" },
  "platform.streamplace.did": { ok: (v) => /^did:(plc:[a-z2-7]{24}|web:[a-z0-9.-]{1,253})$/.test(v), says: "a DID like did:plc:… (24 letters and digits after it)" },
  "platform.streamplace.channel": { ok: (v) => /^[A-Za-z0-9.-]{3,253}$/.test(v) && v.includes("."), says: "a handle like you.bsky.social, without the @" },
  "platform.peertube.url": { ok: (v) => https(v) && /^https:\/\/[^/]+\/?$/.test(v), says: "https:// and the address only" },
  "platform.peertube.channel": { ok: (v) => /^[A-Za-z0-9_.-]{1,255}$/.test(v), says: "the channel's handle only" },
  "kofi.verificationToken": { ok: (v) => /^[A-Za-z0-9-]{16,64}$/.test(v), says: "the verification token Ko-fi shows under the webhook address" },
  "patreon.webhookSecret": { ok: (v) => /^[A-Za-z0-9_-]{16,128}$/.test(v), says: "the secret Patreon shows for the webhook" },
  "patreon.clientId": { ok: (v) => /^[A-Za-z0-9_-]{16,128}$/.test(v), says: "the Client ID Patreon shows for your client: one long word" },
  "patreon.clientSecret": { ok: (v) => /^[A-Za-z0-9_-]{16,256}$/.test(v), says: "the Client Secret Patreon shows for your client: one long word" },
  "patreon.creatorRefreshToken": { ok: (v) => /^[A-Za-z0-9_-]{16,256}$/.test(v), says: "the Creator's Refresh Token (not the Access Token) from your client's page" },
  "streamlabs.socketToken": { ok: (v) => /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(v), says: "the Socket API token: three parts joined by dots (it starts eyJ)" },
  "elevenlabs.apiKey": { ok: (v) => /^[A-Za-z0-9_]{24,80}$/.test(v), says: "the ElevenLabs key: one long word (it often starts sk_)" },
  "tts.voiceCasual": { ok: (v) => /^[A-Za-z0-9]{10,40}$/.test(v), says: "a voice id: letters and digits, from the voice's ID button" },
  "site.donateUrl": { ok: (v) => https(v) && v.length <= 512, says: "a full https:// address" },
  "paypal.plans": { ok: (v) => /^\{\s*"supporter"\s*:\s*"P-[A-Z0-9]{6,40}"\s*\}$/.test(v), says: 'paste {"supporter":"P-…"} with your plan id (it starts P-)' },
  "announce.accountId": { ok: (v) => /^@[a-z0-9._=/+-]{1,255}:[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(v), says: "a Matrix id like @announcements:your.server" },
  "announce.matrixToken": { ok: (v) => /^[A-Za-z0-9_.=-]{20,512}$/.test(v), says: "the access token: one long word (it often starts mct_ or syt_)" },
};

/** What is wrong with a value's shape, in words — null when it is fine or blank (blank = unset). */
export function formatProblem(key: string, value: string): string | null {
  const v = value.trim();
  const f = FIELD_FORMATS[key];
  if (!v || !f) return null;
  return f.ok(v) ? null : f.says;
}
