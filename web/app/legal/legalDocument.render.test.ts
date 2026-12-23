// The legal page states what THIS install runs.
// Two configurations are built from switch VALUES only — a fresh install's schema defaults, and an
// install with every optional part on (AI features with a plugin bot, YouTube linking, card and
// PayPal payments, Ko-fi and Patreon, Cloudflare in front, a homeserver run elsewhere) — and each
// render is checked for what it must and must not say.
// Run: node --test app/legal/legalDocument.render.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import "../lib/testTsx.ts";
process.env.INSTALL_VALUES = JSON.stringify({ "site.name": "Example Stream", "site.origin": "https://example.tv" });
import { INSTANCE_KEYS } from "../lib/instanceSchema.generated.mjs";
import { legalFactsFrom, type LegalInputs } from "./legalFacts.ts";
import type { StreamApiSnapshot } from "../lib/instanceAdminView.ts";
import type { AiRoutesSnapshot } from "../lib/aiAdminView.ts";
import { HOMESERVER_GENERAL_RETENTION_DAYS, homeserverRetentionFor, homeserverRetentionFrom } from "./homeserverRetention.ts";
const CAP_DEFAULT = INSTANCE_KEYS.find((k) => k.key === "community.retentionCapDays")?.default as number;
import { AUTOMOD_HELD_RETENTION_DAYS } from "./automodRetention.ts";
const { LegalDocument } = await import("./LegalDocument.tsx");

const REPO = join(import.meta.dirname, "..", "..", "..");
const defaultOf = (key: string) => INSTANCE_KEYS.find((e) => e.key === key)?.default ?? null;

/** stream-api's /config with each process reporting `values` (stream-api's own keys under self). */
function snapshot(values: Record<string, unknown>, extra: Partial<StreamApiSnapshot> = {}): StreamApiSnapshot {
  const self: NonNullable<StreamApiSnapshot["self"]> = {};
  const ingest: Record<string, { source: string; envName: null; display: unknown; error: null }> = {};
  for (const [key, display] of Object.entries(values)) {
    const e = INSTANCE_KEYS.find((x) => x.key === key);
    assert.ok(e, `unknown key ${key}`);
    const row = { source: "database", envName: null, display, error: null };
    if (e.packages.includes("stream-api")) self[key] = row;
    if (e.packages.includes("stream-ingest")) ingest[key] = row;
  }
  return { self, reports: { "stream-ingest": { at: "2026-01-01T00:00:00Z", state: null, keys: ingest } }, ...extra };
}

const off = { enabled: false as const, reason: "not_configured" };
const via = (connection: string) => ({ enabled: true as const, connection, model: "some-model", source: "db" as const, envName: null });
function slot(id: string, owner: string, route: ReturnType<typeof via> | typeof off, running = true): AiRoutesSnapshot["slots"][number] {
  return { id, kind: id === "embeddings" ? "embed" : "chat", owner, label: id, description: "", needs: [], routes: { "stream-ingest": route }, running };
}

const SWITCHES = ["bot.enabled", "helpdesk.enabled", "automod.enabled", "memory.enabled", "memory.retentionDays",
  "kofi.verificationToken", "patreon.webhookSecret", "streamlabs.socketToken"];

// A fresh install: every switch at the schema's default, no AI routes, nothing configured.
const DEFAULT: LegalInputs = {
  cfg: snapshot(Object.fromEntries(SWITCHES.map((k) => [k, defaultOf(k)]))),
  routes: { slots: ["bot.reply", "automod.classify", "helpdesk.answer", "embeddings"].map((id) => slot(id, "product", off)), providesBot: null, reportedAt: null },
  saved: defaultOf,
  botName: null,
  youtube: { publicData: false, linking: false },
  stripe: false, subscriptions: false, paypal: false, pointsPurchase: false, currencyName: "points", cloudflare: false,
  twitch: false, liabilityCapUsd: defaultOf("legal.liabilityCapUsd") as number, thirdPartyImages: { vods: false, news: false }, giphy: { shown: false, search: false }, klipy: { shown: false, search: false },
  homeserverRetention: homeserverRetentionFor(CAP_DEFAULT, CAP_DEFAULT),
  errorLogDays: 30,
  plugin: null,
};

