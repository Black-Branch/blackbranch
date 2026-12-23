// Every address from before the regroup still lands where what it showed now is. The old layout is
// written out here literally — its sections, each place's `<section>/<sub>`, its id and the cards
// (or the panel) it held — and each old link, old bare section and old place id is walked through
// the panel's own resolver to the place that holds the same content.
// Run: node --test app/features/instance/adminMoves.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { KEY_GROUPS, adminRail, keyGroupsFor, legacyAddress, isAdminSection } from "./adminLayout.ts";
import { resolveAdminAddress } from "./adminAddress.ts";
import { reopenAddress } from "./adminReopen.ts";
import { placeAlias } from "./adminMoves.ts";

/** The layout before the regroup: `<section>/<sub>` → [its place id, what it held]. What it held is
 *  card ids, or `panel:<name>` for content a place drew itself. */
const OLD: Readonly<Record<string, readonly [string, readonly string[]]>> = {
  "ai/models": ["models", ["ai-keys"]],
  "ai/bot": ["bot", ["bot-account", "bot-usernames"]],
  "ai/automod": ["automod", ["panel:automod"]],
  "ai/helpdesk": ["helpdesk", ["panel:helpdesk"]],
  "ai/embeddings": ["embeddings", ["panel:embeddings"]],
  // support-reminder came after the regroup; listed where an old link to this page lands.
  "utility/obs": ["obs", ["obs-switch", "timer-scene", "support-reminder", "panel:rig"]],
  "utility/timer": ["timer", ["panel:timer"]],
  "utility/bar": ["support-bar", ["panel:support-bar"]],
  "utility/effects": ["effects", ["panel:effects"]],
  "utility/tts": ["voice", ["tts-voice", "tts-playback"]],
  "utility/webhooks": ["webhooks", ["webhooks-switch"]],
  "utility/announce": ["announcements", ["announce-switch", "announce-account"]],
  "utility/push": ["notifications", ["push-devices"]],
  "payments/history": ["payment-history", ["panel:payment-history"]],
  "payments/economy": ["points-economy", ["panel:economy"]],
  "payments/connections": ["payment-connections", ["stripe", "paypal", "patreon", "donation-services", "support-links"]],
  // captions-switch came after the regroup; listed where an old link to this page lands.
  "platforms/player": ["player", ["player-sources", "captions-switch"]],
  "platforms/youtube": ["youtube", ["youtube-channel"]],
  "platforms/twitch": ["twitch", ["twitch-channel"]],
  "platforms/kick": ["kick", ["kick-channel"]],
  "platforms/streamplace": ["streamplace", ["streamplace-channel"]],
  // The PeerTube cards came after the regroup; no old page drew them, so they are listed here, where an
  // old Platforms link's neighbour lands, only so every card today is accounted for.
  "platforms/peertube": ["peertube", ["peertube-switch", "peertube-channel"]],
  "platforms/emotes": ["emotes", ["panel:emotes", "giphy"]],
  "site/general": ["site-settings", ["streamer", "site-name", "legal", "federated-signin", "community-service", "channel-rules", "auto-pin",
    "own-name-colors", "streamer-highlight", "phone-alerts", "running", "mail", "signin-providers", "backups", "install-values"]],
  "site/community": ["community", ["panel:community", "federation", "community-rooms", "bridge-accounts"]],
  "site/discord": ["discord", ["panel:discord", "discord-bridge-settings"]],
  "site/points": ["points", ["panel:points", "points-name", "points-buying", "points-earning"]],
  "site/leaderboard": ["leaderboard", ["leaderboard-boards"]],
  "site/badges": ["badges", ["panel:badges"]],
  "site/tickets": ["support-tickets", ["panel:tickets"]],
  "site/moderators": ["moderators", ["panel:moderators", "house-accounts"]],
};
/** The old sections, each with the place its bare page opened on. */
const OLD_SECTIONS: Readonly<Record<string, string>> = {
  ai: "ai/models", utility: "utility/obs", payments: "payments/history", platforms: "platforms/player", site: "site/general",
};
/** Place ids gone before the regroup that already opened another place. */
const OLDER_ALIASES: Readonly<Record<string, string>> = { "discord-bridge": "site/discord", "platforms/discord": "site/discord" };

