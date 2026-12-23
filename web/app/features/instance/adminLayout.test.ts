// The Admin Panel holds every instance key: every key must land in exactly one card, every card on
// exactly one place, every place in the rail with something on it, every AI task in a place, and the
// two old URLs (the Credentials and AI pages) must answer with a permanent redirect.
// Run: node --test app/features/instance/adminLayout.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { INSTANCE_KEYS } from "../../lib/instanceSchema.generated.mjs";
import { ADMIN_SECTIONS, PLACES, KEY_GROUPS, aiSubOf, keyGroupsFor, isAdminSection, guidesFor, adminRail, adminSearch, legacyAddress, ADMIN_HOME, shownKeys, UNPLACED, OVERVIEW_STATE } from "./adminLayout.ts";
import { SETUP_GUIDES } from "../../lib/setup/setupGuideMap.ts";
import { stripComments } from "../../lib/sourceText.mjs";
import { MODULES, SETUP_CORE } from "../../lib/instanceSchema.generated.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const WEB = join(here, "../../..");

/** Every place id, in rail order. */
const placeIds = () => ADMIN_SECTIONS.flatMap((s) => PLACES[s.key].map((x) => x.id));
/** Every card in the panel, walked the way the panel renders them. */
function allGroups() {
  return placeIds().flatMap((id) => keyGroupsFor(id));
}

test("every key the Credentials page listed sits in exactly one card, and no card names an unknown key", () => {
  // The AI page's keys and the setup pages' own progress are not cards (instanceAdminView.ts).
  // Keys the layout deliberately leaves off every card (UNPLACED says why) are not listed here.
  const listed = INSTANCE_KEYS.filter((e) => !e.surface && !(e.key in UNPLACED)).map((e) => e.key);
  for (const [k, why] of Object.entries(UNPLACED)) {
    assert.ok(INSTANCE_KEYS.some((e) => e.key === k), `UNPLACED names ${k}, which the schema does not have`);
    assert.ok(why.length > 10, `${k}: say why it is on no card`);
  }
  assert.ok(listed.length >= 50, `vacuity: only ${listed.length} keys read from the schema`);
  const placed = allGroups().flatMap((g) => g.keys);
  const seen = new Map<string, number>();
  for (const k of placed) seen.set(k, (seen.get(k) ?? 0) + 1);
  for (const k of listed) assert.equal(seen.get(k), 1, `${k} is placed ${seen.get(k) ?? 0} times`);
  const known = new Set(INSTANCE_KEYS.map((e) => e.key));
  for (const k of placed) assert.ok(known.has(k), `the layout names ${k}, which the schema does not have`);
  assert.equal(placed.length, listed.length, "a card holds a key the Credentials page did not list");
});

// The places whose content is a panel of their own, with no key cards (AdminPanel.tsx AdminPlace).
const PANEL_ONLY = ["overview", "badges", "support-tickets", "automod", "helpdesk", "embeddings", "timer", "support-bar", "emotes", "past-streams", "payment-history", "points-economy", "payments-tiers", "doctor", "updates"];

test("the rail: the approved groups in order, one level deep; every card on exactly one place, and no place empty", () => {
  assert.deepEqual(ADMIN_SECTIONS.map((s) => s.label), ["Overview", "Site", "Community", "Moderation", "Stream", "Platforms", "Payments", "Announcements", "AI", "System"]);
  const rail = adminRail();
  assert.deepEqual(rail.map((x) => `${x.group} · ${x.label}`), [
    "Overview · Overview",
    "Site · Name and look", "Site · Sign-in and accounts", "Site · Chat", "Site · Legal", "Site · Points and leaderboard", "Site · Badges",
    "Community · Channels and roles", "Community · Discord", "Community · Support tickets",
    "Moderation · Moderators", "Moderation · Automod",
    "Stream · Player", "Stream · Past streams", "Stream · Alerts and TTS control", "Stream · Timer", "Stream · Support bar and effects", "Stream · Voice for alerts", "Stream · Webhooks",
    "Platforms · YouTube", "Platforms · Twitch", "Platforms · Kick", "Platforms · Streamplace", "Platforms · PeerTube", "Platforms · Emotes",
    "Payments · Stripe", "Payments · PayPal", "Payments · Tiers", "Payments · Ko-fi, Patreon, Streamlabs", "Payments · Payment history", "Payments · Points and store",
    "Announcements · Going live and devices",
    "AI · Models", "AI · Chat bot", "AI · Help desk", "AI · Memory",
    "System · Doctor", "System · Updates", "System · Server settings",
  ]);
  // Every place is reachable from the rail, and nothing nests: an item has no depth.
  assert.deepEqual(rail.map((x) => x.id), placeIds());
  for (const it of rail) assert.ok(!("depth" in it), `${it.id} is nested`);
  // Every card names a place the rail has, and so sits on exactly one.
  assert.ok(KEY_GROUPS.length >= 30, "vacuity: the layout's cards were not read");
  for (const g of KEY_GROUPS) assert.ok(rail.some((x) => x.id === g.place), `${g.id} is on ${g.place}, which the rail does not have`);
  assert.equal(allGroups().length, KEY_GROUPS.length, "a card the panel never renders");
  // No place without content: cards, or a panel of its own.
  for (const id of placeIds()) {
    const cards = keyGroupsFor(id).length;
    assert.ok(cards > 0 || PANEL_ONLY.includes(id), `${id} shows nothing`);
    if (PANEL_ONLY.includes(id)) assert.equal(cards, 0, `${id} has cards: it is not a panel-only place`);
  }
  assert.equal(isAdminSection("stream"), true);
  assert.equal(isAdminSection("utility"), true, "an old link's section still lands");
  assert.equal(isAdminSection("credentials"), false);
});