// Every optional part on. Made-up names only: a plugin bot, a plugin task, a custom connection.
const EVERYTHING: LegalInputs = {
  cfg: snapshot({
    "bot.enabled": false, "helpdesk.enabled": true, "automod.enabled": true, "memory.enabled": true, "memory.retentionDays": 45,
    "kofi.verificationToken": "(set)", "patreon.webhookSecret": "…abcd", "streamlabs.socketToken": null,
  }, { values: { "ai.connections": [{ id: "localbox", label: "Localbox AI" }] } }),
  routes: {
    slots: [
      slot("bot.reply", "product", off), slot("automod.classify", "product", via("anthropic")),
      slot("helpdesk.answer", "product", via("localbox")), slot("embeddings", "product", via("openai")),
      slot("plugin.reply", "gadget", via("anthropic")),
    ],
    providesBot: "Gadget", reportedAt: null,
  },
  saved: defaultOf,
  botName: "Gadget",
  youtube: { publicData: true, linking: true },
  stripe: true, subscriptions: true, paypal: true, pointsPurchase: true, currencyName: "gems", cloudflare: true,
  twitch: true, liabilityCapUsd: 120, thirdPartyImages: { vods: true, news: true }, giphy: { shown: true, search: true }, klipy: { shown: false, search: false },
  homeserverRetention: null,
  errorLogDays: 30,
  plugin: {
    derived: "The plugin also keeps PLUGIN-DERIVED notes.",
    memoryOff: ["PLUGIN-OPTOUT notes about you are deleted too;"],
    more: ["PLUGIN-MORE: its log is deleted after 3 days."],
  },
};

const render = (i: LegalInputs) =>
  renderToStaticMarkup(createElement(LegalDocument, { facts: legalFactsFrom(i) })).replace(/<!-- -->/g, "");

const CROSS_POSTING = "Linking an account is private: the link itself is shown only where you choose to show it. Posting is separate: while an account is linked, your messages here are also posted to that platform unless you pick a different destination in the chat box, and a message posted there carries your name there.";

function common(html: string) {
  assert.ok(html.length > 8000 && /\[contact e-mail not set\]<\/div><\/div><\/div>$/.test(html), "vacuity: the whole page rendered, to its footer");
  assert.ok(html.includes(CROSS_POSTING), "the cross-posting sentences, verbatim");
  // The pair comes from crossPostCopy.ts as two expressions; the sentence after it starts on a new source
  // line, where JSX drops the space unless it is written.
  assert.ok(html.replace(/<!-- -->/g, "").includes(`${CROSS_POSTING} The link is private by default`), "a space between the pair and the sentence after it");
  assert.match(html, /Direct messages started on Example Stream are end-to-end encrypted/);
  assert.match(html, /Other rooms are encrypted\s+only if encryption was switched on for them/);
  assert.doesNotMatch(html, /Private and direct Matrix rooms are end-to-end encrypted/, "the old, wrong encryption claim");
  // Deletion does not wait for new reports: a daily prune runs
  // (clientErrorPrune.ts, started by instrumentation.ts — held by the source test below).
  assert.match(html, /Error reports are\s+deleted once they are 30 days old\.\s*<\/li>/);
  assert.doesNotMatch(html, /as new error\s+reports arrive|until the next ones come in/, "the round-5 sentence: deletion no longer waits for new reports");
  assert.match(html, /the sign-in tokens that platform gives us, stored encrypted/, "linked-account tokens (site.accounts) are named");
}

test("a platform subscription that counts here is named with what is kept and until when", () => {
  assert.match(render(DEFAULT).replace(/\s+/g, " "), /If a subscription to our channel on a linked platform counts here, we also keep its level and when it ends, until you unlink the account or delete yours\./);
});

test("alejo.io is named only on an install with a Twitch channel", () => {
  assert.doesNotMatch(render(DEFAULT), /alejo/, "no Twitch: nobody's pronouns are looked up there");
  assert.match(render(EVERYTHING), /<strong class="text-body-dim">alejo\.io<\/strong> — when you chat on Twitch/);
});