/** Where each panel the old places drew is drawn now (AdminPanel.tsx AdminPlace). */
const PANEL_NOW: Readonly<Record<string, string>> = {
  "panel:automod": "automod", "panel:helpdesk": "helpdesk", "panel:embeddings": "embeddings", "panel:rig": "obs",
  "panel:timer": "timer", "panel:support-bar": "support-bar", "panel:effects": "support-bar",
  "panel:payment-history": "payment-history", "panel:economy": "points-economy", "panel:emotes": "emotes",
  "panel:community": "community", "panel:discord": "discord", "panel:points": "points", "panel:badges": "badges",
  "panel:tickets": "support-tickets", "panel:moderators": "moderators",
};
const rail = adminRail();
/** The place that holds a piece of old content now. */
const nowOn = (what: string) => what.startsWith("panel:") ? PANEL_NOW[what] : KEY_GROUPS.find((g) => g.id === what)?.place;

test("vacuity: the old layout's every card is listed, and each is on a place today", () => {
  const listed = Object.values(OLD).flatMap(([, held]) => held).filter((x) => !x.startsWith("panel:"));
  assert.deepEqual([...listed].sort(), KEY_GROUPS.map((g) => g.id).sort(), "the old layout held exactly today's cards");
  for (const what of Object.values(OLD).flatMap(([, held]) => held)) {
    const at = nowOn(what);
    assert.ok(at && rail.some((x) => x.id === at), `${what} is on no place now`);
  }
});

test("every old /admin/<section>?sub=<sub> link opens the place that holds the first thing it showed", () => {
  for (const [pair, [, held]] of Object.entries(OLD)) {
    const [section, sub] = pair.split("/") as [string, string];
    assert.ok(isAdminSection(section), `/admin/${section} is still a page`);
    const at = legacyAddress(rail, section, sub);
    const t = resolveAdminAddress(at, rail);
    assert.ok(t, `${pair} → ${at}, which opens nothing`);
    assert.equal(t.item.id, nowOn(held[0]!), `${pair} opens ${t.item.id}`);
  }
  for (const [pair, to] of Object.entries(OLDER_ALIASES)) {
    if (!pair.includes("/")) continue;
    const [section, sub] = pair.split("/") as [string, string];
    assert.equal(legacyAddress(rail, section, sub), nowOn(OLD[to]![1][0]!), pair);
  }
});

test("every old place id opens the place that holds the first thing it showed: in a link and in a stored reopen record", () => {
  const ids = [...Object.values(OLD).map(([id, held]) => [id, held[0]!] as const), ...Object.entries(OLDER_ALIASES).filter(([k]) => !k.includes("/")).map(([id, to]) => [id, OLD[to]![1][0]!] as const)];
  assert.ok(ids.length >= 30, "vacuity");
  for (const [id, first] of ids) {
    const t = resolveAdminAddress(id, rail);
    assert.ok(t, `?at=${id} opens nothing`);
    assert.equal(t.item.id, nowOn(first), `?at=${id} opens ${t.item.id}`);
    assert.equal(t.card, null, `${id} opens a place, not a card`);
    // A record the panel stored before the regroup reopens the same place (AdminPanel's isPlace).
    const who = "0".repeat(32);
    const back = reopenAddress({ who, at: id }, who, (a) => rail.some((x) => x.id === placeAlias(a)));
    assert.equal(back && placeAlias(back), nowOn(first), `a stored ${id}`);
  }
});

test("every old bare section page opens its old first place's content", () => {
  for (const [section, first] of Object.entries(OLD_SECTIONS)) {
    assert.equal(legacyAddress(rail, section, null), nowOn(OLD[first]![1][0]!), `/admin/${section}`);
  }
  assert.equal(legacyAddress(rail, "doctor", null), "doctor");
  assert.equal(legacyAddress(rail, "updates", null), "updates");
  // A new group's page opens its first place; a sub the table does not know opens its old section's first.
  assert.equal(legacyAddress(rail, "stream", null), "player");
  assert.equal(legacyAddress(rail, "system", null), "doctor");
  assert.equal(legacyAddress(rail, "utility", "overlays"), "obs");
});

test("the split Site page: an old link to any of its cards still opens and marks that card", () => {
  for (const id of OLD["site/general"]![1]) {
    const t = resolveAdminAddress(id, rail);
    assert.equal(t?.card?.id, id);
    assert.equal(t?.item.id, keyGroupsFor(t!.item.id).find((g) => g.id === id)?.place);
  }
});