test("each group holds the number of keys the move table places in it", () => {
  const per = Object.fromEntries(ADMIN_SECTIONS.map((s) => [s.key, PLACES[s.key].flatMap((p) => keyGroupsFor(p.id)).flatMap((g) => g.keys).length]));
  // The regroup moved cards whole: 157 keys before (AI 4, Utility 16, Payments 21, Platforms 18, Site 98), 157 after.
  assert.deepEqual(per, { overview: 0, site: 63, community: 13, moderation: 1, stream: 27, platforms: 21, payments: 20, announcements: 6, ai: 4, system: 30 });
  // No Modules tab: each product module's switch is on its own feature's page; the owner's never show.
  const switches = INSTANCE_KEYS.filter((e) => e.key.startsWith("modules.")).map((e) => e.key);
  assert.ok(switches.length >= 5, `vacuity: only ${switches.length} module switches in the schema`);
  const home: Record<string, string> = {
    "modules.obs": "obs", "modules.webhooks": "webhooks", "modules.announce": "announcements", "modules.push": "announcements", "modules.youtube": "youtube", "modules.stripe": "payments-stripe", "modules.paypal": "payments-paypal",
    "modules.captions": "player", "modules.peertube": "peertube",
  };
  for (const k of switches) {
    const owner = (MODULES as { id: string; kind: string }[]).find((m) => `modules.${m.id}` === k)?.kind === "owner";
    if (owner) { assert.ok(k in UNPLACED, `${k}: an owner module never appears`); continue; }
    assert.ok(keyGroupsFor(home[k] ?? "?").some((g) => g.keys.includes(k)), `${k} is on ${home[k]}`);
  }
  // Stripe's and PayPal's switches head their own cards, each on its own place.
  assert.deepEqual(keyGroupsFor("payments-stripe").map((g) => g.id), ["stripe"]);
  assert.equal(keyGroupsFor("payments-stripe")[0]?.keys[0], "modules.stripe");
  assert.deepEqual(keyGroupsFor("payments-paypal").map((g) => g.id), ["paypal"]);
  assert.equal(keyGroupsFor("payments-paypal")[0]?.keys[0], "modules.paypal");
  assert.deepEqual(keyGroupsFor("payments-services").map((g) => g.id), ["patreon", "donation-services", "support-links"]);
  // OBS: the switch and the pause scene (the OBS setup list's pause step fills it, so it stays with
  // that guide). The WebSocket and scene-name cards are gone (the lights left with ADR 0147).
  // The support reminder sits here too: its bubble is an overlay whose address is on this page.
  assert.deepEqual(keyGroupsFor("obs").flatMap((g) => g.keys), ["modules.obs", "timer.pauseScene", "support.reminderMinutes"]);
  assert.deepEqual(keyGroupsFor("obs", false).flatMap((g) => g.keys), ["modules.obs", "timer.pauseScene", "support.reminderMinutes"]);
  assert.deepEqual(keyGroupsFor("server").find((g) => g.id === "phone-alerts")?.keys, ["ops.notifyEnabled", "ntfy.wakeUrl", "ntfy.quietUrl"], "the switch heads its card");
  for (const k of ["obs.url", "obs.password", "obs.audioScene", "obs.soundSource", "obs.botScene", "obs.botSource", "obs.botShowScene"]) {
    assert.ok(k in UNPLACED, `${k} is on no card`);
  }
  assert.deepEqual(INSTANCE_KEYS.filter((e) => e.surface === "rig").map((e) => e.key), ["obs.rigKeyVersion"], "the rig key's generation is the rig panel's, never a card");
  // Site › Site split by its cards.
  const ids = (place: string) => keyGroupsFor(place).map((g) => g.id);
  assert.deepEqual(ids("name-and-look"), ["streamer", "site-name"]);
  assert.deepEqual(ids("sign-in"), ["federated-signin", "signin-providers"]);
  assert.deepEqual(ids("chat"), ["giphy", "auto-pin", "own-name-colors", "streamer-highlight"]);
  assert.deepEqual(ids("legal-pages"), ["legal"]);
  assert.deepEqual(ids("server"), ["phone-alerts", "running", "mail", "backups", "install-values"]);
  assert.deepEqual(ids("community"), ["community-service", "channel-rules", "federation", "community-rooms", "bridge-accounts"]);
  assert.deepEqual(ids("announcements"), ["announce-switch", "announce-account", "push-devices"]);
  assert.deepEqual(keyGroupsFor("moderators").map((g) => [g.title, g.keys]), [["House accounts", ["staff.extraMatrixIds"]]]);
  assert.deepEqual(keyGroupsFor("sign-in").find((g) => g.title === "Sign-in from other servers")?.keys, ["auth.federatedSignin", "auth.federatedAllow", "auth.federatedDeny"]);
  // Sign-up sits beside federation, and its description says it governs the BUNDLED homeserver
  // only: an install whose homeserver runs elsewhere must not think it closed anything.
  assert.deepEqual(keyGroupsFor("community").find((g) => g.title === "Federation and sign-up")?.keys, ["matrix.federation", "matrix.registration"]);
  const signup = INSTANCE_KEYS.find((e) => e.key === "matrix.registration");
  assert.deepEqual(signup?.values, ["open", "closed"]);
  assert.equal(signup?.label, "Let people make accounts");
  assert.match(signup?.description ?? "", /Applies only to the homeserver this install's bundle runs/);
  assert.deepEqual([...(keyGroupsFor("server").find((g) => g.title === "Backups")?.keys ?? [])].sort(),
    INSTANCE_KEYS.filter((e) => e.key.startsWith("backup.")).map((e) => e.key).sort(), "every backup setting is on the Backups card");
  assert.deepEqual([...(keyGroupsFor("server").find((g) => g.title === "Mail")?.keys ?? [])].sort(),
    INSTANCE_KEYS.filter((e) => e.key.startsWith("mail.")).map((e) => e.key).sort(), "every mail setting is on the Mail card");
  const signin = keyGroupsFor("sign-in").find((g) => g.title === "Sign-in providers");
  assert.deepEqual([...(signin?.keys ?? [])].sort(), INSTANCE_KEYS.filter((e) => e.key.startsWith("signin.")).map((e) => e.key).sort(), "every sign-in provider setting is on its card");
  // A slot's fields show once its switch is on; the switch (and its redirect URL) always.
  for (const k of signin?.keys ?? []) {
    if (k.endsWith(".enabled")) assert.equal(signin?.onlyWhen?.[k], undefined, k);
    else assert.deepEqual(signin?.onlyWhen?.[k], { key: `${k.slice(0, k.lastIndexOf("."))}.enabled`, is: ["true"] }, k);
  }
  assert.deepEqual(INSTANCE_KEYS.filter((e) => e.surface === "setup").map((e) => e.key), ["community.setupChannels", "setup.completedAt", "setup.state"],
    "the setup pages' own records are never a card (the channels listed at setup are managed on the Community page)");
  assert.deepEqual(keyGroupsFor("payments-services").find((g) => g.title === "Links")?.keys, ["money.subscribeUrl", "money.supportLine", "site.donateUrl"]);
  // The beta's switches sit beside what they switch: speech with its key and voices, the
  // subscription price with Stripe, the chatroom override with Kick.
  // Re-pinned by task 88: the card is "ElevenLabs" (it holds the setting named Voice; rule 7).
  assert.deepEqual(keyGroupsFor("voice").find((g) => g.title === "ElevenLabs")?.keys, ["tts.enabled", "elevenlabs.apiKey", "tts.voiceCasual", "tts.alertModel", "tts.botModel", "tts.fallbackModel"]);
  assert.deepEqual(keyGroupsFor("voice").find((g) => g.title === "Playback")?.keys, ["audio.satelliteUrl", "tts.sink", "tts.clipsDir"]);
  assert.ok(keyGroupsFor("payments-stripe").find((g) => g.title === "Stripe")?.keys.includes("stripe.supporterPriceId"));
  assert.deepEqual(keyGroupsFor("kick").flatMap((g) => g.keys).slice(-2), ["kick.chatroomId", "kick.channelId"]);
  assert.deepEqual(keyGroupsFor("legal-pages").find((g) => g.title === "Legal")?.keys,
    ["legal.operator", "legal.contactEmail", "legal.governingLaw", "legal.effectiveDate", "legal.liabilityCapUsd"]);
  // Points and leaderboard: every currency setting, then Home's Leaderboard under them.
  const points = keyGroupsFor("points").flatMap((g) => g.keys);
  assert.equal(points.length, 18);
  assert.deepEqual(points.slice(-2), ["leaderboard.off", "leaderboard.hidden"]);
  assert.deepEqual(INSTANCE_KEYS.filter((e) => e.module === "currency").map((e) => e.key).sort(), points.slice(0, -2).sort(),
    "every currency setting is on the Points screen, and nothing else is");
});

test("AI tasks and prompts: each lands in its place; nothing falls out of the panel", () => {
  assert.equal(aiSubOf("bot.reply", "product"), "bot");
  assert.equal(aiSubOf("automod.classify", "product"), "automod");
  assert.equal(aiSubOf("helpdesk.answer", "product"), "helpdesk");
  assert.equal(aiSubOf("embeddings", "product"), "embeddings");
  assert.equal(aiSubOf("score.karma", "plugin"), "scoring");
  assert.equal(aiSubOf("someplugin.brain", "plugin"), "bot", "a plugin's other tasks go with the chat bot");
  assert.equal(aiSubOf("search.rank", "product"), "models", "a product task with no place of its own shows under Models");
  const places = new Set(placeIds());
  for (const id of ["x", "a.b.c", ""]) for (const g of ["product", "plugin"] as const) assert.ok(places.has(aiSubOf(id, g)));
  // Automod is an AI task's page, filed under Moderation.
  assert.equal(adminRail().find((x) => x.id === "automod")?.section, "moderation");
});

test("the two old pages are gone and answer 308 to their section", () => {
  assert.equal(existsSync(join(WEB, "app/(main)/mod/ai/page.tsx")), false);
  assert.equal(existsSync(join(WEB, "app/(main)/mod/credentials/page.tsx")), false);
  const cfg = readFileSync(join(WEB, "next.config.ts"), "utf8");
  assert.match(cfg, /\{ source: "\/mod\/ai", destination: "\/admin\/ai", permanent: true \}/);
  assert.match(cfg, /\{ source: "\/mod\/credentials", destination: "\/admin\/site", permanent: true \}/);
  // Both still land on a place.
  assert.equal(legacyAddress(adminRail(), "ai", null), "models");
  assert.equal(legacyAddress(adminRail(), "site", null), "name-and-look");
});

test("ONE source — every setup list is a guide on exactly one place, and every field its steps fill is a card on that place", () => {
  type Step = { id: string; fields: string[] };
  const lists: [string, Step[]][] = [
    ...(MODULES as { id: string; kind: string; setup?: Step[] }[]).filter((m) => m.kind === "module" && m.setup?.length).map((m) => [`module:${m.id}`, m.setup!] as [string, Step[]]),
    ...(SETUP_CORE as { id: string; release: string; steps: Step[] }[]).filter((c) => c.release === "now").map((c) => [`core:${c.id}`, c.steps] as [string, Step[]]),
  ];
  assert.ok(lists.length >= 8, `vacuity: ${lists.length} setup lists read`);
  assert.deepEqual(SETUP_GUIDES.map((g) => g.list).sort(), lists.map(([l]) => l).sort(), "each list has exactly one guide, and no guide names an unknown list");
  const rail = adminRail();
  for (const g of SETUP_GUIDES) {
    const it = rail.find((x) => x.id === g.at);
    assert.ok(it, `${g.list}: ${g.at} is not a place`);
    // The words the Doctor prints name the same place.
    assert.equal(g.place, `${it.group} → ${it.label}`, `${g.list}: its words`);
    const onPlace = new Set(keyGroupsFor(g.at).flatMap((c) => c.keys));
    for (const step of lists.find(([l]) => l === g.list)![1]) {
      for (const f of step.fields) assert.ok(onPlace.has(f), `${g.list}/${step.id}: ${f} is not on ${g.at}`);
    }
    assert.ok(guidesFor(g.at).includes(g.list));
  }
  assert.deepEqual(guidesFor("twitch"), ["core:twitch"]);
  assert.deepEqual(guidesFor("payments-stripe"), ["module:stripe"]);
  assert.deepEqual(guidesFor("payments-services"), ["core:donations"]);
  assert.deepEqual(guidesFor("chat"), ["core:gifs"]);
});

test("the panel opens on the Overview, first in the rail, a place of its own whose id is no card's or setting's", () => {
  assert.equal(ADMIN_HOME, "overview");
  const rail = adminRail();
  assert.equal(rail[0]!.id, ADMIN_HOME, "home is the first place");
  assert.deepEqual(rail.filter((x) => x.section === "overview").map((x) => x.id), ["overview"], "one place in its group");
  assert.ok(!KEY_GROUPS.some((g) => g.id === ADMIN_HOME), "no card is called overview");
  assert.ok(!INSTANCE_KEYS.some((e) => e.key === ADMIN_HOME), "no setting is called overview");
  assert.deepEqual(adminSearch(rail, "overview").map((x) => x.id), ["overview"], "search finds it by its name");
});

test("the Overview's state words read from something its place really holds: a module switch on one of its cards, or a setup list shown there", () => {
  const ids = new Set(placeIds());
  assert.ok(Object.keys(OVERVIEW_STATE).length >= 8, "vacuity: the mapping was read");
  for (const [place, src] of Object.entries(OVERVIEW_STATE)) {
    assert.ok(ids.has(place), `${place} is not a place`);
    if ("switch" in src) {
      assert.match(src.switch, /^modules\./, `${place}: only a module switch gives On / Off`);
      assert.ok(keyGroupsFor(place).some((g) => g.keys.includes(src.switch)), `${place}: ${src.switch} is on none of its cards`);
    } else {
      assert.ok(guidesFor(place).includes(src.list), `${place}: ${src.list} is not shown there`);
    }
  }
});

test("Name and look's first card is the Streamer card, its display name an editable row", () => {
  const site = keyGroupsFor("name-and-look");
  assert.equal(site[0]!.title, "Streamer");
  assert.equal(site[0]!.keys[0], "streamer.displayName");
  // Editable here = not an install key (those are set where the site is built).
  assert.equal(INSTANCE_KEYS.find((e) => e.key === "streamer.displayName")?.tier, "instance");
});

test("federation and sign-in from other servers are worded as two different things", () => {
  const community = keyGroupsFor("community").find((g) => g.title === "Federation and sign-up");
  const signin = keyGroupsFor("sign-in").find((g) => g.title === "Sign-in from other servers");
  assert.ok(community?.keys.includes("matrix.federation") && signin?.keys.includes("auth.federatedSignin"), "vacuity: the two cards");
  assert.match(community!.blurb ?? "", /exchange messages/);
  assert.match(community!.blurb ?? "", /does not decide who may sign in here: the Sign-in from other servers card on the Sign-in and accounts page does/);
  assert.match(signin!.blurb ?? "", /^Who may sign in HERE/);
  assert.match(signin!.blurb ?? "", /not federation/);
});

test("the overlays live on Alerts and TTS control (no Overlays place), and the search finds them there", () => {
  const rail = adminRail();
  assert.ok(rail.some((x) => x.id === "obs"), "vacuity: the OBS place");
  assert.ok(!rail.some((x) => x.id === "overlays"));
  assert.ok(adminSearch(rail, "browser source").some((x) => x.id === "obs"));
  assert.ok(adminSearch(rail, "support bar").some((x) => x.id === "support-bar"));
  assert.ok(adminSearch(rail, "effects").some((x) => x.id === "support-bar"), "the effects are on the support bar's place");
  // An old link to the Overlays place opens OBS, the old section's first place.
  assert.equal(legacyAddress(rail, "utility", "overlays"), "obs");
});

test("Server settings: every install value sits in ONE closed, read-only Install values card at the bottom", () => {
  const server = keyGroupsFor("server");
  const last = server.at(-1)!;
  assert.equal(last.title, "Install values");
  assert.equal(last.folded, true);
  assert.equal(last.readOnly, true);
  assert.match(last.blurb ?? "", /identity and never change/);
  // Every install-tier key the old Site page held, except the site's own words, the legal ones and
  // the community service account, is in that card.
  const words = ["site.name", "site.shortName", "site.description", "site.tagline", "site.homeHeading", "site.homeIntro", "site.iconSet"];
  const legal = ["legal.operator", "legal.contactEmail", "legal.governingLaw", "legal.effectiveDate"];
  // The community service account is the install's own account, not a value the site was made with:
  // its own read-only card, beside the rooms it runs.
  const service = ["community.serviceLocalpart", "community.reconciler"];
  const onSite = ["name-and-look", "sign-in", "chat", "legal-pages", "server"].flatMap((p) => keyGroupsFor(p)).flatMap((g) => g.keys);
  const installTier = onSite.filter((k) => INSTANCE_KEYS.find((e) => e.key === k)?.tier === "install");
  assert.ok(installTier.length >= 15, `vacuity: ${installTier.length} install keys`);
  for (const k of installTier) {
    if (words.includes(k) || legal.includes(k)) continue;
    assert.ok(last.keys.includes(k), `${k} is an install value outside the Install values card`);
  }
  // The sign-in client's secret is an install value too (the installer writes it to the env).
  assert.ok(last.keys.includes("matrix.oauth.clientSecret"));
  // The two room ids are NOT: the installer passes neither to any service; the server's community
  // bootstrap records them in the database. They are facts, in a card of their own that offers no
  // change at all.
  for (const k of ["matrix.rooms.hub", "matrix.rooms.general"]) assert.ok(!last.keys.includes(k), k);
  const rooms = keyGroupsFor("community").find((g) => g.title === "Community rooms")!;
  assert.deepEqual(rooms.keys, ["matrix.rooms.hub", "matrix.rooms.general"]);
  assert.equal(rooms.readOnly, true);
  assert.doesNotMatch(rooms.blurb ?? "", /change it on the server/);
  // Task 101: a read-only card has no note line at all (its rows wear the lock mark).
  assert.ok(!("readOnlyNote" in rooms), "no note line");
  assert.deepEqual(keyGroupsFor("name-and-look").find((g) => g.title === "Site")?.keys, words);
  // No card says the values are set where the site is built.
  for (const g of KEY_GROUPS) assert.doesNotMatch(g.blurb ?? "", /where the site is built/, g.title);
  const svc = keyGroupsFor("community").find((g) => g.title === "Community service")!;
  assert.deepEqual(svc.keys, service);
  assert.equal(svc.readOnly, true);
  assert.equal(svc.blurb, "The account this install uses to run the community. Nothing to change here.");
  for (const k of service) assert.ok(!last.keys.includes(k), k);
  // Plain words on what a streamer reads: no Matrix terms in the card or its rows.
  const said = [svc.title, svc.blurb, ...service.flatMap((k) => { const e = INSTANCE_KEYS.find((x) => x.key === k)!; return [e.label, e.description]; })].join(" ");
  assert.doesNotMatch(said, /power level|join rule|state event|appservice|application service|localpart|reconcil/i);
  // The streamer's highlight switch (#250): one card beside Auto-pin.
  const chat = keyGroupsFor("chat");
  assert.deepEqual(chat.find((g) => g.title === "Streamer highlight")?.keys, ["chat.spotlight.off"]);
  // The crowd auto-pin dials (ticket #189): the off switch first, then the curve, then how long.
  assert.deepEqual(chat.find((g) => g.title === "Auto-pin")?.keys,
    ["chat.autoPin.off", "chat.autoPin.votes", "chat.autoPin.chattersPerVote", "chat.autoPin.maxVotes", "chat.autoPin.minutes"]);
});

type K = { key: string; packages: { package: string; display: unknown }[] };
const held = (key: string, display: unknown): K => ({ key, packages: [{ package: "web", display }] });

test("the legacy site id and the legacy Matrix prefix show only once set", () => {
  const card = keyGroupsFor("server").find((g) => g.title === "Install values")!;
  const all = card.keys.map((k) => held(k, k.includes("legacy") ? null : "x"));
  const rows = shownKeys(card, all).map((k) => k.key);
  assert.equal(rows.length, card.keys.length - 2, "vacuity: every other row is shown");
  assert.ok(!rows.includes("site.legacyId") && !rows.includes("matrix.legacyNamespace"));
  const set = shownKeys(card, card.keys.map((k) => held(k, "x"))).map((k) => k.key);
  assert.ok(set.includes("site.legacyId") && set.includes("matrix.legacyNamespace"), "set: shown");
});

test("Announcements: the separate account's id and token show only while Post as is A separate account (Me, the default, needs neither)", () => {
  const card = keyGroupsFor("announcements").find((g) => g.title === "The account it posts as")!;
  assert.deepEqual([...card.keys], ["announce.accountId", "announce.matrixToken"]);
  const rows = (as: unknown) => shownKeys(card, [...card.keys.map((k) => held(k, "x")), held("announce.as", as)]).map((k) => k.key);
  assert.deepEqual(rows("account"), [...card.keys]);
  for (const as of ["me", null]) assert.deepEqual(rows(as), [], `hidden while Post as is ${String(as)}`);
});

test("Backups: the bucket's region and keys show only while the target is a bucket", () => {
  const card = keyGroupsFor("server").find((g) => g.title === "Backups")!;
  const bucket = ["backup.s3.region", "backup.s3.accessKeyId", "backup.s3.secretAccessKey"];
  const rows = (target: string) => shownKeys(card, card.keys.map((k) => held(k, k === "backup.target" ? target : "x"))).map((k) => k.key);
  for (const t of ["local", "sftp"]) {
    assert.equal(rows(t).length, card.keys.length - 3, `vacuity (${t})`);
    for (const k of bucket) assert.ok(!rows(t).includes(k), `${k} hidden for ${t}`);
  }
  assert.deepEqual(rows("s3"), [...card.keys], "a bucket: every row");
});

test("Platforms: the numeric ids are found from the channel and shown, never typed; YouTube posting's sign-in keys wait for posting", async () => {
  const { DERIVED_IDS } = await import("../../lib/derivedIds.ts");
  assert.deepEqual(Object.keys(DERIVED_IDS).sort(), ["platform.kick.userId", "platform.streamplace.did", "platform.twitch.broadcasterId"]);
  for (const [id, d] of Object.entries(DERIVED_IDS)) {
    const card = KEY_GROUPS.find((g) => g.keys.includes(id));
    assert.ok(card?.keys.includes(d.from), `${id} sits beside ${d.from}`);
  }
  assert.deepEqual(keyGroupsFor("youtube").flatMap((g) => g.keys).filter((k) => k.startsWith("youtube.oauth")), []);
  // The setup pages no longer ask for a numeric id either: it is found when the channel is saved.
  for (const c of SETUP_CORE as { id: string; steps: { fields: string[] }[] }[]) {
    for (const s of c.steps) for (const f of s.fields) {
      assert.ok(!(f in DERIVED_IDS), `setup ${c.id} still asks for ${f}`);
    }
  }
});

test("Points and leaderboard holds the Leaderboard's on/off and its boards; Platforms › Emotes is a place, found by the set names", () => {
  assert.deepEqual(keyGroupsFor("points").find((g) => g.id === "leaderboard-boards")?.keys, ["leaderboard.off", "leaderboard.hidden"]);
  const rail = adminRail();
  assert.ok(rail.some((x) => x.id === "points" && x.label === "Points and leaderboard"));
  assert.ok(adminSearch(rail, "leaderboard").some((x) => x.id === "points"));
  assert.ok(rail.some((x) => x.id === "emotes" && x.label === "Emotes"));
  assert.ok(adminSearch(rail, "7tv").some((x) => x.id === "emotes"));
});

test("with no owner plugin the AI rail has no Scoring place; a plugin place follows the one it names, at the same depth", () => {
  // ADR 0128: only the owner plugin has score.* tasks, so a public install shows no Scoring place and
  // no search finds one. The plugin registers the place itself (app/(owner)/admin.ts).
  const ai = adminRail([]).filter((x) => x.section === "ai");
  assert.ok(ai.length >= 4, `vacuity: ${ai.length} AI places`);
  assert.ok(!ai.some((x) => x.id === "scoring" || /scor/i.test(x.label)), "a Scoring place without the plugin");
  assert.deepEqual(adminSearch(adminRail([]), "scoring"), [], "search finds no Scoring place");
  assert.deepEqual(adminSearch(adminRail([]), "temperament"), [], "nor by the scoring words");
  // With the plugin's places, they are there, and its tasks still map to them.
  const withPlugin = adminRail([{ section: "ai", key: "behavior", label: "Bot behavior", after: "bot" }, { section: "ai", key: "scoring", label: "Scoring" }]);
  assert.deepEqual(withPlugin.filter((x) => x.section === "ai").map((x) => x.id), ["models", "bot", "behavior", "helpdesk", "embeddings", "scoring"]);
  assert.ok(withPlugin.some((x) => x.id === "scoring" && x.plugin));
  assert.ok(adminSearch(withPlugin, "scoring").some((x) => x.id === "scoring"));
  assert.equal(aiSubOf("score.karma", "plugin"), "scoring");
  // A plugin key that is a product place's id is left out: the product's place keeps its address.
  assert.equal(adminRail([{ section: "stream", key: "timer", label: "Another timer" }]).filter((x) => x.id === "timer").length, 1);
});

// Cards a place renders itself, not from KEY_GROUPS (their <h2> titles), that copy may name.
const PANEL_CARDS: Record<string, readonly string[]> = {
  obs: ["The rig page", "Overlays"], // RigPanel.tsx, OverlaysPanel.tsx
  moderators: ["Admins", "Moderators", "Staff"], // ModeratorList.tsx
};

// Group names a text may use bare ("(Site → Chat)"); Utility and the rest are the old ones, so a
// leftover old path is caught too.
const BARE = /(?<!→ )\b(Site|Community|Moderation|Stream|Platforms|Payments|Announcements|AI|System|Utility) → /g;

/** Every "Admin Panel → …" place in a text, and every bare "<Group> → …" one, that is not a rail
 *  place or a card on one. A place is "<Group> → <Place>", a card on it ", card <title>"; a
 *  lowercase step ("the platform's tab") or a template hole is a generic pointer and not judged. */
function badPlaces(raw: string): string[] {
  const text = raw.replace(/\*/g, "").replace(/\s+/g, " ");
  const rail = adminRail([]);
  const groups = ADMIN_SECTIONS.map((s) => s.label as string);
  const longest = (rest: string, words: readonly string[]) =>
    words.filter((w) => rest.startsWith(w) && !/[\w-]/.test(rest[w.length] ?? "")).sort((a, b) => b.length - a.length)[0];
  const generic = (rest: string) => /^([a-z]|\$\{)/.test(rest);
  const starts = [...text.matchAll(/Admin Panel → /g)].map((m) => m.index! + m[0].length);
  for (const m of text.matchAll(BARE)) starts.push(m.index!);
  const bad: string[] = [];
  for (const at of new Set(starts)) {
    let rest = text.slice(at);
    const quote = text.slice(Math.max(0, at - 14), at + 60);
    if (generic(rest)) continue;
    const g = longest(rest, groups);
    if (!g) { bad.push(`${quote} — not a group`); continue; }
    const section = ADMIN_SECTIONS.find((s) => s.label === g)!.key;
    rest = rest.slice(g.length);
    if (!rest.startsWith(" → ")) continue;
    rest = rest.slice(3);
    if (generic(rest)) continue;
    const places = rail.filter((x) => x.section === section);
    const p = longest(rest, places.map((x) => x.label));
    if (!p) { bad.push(`${quote} — not a ${g} place`); continue; }
    const id = places.find((x) => x.label === p)!.id;
    rest = rest.slice(p.length);
    if (rest.startsWith(" → ")) { bad.push(`${quote} — a card is named ", card <title>"`); continue; }
    if (!rest.startsWith(", card ")) continue;
    rest = rest.slice(7).replace(/^["“]/, "");
    const cards = [...keyGroupsFor(id).map((c) => c.title), ...(PANEL_CARDS[id] ?? [])];
    if (!longest(rest, cards)) bad.push(`${quote} — not a card on ${g} → ${p}`);
  }
  return bad;
}

test("every 'Admin Panel → …' place in product copy is a rail place, or a card on one", () => {
  const REPO = join(WEB, "..");
  const code = (dir: string) => readdirSync(join(REPO, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(ts|tsx|mjs)$/.test(f) && !/\.test\./.test(f)).map((f) => join(dir, f));
  const files = [
    "config/doctor.mjs", "config/modules.mjs", "config/setup-core.mjs",
    // Every shipped web source (components, lib, features, routes, the owner folder), the host
    // command's messages, and the env examples an operator reads (their comments are the copy).
    ...code("web/app"),
    "install/README.md", "install/blackbranch", "install/install.sh",
    "install/.env.example", "web/.env.example", "stream-api/.env.example", "stream-ingest/.env.example",
    // The changelog is left out: a release's notes describe the panel as it was at that release.
    ...readdirSync(join(REPO, "docs/public"), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".md") && f !== "changelog.md").map((f) => join("docs/public", f)),
  ];
  let places = 0;
  const bad: string[] = [];
  for (const f of files) {
    const raw = readFileSync(join(REPO, f), "utf8");
    const text = /\.(ts|tsx|mjs)$/.test(f) ? stripComments(raw) : raw;
    places += (text.replace(/\s+/g, " ").match(/Admin Panel → /g) ?? []).length;
    for (const b of badPlaces(text)) bad.push(`${f}: ${b}`);
  }
  assert.ok(files.length > 400 && places > 35, `vacuity: ${files.length} files, ${places} places read`);
  assert.deepEqual(bad, []);
  // The scan itself: each wrong shape is caught, each right one passes.
  assert.equal(badPlaces("Admin Panel → System → Backups").length, 1);
  assert.equal(badPlaces("(System → Running the site)").length, 1);
  assert.equal(badPlaces("Admin Panel → Moderators → Admins").length, 1);
  assert.equal(badPlaces("Admin Panel → Payments → Stripe → Stripe").length, 1);
  assert.equal(badPlaces("Admin Panel → System → Server settings, card Rabbits").length, 1);
  assert.equal(badPlaces("Admin Panel → Utility → OBS").length, 1, "an old path");
  assert.equal(badPlaces("Admin Panel → Doctor").length, 1, "the Doctor is a System place");
  assert.deepEqual(badPlaces("Admin Panel → System → Server settings, card Backups: check it. Admin Panel → Platforms → the platform's tab. Admin Panel → System → Doctor."), []);
});