test("a Twitch copy sent from the person's own browser is named, only on an install with a Twitch channel", () => {
  // twitchSend.ts: a viewer's Twitch copy is posted by their browser with the link's own access token
  // (getAccessToken: the ordinary token, good for hours and for more than one message).
  assert.doesNotMatch(render(DEFAULT), /your browser usually posts it to Twitch/);
  assert.match(render(EVERYTHING), /hides it again\. When you send a message to Twitch, your browser usually posts it to Twitch itself, using your Twitch link&#x27;s access token, which the site hands to it and which expires within hours, so Twitch sees your IP address\./);
  assert.doesNotMatch(render(EVERYTHING), /short-lived|for that one message/, "the token is not short-lived and not for one message");
});

// GIFs shown in chat (Twitch's too) load from GIPHY whenever the room's GIF mode is not off, key or no
// key; a key adds the picker's search. The facts as legalFactsServer builds them: shown = mode not off,
// search = a GIPHY key is set.
const GIPHY_LINE = /<strong class="text-body-dim">GIPHY<\/strong> — GIFs shown in chat load from GIPHY’s servers, so GIPHY sees your IP\s+address when your browser fetches one \(turn Show GIFs off in your settings to stop\s+that\)/;
const SEARCH = "; what you type in the GIF picker’s search is sent to GIPHY too;";

test("GIFs on with no GIPHY key: GIPHY is named for the GIFs drawn in chat, with no search sentence", () => {
  const html = render({ ...DEFAULT, giphy: { shown: true, search: false } });
  assert.match(html, GIPHY_LINE);
  assert.ok(!html.includes(SEARCH), "a search is claimed with no key set");
});

test("the room's GIFs off: GIPHY is not named, key or no key", () => {
  assert.doesNotMatch(render(DEFAULT), /GIPHY/);
  assert.doesNotMatch(render({ ...EVERYTHING, giphy: { shown: false, search: true } }), /GIPHY/);
});

test("a GIPHY key set: the picker's search is named too", () => {
  const html = render(EVERYTHING);
  assert.match(html, GIPHY_LINE);
  assert.ok(html.includes(SEARCH), "the search sentence is missing");
  assert.doesNotMatch(html, /KLIPY/, "KLIPY is named while GIPHY is the search service");
});

// KLIPY as the search service: the picker's GIFs and its search words go to KLIPY; GIPHY stays named
// for the GIFs drawn in chat (Twitch's), without the search sentence.
test("KLIPY chosen with its key: KLIPY is named for the picked GIFs and the search, GIPHY for chat's GIFs only", () => {
  const html = render({ ...EVERYTHING, giphy: { shown: true, search: false }, klipy: { shown: true, search: true } });
  assert.match(html, /<strong class="text-body-dim">KLIPY<\/strong> — GIFs picked in the GIF picker load from KLIPY’s servers, so KLIPY sees your\s+IP address when your browser fetches one/);
  assert.ok(html.includes("; what you type in the GIF picker’s search is sent to KLIPY too;"), "the KLIPY search sentence is missing");
  assert.match(html, GIPHY_LINE);
  assert.ok(!html.includes(SEARCH), "the search is said to go to GIPHY");
});

test("the liability cap is the install's legal.liabilityCapUsd, not a literal", () => {
  assert.equal(defaultOf("legal.liabilityCapUsd"), 50, "precondition: the schema's default");
  assert.match(render(DEFAULT), /the twelve months before the claim or\s+USD \$50\./);
  const html = render(EVERYTHING);
  assert.match(html, /the twelve months before the claim or\s+USD \$120\./);
  assert.doesNotMatch(html, /USD \$50/);
});

test("pictures the browser fetches from another service are named, each only when that part is on", () => {
  const none = render(DEFAULT);
  assert.ok(none.length > 8000, "vacuity: the page rendered");
  assert.doesNotMatch(none, /straight from the service|i\.ytimg|news-feed pictures/);
  const html = render(EVERYTHING);
  assert.match(html, /Some pictures load straight from the service that hosts them: thumbnails of past broadcasts\s+from YouTube and news-feed pictures from the site that published the item\. That service sees\s+your IP address when your browser fetches the picture\./);
  assert.match(render({ ...EVERYTHING, thirdPartyImages: { vods: true, news: false } }), /hosts them: thumbnails of past broadcasts\s+from YouTube\. That service/);
  assert.match(render({ ...EVERYTHING, thirdPartyImages: { vods: false, news: true } }), /hosts them: news-feed pictures from the site that published the item\. That service/);
});

test("a fresh install's page claims no AI, no payments, no YouTube, no Cloudflare", () => {
  const html = render(DEFAULT);
  common(html);
  assert.match(html, /Example Stream does not use AI features\./);
  assert.doesNotMatch(html, /AI data collection|AI-derived data|Let the bot remember my messages|keeps no log/);
  assert.doesNotMatch(html, /Anthropic|OpenAI/);
  assert.match(html, /Example Stream does not take payments\./);
  assert.match(html, /does not take payments, so there is nothing to refund/);
  assert.doesNotMatch(html, /Stripe|PayPal|Ko-fi|Patreon|Streamlabs|Subscriptions|Gift subscriptions/);
  assert.doesNotMatch(html, /YouTube API Services|YouTube Data API|Manage your YouTube account/);
  assert.match(html, /connect\s+a Twitch, Kick, or other account/, "YouTube is not offered for linking");
  assert.doesNotMatch(html, /Cloudflare/);
  assert.match(html, new RegExp(`after ${CAP_DEFAULT} days, and messages in #general after ${HOMESERVER_GENERAL_RETENTION_DAYS} days`));
  assert.doesNotMatch(html, /PLUGIN-/);
});

test("no retention cap: the page says DMs are kept until deleted, never a number of days the server does not keep", () => {
  const html = render({ ...DEFAULT, homeserverRetention: homeserverRetentionFor(0, 0) });
  assert.match(html, /every direct message among them — are kept until they are deleted; messages in #general are deleted after 30 days\./);
  assert.doesNotMatch(html, /direct message among them — are deleted after/);
});

test("the page states the cap the server was last rendered with; a saved change not applied yet is said beside it", () => {
  const facts = (capDays: unknown, saved: number) => homeserverRetentionFrom({ v: 1, capDays, at: "2026-10-23T00:00:00Z" }, saved);
  // Equal: one statement.
  const same = render({ ...DEFAULT, homeserverRetention: facts(365, 365) });
  assert.match(same, /are deleted after 365 days, and messages in #general after 30 days\./);
  assert.doesNotMatch(same, /next start/);
  // 365 rendered, 30 saved: the server still deletes at 365 — the page never promises 30 alone.
  const shorter = render({ ...DEFAULT, homeserverRetention: facts(365, 30) });
  assert.match(shorter, /are deleted after 365 days, and messages in #general after 30 days\. This setting was changed to 30 days; the server still applies the period above until its next start\./);
  // 365 rendered, 0 saved: still deleted at 365; the change to no limit is said, not promised.
  const off = render({ ...DEFAULT, homeserverRetention: facts(365, 0) });
  assert.match(off, /are deleted after 365 days/);
  assert.match(off, /This setting was changed to no limit; the server still applies the period above until its next start\./);
  assert.doesNotMatch(off, /kept until they are deleted/);
  // 0 rendered, 90 saved.
  assert.match(render({ ...DEFAULT, homeserverRetention: facts(0, 90) }), /kept until they are deleted; messages in #general are deleted after 30 days\. This setting was changed to 90 days;/);
  // No host fact (an install whose homeserver runs elsewhere, or a box that has not rendered since): no sentence.
  for (const f of [null, undefined, {}, { v: 2, capDays: 30 }, { v: 1, capDays: -1 }, { v: 1, capDays: 3651 }, { v: 1, capDays: "30" }]) {
    assert.equal(homeserverRetentionFrom(f, 365), null, JSON.stringify(f));
  }
  const none = render({ ...DEFAULT, homeserverRetention: homeserverRetentionFrom(null, 365) });
  assert.doesNotMatch(none, /On our Matrix server/);
});

test("#general's row decides its days once it has one; the bootstrap's 30 only before", () => {
  // A row with its own days: those, cut to the saved cap (what the reconciler writes).
  assert.equal(homeserverRetentionFor(365, 365, { retentionDays: 90 }).general, 90);
  assert.equal(homeserverRetentionFor(365, 60, { retentionDays: 90 }).general, 60);
  // A row with no days: as long as the server allows (the cap), or no limit when there is none.
  assert.equal(homeserverRetentionFor(365, 365, { retentionDays: null }).general, 365);
  assert.equal(homeserverRetentionFor(0, 0, { retentionDays: null }).general, null);
  assert.equal(homeserverRetentionFor(0, 0, { retentionDays: 14 }).general, 14);
  // No row: the bootstrap's days.
  assert.equal(homeserverRetentionFor(365, 365, null).general, HOMESERVER_GENERAL_RETENTION_DAYS);
  // The page says what the numbers mean, never "after null days".
  const kept = render({ ...DEFAULT, homeserverRetention: homeserverRetentionFor(365, 365, { retentionDays: 90 }) });
  assert.match(kept, /are deleted after 365 days, and messages in #general after 90 days\./);
  const both = render({ ...DEFAULT, homeserverRetention: homeserverRetentionFor(0, 0, { retentionDays: null }) });
  assert.match(both, /are kept until they are deleted; messages in #general too\./);
  const capOnForever = render({ ...DEFAULT, homeserverRetention: { dms: 365, general: null, pending: null } });
  assert.match(capOnForever, /and messages in #general are kept until they are deleted\./);
  for (const html of [kept, both, capOnForever]) assert.doesNotMatch(html, /null days|after null/);
});

test("an install with every part on names each part, its providers and its numbers", () => {
  const html = render(EVERYTHING);
  common(html);
  assert.match(html, /5\. AI features \(Gadget\)/);
  assert.match(html, /a chat participant \(“Gadget”\) that answers in chat/);
  assert.match(html, /automod, which checks chat messages/);
  assert.match(html, /answers to questions asked in the help pop-up/);
  assert.match(html, /The AI features run on Anthropic, Localbox AI, and OpenAI/);
  assert.match(html, /<strong class="text-body-dim">Anthropic, Localbox AI, and OpenAI<\/strong> — the chat messages/);
  assert.match(html, /Each one is deleted automatically after 45 days\./);
  assert.match(html, /Let the bot remember my messages/);
  for (const t of ["PLUGIN-DERIVED", "PLUGIN-OPTOUT", "PLUGIN-MORE"]) assert.ok(html.includes(t), `the plugin's ${t} text`);
  assert.doesNotMatch(html, /keeps no log of its replies/, "the plugin says what it logs; the product line would contradict it");
  assert.match(html, /processed by Stripe and PayPal/);
  assert.match(html, /<strong class="text-body-dim">Stripe<\/strong> — payment processing/);
  assert.match(html, /<strong class="text-body-dim">PayPal<\/strong> — payment processing/);
  assert.match(html, /Ko-fi and Patreon/);
  assert.doesNotMatch(html, /Streamlabs/, "a service with no token is not named");
  assert.match(html, /Subscriptions/);
  assert.match(html, /Gift subscriptions/);
  assert.match(html, /We use the YouTube Data API to read public information/);
  assert.match(html, /If you choose to link your YouTube account/);
  assert.match(html, /connect\s+a Twitch, YouTube, Kick, or other account/);
  assert.match(html, /<strong class="text-body-dim">Cloudflare<\/strong>/);
  assert.doesNotMatch(html, /On our Matrix server/, "a homeserver run elsewhere: its retention is not this page's to state");
});

// AI without a plugin, as the product runs it: helpdesk, automod and memory on, the bot as given.
const PRODUCT_AI = (bot: boolean): LegalInputs => ({
  ...EVERYTHING, plugin: null, botName: null,
  cfg: snapshot({ "bot.enabled": bot, "helpdesk.enabled": true, "automod.enabled": true, "memory.enabled": true, "memory.retentionDays": 45 }),
  routes: {
    ...EVERYTHING.routes!, providesBot: null,
    slots: EVERYTHING.routes!.slots.filter((s) => s.owner === "product").map((s) => (s.id === "bot.reply" ? slot("bot.reply", "product", via("anthropic")) : s)),
  },
});

test("AI with no plugin and no bot: no sentence about a bot's replies (round 5 PB3)", () => {
  const html = render(PRODUCT_AI(false));
  assert.ok(html.length > 8000, "vacuity: the page rendered");
  assert.match(html, /automod, which checks chat messages/, "precondition: AI features are on");
  assert.doesNotMatch(html, /log of its replies|a chat participant/, "an install with no bot says nothing about one");
  assert.doesNotMatch(html, /PLUGIN-|Gadget”\)/);
});

test("the product's own bot: its replies are chat lines, and it keeps no other log", () => {
  const html = render(PRODUCT_AI(true));
  assert.match(html, /a chat participant that answers in chat/, "precondition: the bot is on");
  assert.match(html, /Its replies are chat messages like anyone else’s; it keeps no other log of them\./);
});

// Automod's records, as stream-api/automod.js writes them: site.automod_held (the verdict WITH the
// message text), deleted AUTOMOD_HELD_RETENTION_DAYS after it was held, and site.user_marks (the
// "suspicious" mark, no message text). An open mark automod placed is deleted by the same daily
// job once none of its evidence is left; nothing else deletes a mark (see the
// source test below).
const AUTOMOD_KEPT = /<strong class="text-body-dim">AI-derived data:<\/strong>[^<]*automod keeps a record of each chat message it judges risky: the message’s text, who sent it, the kind of risk it saw, how sure it was and the reason it gave, for moderators to review\. That record, the message’s text with it, is deleted 30 days after the message was held, whatever a moderator decided\. Someone with several such messages in a short time gets a “suspicious” mark that moderators see; the mark holds no message text\. Automatic marks are removed when their last supporting evidence is deleted \(at the next daily run\); a mark a moderator has cleared is kept as a moderation record with no time limit, also after an account is deleted\./;

test("automod on, memory off: the page names what automod keeps and for how long (round 5 PB3)", () => {
  const i = PRODUCT_AI(false);
  const html = render({ ...i, cfg: snapshot({ "helpdesk.enabled": true, "automod.enabled": true, "memory.enabled": false }) });
  assert.ok(html.length > 8000, "vacuity: the page rendered");
  assert.match(html, AUTOMOD_KEPT);
  assert.doesNotMatch(html, /none is kept/, "the false claim, while automod keeps verdicts and text");
  assert.doesNotMatch(html, /nothing it sees is kept/, "the second false claim");
  assert.match(html, /The AI does not turn chat into memory for later recall; what it does keep is listed under AI-derived data above\./);
});

test("automod on, memory on: both are listed, and the memory switch is not said to clear automod's records", () => {
  const html = render(PRODUCT_AI(false));
  assert.match(html, /AI-derived data:<\/strong> embeddings \(numerical representations\) of chat messages, so the AI can recall earlier chat\. Also, automod keeps/);
  assert.match(html, AUTOMOD_KEPT);
  assert.match(html, /<li>automod’s records of your messages it judged risky stay until they are deleted 30 days after the message was held, and an open “suspicious” mark automod placed stays until the last of those records is deleted: they are moderation records;<\/li>/);
  assert.doesNotMatch(html, /mark stays: they are|mark holds no message text and is kept/, "the round-5 claim that every mark stays");
});

test("AI without automod or memory or plugin notes: nothing is kept, and the page says so", () => {
  const html = render({ ...PRODUCT_AI(false), cfg: snapshot({ "helpdesk.enabled": true }) });
  assert.match(html, /answers to questions asked in the help pop-up/, "precondition: an AI feature is on");
  assert.match(html, /AI-derived data:<\/strong> none is kept: the AI works on chat as it happens\./);
  assert.match(html, /The AI does not remember chat: nothing it sees is kept for later recall\./);
  assert.doesNotMatch(html, /automod keeps/);
});

test("a held message keeps its words with the moderation record, open case or not", () => {
  for (const html of [render(DEFAULT), render(EVERYTHING)]) {
    assert.match(html, /A message held for review keeps its words with that moderation record until 30 days after it was\s+held, whether or not the case is still open; then the record is deleted\./);
  }
});

// A3-09: deletion removes the live data, not the copies in the backups — and restoring one of them
// brings the account back. The operator's wiki said so; the page a deleting person reads did not.
test("deleting an account: the page says copies stay in backups and a restore brings the account back", () => {
  for (const html of [render(DEFAULT), render(EVERYTHING)]) {
    assert.match(html, /Copies of a deleted account stay in the site(?:&#x27;|')s backups until those backups are\s+replaced by newer ones; if the site is ever restored from one of them, the account comes back with it until it\s+is deleted again\./);
  }
});

// The Discord sentence is fixed (2026-11-29): the same words whatever the install's Discord copying is doing.
test("deleting an account: the one fixed sentence about copies on Discord, in every install", () => {
  for (const html of [render(DEFAULT), render(EVERYTHING)]) {
    const flat = html.replace(/&#x27;/g, "'").replace(/<!-- -->/g, "").replace(/\s+/g, " ");
    assert.ok(flat.includes("and deactivates your Matrix account. If this site copies forum posts to Discord, deleting your account also deletes the copies of your posts there the next time that copying runs. Some things may remain on Discord, such as the title of a post you started, other people's replies to it, and any copy the site can no longer find or reach. To have those removed, write to "));
    assert.ok(flat.includes(". Posts you wrote on Discord itself stay until you remove them there. We keep payment records"));
  }
});

test("held rows are pruned by automod.js at the page's number; only automod's open marks go, and only with their evidence", () => {
  // The page says a held row goes AUTOMOD_HELD_RETENTION_DAYS after it was held, an automatic mark
  // goes when its last evidence is deleted, and a cleared mark stays. All three are held here: the
  // ONE prune of site.automod_held and the ONE delete of site.user_marks are stream-api/automod.js's,
  // the delete is limited to OPEN marks of source 'automod' with no evidence row left, and the
  // daily run does both. The daily error-report prune is held at the end.
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".next") continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|mjs|ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) && !/testlib/.test(p)) files.push(p);
    }
  };
  for (const d of ["stream-api", "stream-ingest", join("web", "app"), join("web", "lib")]) walk(join(REPO, d));
  assert.ok(files.some((f) => f.endsWith(join("stream-api", "automod.js"))), "vacuity: automod.js was scanned");
  assert.ok(files.length > 300, `vacuity: ${files.length} files scanned`);
  const deleting = (table: string) => files.filter((f) => new RegExp(`DELETE\\s+FROM\\s+site\\.${table}\\b`).test(readFileSync(f, "utf8")));
  assert.deepEqual(deleting("automod_held").map((f) => f.slice(REPO.length + 1)), [join("stream-api", "automod.js")],
    "the held-row prune moved, vanished or gained a second writer — the page's retention sentence must follow");
  assert.deepEqual(deleting("user_marks").map((f) => f.slice(REPO.length + 1)), [join("stream-api", "automod.js")],
    "a second writer deletes marks, or the evidence sweep moved — the page's mark sentences must follow");
  const automod = readFileSync(join(REPO, "stream-api", "automod.js"), "utf8");
  assert.match(automod, /`DELETE FROM site\.automod_held WHERE held_at < now\(\) - make_interval\(days => \$1::int\)`/, "the prune is limited by status or source, or counts from another column");
  const days = /\nconst AUTOMOD_HELD_RETENTION_DAYS = (\d+);\n/.exec(automod);
  assert.ok(days, "automod.js's retention constant moved");
  assert.equal(AUTOMOD_HELD_RETENTION_DAYS, Number(days[1]), "the page's number is not the prune's");
  assert.match(automod, /pool\.query\(PRUNE_SQL, \[AUTOMOD_HELD_RETENTION_DAYS\]\)/, "the prune does not use the constant");
  assert.equal(automod.match(/DELETE FROM site\.user_marks/g)?.length, 1, "automod.js deletes marks in more than one place");
  const sweep = /const MARK_SWEEP_SQL = `([\s\S]*?)`;/.exec(automod)?.[1] ?? "";
  assert.match(sweep, /DELETE FROM site\.user_marks m\s+WHERE m\.source = 'automod' AND m\.cleared_at IS NULL\s+AND NOT EXISTS \(SELECT 1 FROM site\.automod_held h WHERE h\.id = ANY\(m\.evidence\)\)/,
    "the mark sweep reaches a carried, a moderator's or a cleared mark, or one with evidence left");
  assert.match(automod, /const held = await pruneHeld\(\);\s+const marks = await sweepOrphanMarks\(\);/, "the daily run does not sweep marks after the held rows");
  assert.match(automod, /const pruneRun = \(\) => dailyPrune\(\)/, "the timer does not run the daily job");
  // "deleted once they are N days old" holds on a quiet install only because clientErrorPrune.ts runs daily from boot.
  const errPrune = readFileSync(join(REPO, "web", "app", "lib", "clientErrorPrune.ts"), "utf8");
  assert.match(errPrune, /\nconst DAY_MS = 24 \* 60 \* 60_000;\n/, "the error-report prune is no longer daily");
  assert.match(readFileSync(join(REPO, "web", "instrumentation.ts"), "utf8"), /\n\s+startClientErrorPrune\(\);\n/, "the error-report prune is not started at boot");
});

test("points purchases: what is stored, only when points can be bought", () => {
  const html = render(EVERYTHING);
  assert.match(html, /When you buy gems: the amount, the date, the payment processor’s reference and the gems added to\s+your balance\. Your balance and its history \(gems earned, bought and spent\) are kept with your account\./);
  assert.doesNotMatch(render({ ...EVERYTHING, pointsPurchase: false }), /When you buy/);
  assert.doesNotMatch(render(DEFAULT), /When you buy/);
});

test("subscriptions are described only when a subscription price is set", () => {
  const html = render({ ...EVERYTHING, subscriptions: false });
  assert.ok(html.length > 8000, "vacuity: the page rendered");
  assert.doesNotMatch(html, /<B>Subscriptions|>Subscriptions<|Subscriptions:|subscription status/, "no tier price: no subscriptions");
  assert.match(html, /Gift subscriptions/, "gifts are a one-time card payment and stay");
  assert.match(render(EVERYTHING), /a customer or payment identifier and your subscription status/);
});

test("a site that sells subscriptions through PayPal only states the subscription terms (renewal, cancelling, refunds), and no gift subscriptions", () => {
  const html = render({ ...DEFAULT, paypal: true, subscriptions: true });
  assert.ok(html.length > 8000, "vacuity: the page rendered");
  assert.match(html, /Subscriptions<\/strong> renew automatically each billing period until canceled\./);
  assert.match(html, /Subscriptions:<\/strong> you can cancel at any\s+time/);
  assert.match(html, /a customer or payment identifier and your subscription status/);
  assert.doesNotMatch(html, /Gift subscriptions/, "gifts are card checkouts: none without Stripe");
  // Nothing changes without a plan.
  assert.doesNotMatch(render({ ...DEFAULT, paypal: true, subscriptions: false }), /renew automatically|subscription status/);
});

test("wiring: the legal facts read subscriptions from either provider's settings", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./legalFactsServer.ts", import.meta.url), "utf8");
  assert.match(src.trimEnd(), /\}$/, "vacuity anchor: read to the end");
  assert.match(src, /subscriptions: subscriptionsSetUp\(\),/);
  assert.doesNotMatch(src, /subscriptions: !!TIERS\.supporter\.priceId/);
});

test("a switched-on feature whose task has no model is not claimed", () => {
  const facts = legalFactsFrom({ ...DEFAULT, cfg: snapshot({ "automod.enabled": true, "memory.enabled": true }) });
  assert.equal(facts.ai.automod, false);
  assert.equal(facts.ai.memory, false);
});

test("subtitle translation alone is an AI feature: the page names its provider and says what is sent", () => {
  const inputs: LegalInputs = {
    ...DEFAULT,
    cfg: snapshot({ ...Object.fromEntries(SWITCHES.map((k) => [k, defaultOf(k)])), "modules.captions": true }),
    routes: { ...DEFAULT.routes!, slots: [...DEFAULT.routes!.slots, slot("captions.translate", "product", via("openai"))] },
  };
  assert.equal(legalFactsFrom(inputs).ai.captions, true);
  const html = render(inputs);
  assert.ok(html.length > 8000, "vacuity: the page rendered");
  assert.doesNotMatch(html, /does not use AI features/);
  assert.match(html, /translation of the live subtitles/);
  assert.match(html, /The AI features run on OpenAI/);
  assert.match(html, /<strong class="text-body-dim">OpenAI<\/strong> — the chat messages/);
  assert.match(html, /including by guests heard on it, is sent there as subtitle text to be translated, and neither the live subtitles nor their translations are kept/);
  assert.match(html, /after the stream, its kept transcript is sent there to be made easier to read and translated/);
  // The switch on but the task without a model, or the task routed with the module off: not claimed.
  assert.equal(legalFactsFrom({ ...inputs, routes: DEFAULT.routes }).ai.captions, false);
  assert.equal(legalFactsFrom({ ...inputs, cfg: DEFAULT.cfg }).ai.captions, false);
});

test("the subtitles module on: the page says the site keeps what was said on stream; off, it says nothing of it", () => {
  const on: LegalInputs = { ...DEFAULT, cfg: snapshot({ ...Object.fromEntries(SWITCHES.map((k) => [k, defaultOf(k)])), "modules.captions": true }) };
  const kept = /we keep a transcript of what was said on it, including by guests and videos heard on it, with the time each line was said/;
  const html = render(on);
  assert.ok(html.length > 8000, "vacuity: the page rendered");
  assert.match(html, kept);
  assert.match(html, /lets anyone search what was said in a past stream/);
  assert.doesNotMatch(render(DEFAULT), kept);
  // Switched off after streams were transcribed: what was kept is still searchable, so it is still said.
  assert.match(render({ ...DEFAULT, transcriptsKept: true }), kept);
});

test("stream-api unreachable: each switch falls back to web's own reading", () => {
  const facts = legalFactsFrom({ ...DEFAULT, cfg: null, routes: null, saved: (k) => (k === "automod.enabled" ? true : defaultOf(k)) });
  assert.equal(facts.ai.automod, true);
  assert.equal(facts.ai.memory, false);
});

test("the numbers come from where the code keeps them", () => {
  // DMs: the server's default policy is the install's cap (render.sh renders it from
  // MX_RETENTION_CAP_DAYS, which the host reads from community.retentionCapDays), and the page
  // states the same setting (legalFactsServer.ts reads retentionCapDays()).
  const render = readFileSync(join(REPO, "install", "matrix", "render.sh"), "utf8");
  assert.match(render, /default_policy:\s*\n\s*max_lifetime: \$\{cap\}d/, "the homeserver's default retention is the cap");
  assert.match(render, /local cap="\$\{MX_RETENTION_CAP_DAYS-\}"/);
  assert.match(readFileSync(join(REPO, "install", "blackbranch"), "utf8"), /config_get community\.retentionCapDays/);
  assert.deepEqual(homeserverRetentionFor(365, 365), { dms: 365, general: 30, pending: null });
  assert.deepEqual(homeserverRetentionFor(7, 7), { dms: 7, general: 7, pending: null }, "#general is cut to a shorter cap");
  assert.deepEqual(homeserverRetentionFor(0, 0), { dms: null, general: 30, pending: null }, "no cap: DMs are not deleted automatically");
  const facts = readFileSync(join(REPO, "web", "app", "legal", "legalFactsServer.ts"), "utf8");
  assert.match(facts, /homeserverRetentionFrom\(await hostFile\("retention-cap\.json"\)\.catch\(\(\) => null\), retentionCapDays\(\), await generalRow\(\)\)/, "the RENDERED cap, published by the host, and #general's row");
  assert.match(facts, /FROM site\.community_rooms WHERE matrix_room_id = \$1 AND NOT archived/, "#general's row is the room the setup recorded");
  // The bootstrap's room shapes (install/matrix/community-rooms.mjs, imported by bootstrap.mjs).
  const boot = readFileSync(join(REPO, "install", "matrix", "community-rooms.mjs"), "utf8");
  assert.match(readFileSync(join(REPO, "install", "matrix", "bootstrap.mjs"), "utf8"), /body: generalBody\(hub\)/, "the bootstrap makes #general from it");
  const general = /export const GENERAL_RETENTION_MS = (\d+) \* 24 \* 60 \* 60 \* 1000;/.exec(boot);
  assert.ok(general, "#general's retention moved");
  assert.equal(HOMESERVER_GENERAL_RETENTION_DAYS, Number(general[1]));
  const server = readFileSync(join(REPO, "web", "app", "legal", "legalFactsServer.ts"), "utf8");
  assert.match(server, /errorLogDays: PRUNE_AFTER_DAYS,/, "the error-log number is the pruner's own constant");
  assert.match(server, /import \{ PRUNE_AFTER_DAYS \} from "@\/app\/api\/client-error\/route";/);
  assert.match(server, /plugin: pluginPrivacy\(\),\s*\}\);\s*\}\s*$/, "END anchor");
});
