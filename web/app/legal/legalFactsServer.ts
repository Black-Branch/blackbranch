// The legal page's facts for THIS install, gathered from where each one lives. SERVER ONLY.
//
// The page is public and rendered per request, so stream-api is asked at most once per
// ROUTES_MS (the /config snapshot is the module rule's, shared); a failed read keeps the last
// good answer, and before the first one each fact falls back to web's own reading.

import { headers } from "next/headers";
import pool from "@/lib/db";
import { streamApiFetch } from "@/app/lib/streamApi";
import { instanceBool, instanceResolve, instanceString } from "@/app/lib/instanceConfigServer";
import { servingSnapshot, modulesShown } from "@/app/lib/moduleRunningServer";
import { ownerPluginInstalled, pluginPrivacy } from "@/app/lib/plugins/installed";
import { viewerLinkAllowed } from "@/app/lib/viewerLinkPolicy";
import { stripeConfigured } from "@/app/lib/stripe";
import { paypalConfigured } from "@/app/lib/paypalClient";
import { subscriptionsSetUp } from "@/app/lib/supporterPrice";
import { currencyName } from "@/app/lib/currency";
import { hostFile, hostRequestsAvailable } from "@/app/lib/hostRequests";
import { chatPlatformsSetUp } from "@/app/lib/streamPlatformsServer";
import { vodPlaylist } from "@/app/lib/vodPlaylist";
import { INSTANCE_KEYS } from "@/app/lib/instanceSchema.generated.mjs";
import type { AiRoutesSnapshot } from "@/app/lib/aiAdminView";
import { PRUNE_AFTER_DAYS } from "@/app/api/client-error/route";
import { homeserverRetentionFrom, type GeneralRow } from "./homeserverRetention";
import { retentionCapDays } from "@/app/lib/community/communityAdminServer";
import { legalFactsFrom, type LegalFacts } from "./legalFacts";
import { readGifSettings } from "@/app/lib/chatGifSettings";

const ROUTES_MS = 60_000;
const TIMEOUT_MS = 1_500;

type Cache = { routes: AiRoutesSnapshot | null; at: number; inflight: Promise<void> | null };
const g = globalThis as typeof globalThis & { __legalRoutes?: Cache };
const cache: Cache = (g.__legalRoutes ??= { routes: null, at: 0, inflight: null });

async function aiRoutes(): Promise<AiRoutesSnapshot | null> {
  if (Date.now() - cache.at >= ROUTES_MS) {
    cache.inflight ??= (async () => {
      try {
        const res = await streamApiFetch("/ai/routes", { cache: "no-store" }, TIMEOUT_MS);
        if (res.ok) cache.routes = (await res.json()) as AiRoutesSnapshot;
      } catch { /* keep the last good answer */ }
      cache.at = Date.now();
      cache.inflight = null;
    })();
    await cache.inflight;
  }
  return cache.routes;
}

/** The YouTube use the About page and the legal page describe. */
export async function youtubeUse(): Promise<LegalFacts["youtube"]> {
  const on = (await modulesShown()).youtube === true;
  const oauth = !!(instanceString("youtube.oauthClientId") && instanceString("youtube.oauthClientSecret"));
  return {
    publicData: on && !!instanceString("youtube.apiKey"),
    linking: oauth && viewerLinkAllowed("youtube", { ownerPlugin: ownerPluginInstalled(), youtubeOn: on }),
  };
}

/** Is this request reaching the site through Cloudflare? Its edge adds cf-ray to every request it
 *  forwards; on a bundled install the host also says when its front door is the tunnel. */
async function throughCloudflare(): Promise<boolean> {
  if ((await headers()).get("cf-ray")) return true;
  if (!hostRequestsAvailable()) return false;
  const host = (await hostFile("doctor-host.json").catch(() => null)) as { mode?: unknown } | null;
  return host?.mode === "tunnel";
}

/** Is a news feed switched on? Its items' pictures load from the publisher. A failed read says
 *  yes: naming a service the page does not use is the smaller error. */
async function newsFeedOn(): Promise<boolean> {
  return pool
    .query<{ on: boolean }>(`SELECT EXISTS (SELECT 1 FROM site.rss_feeds WHERE enabled) AS on`)
    .then((r) => r.rows[0]?.on === true, () => true);
}

/** legal.liabilityCapUsd as saved, else the schema's default (its bounds keep it whole dollars). */
function liabilityCapUsd(): number {
  const v = instanceResolve("legal.liabilityCapUsd").value;
  return typeof v === "number" && Number.isFinite(v) ? v : Number(INSTANCE_KEYS.find((k) => k.key === "legal.liabilityCapUsd")?.default);
}

/** #general's Community page row (the room the setup recorded as matrix.rooms.general), or null
 *  before it has one (or when it cannot be read: the bootstrap's days are then stated). */
async function generalRow(): Promise<GeneralRow | null> {
  const general = instanceString("matrix.rooms.general");
  if (!general) return null;
  const { rows } = await pool.query<{ retention_days: number | null }>(
    `SELECT retention_days FROM site.community_rooms WHERE matrix_room_id = $1 AND NOT archived LIMIT 1`, [general],
  ).catch(() => ({ rows: [] as { retention_days: number | null }[] }));
  return rows[0] ? { retentionDays: rows[0].retention_days === null ? null : Number(rows[0].retention_days) } : null;
}

/** The retention the homeserver was last rendered with (the host's results/retention-cap.json), with
 *  the saved cap beside it and #general's own row; null on an install whose homeserver the bundle
 *  does not render. */
async function homeserverRetention(): Promise<LegalFacts["homeserverRetention"]> {
  if (!hostRequestsAvailable()) return null;
  return homeserverRetentionFrom(await hostFile("retention-cap.json").catch(() => null), retentionCapDays(), await generalRow());
}

/** Whether chat draws GIFs (the room's GIF mode is not off). A failed read says yes: naming a service
 *  the browser does not reach is the smaller error. */
async function gifsShown(): Promise<boolean> {
  return readGifSettings(pool).then((s) => s.gifMode !== "off", () => true);
}

/** Whether any stream's transcript is kept (the past stream's search serves it with the module off).
 *  A failed read says yes: naming a record the site does not keep is the smaller error. */
async function transcriptsKept(): Promise<boolean> {
  // The live lines a stream keeps until its after-stream transcript lands are kept words too.
  return pool.query("SELECT 1 FROM stream.transcripts UNION ALL SELECT 1 FROM stream.live_lines LIMIT 1")
    .then((r) => (r.rowCount ?? 0) > 0, () => true);
}

export async function legalFacts(): Promise<LegalFacts> {
  const [cfg, routes, youtube, cloudflare, news, gifs, kept] = await Promise.all([
    servingSnapshot(), aiRoutes(), youtubeUse(), throughCloudflare(), newsFeedOn(), gifsShown(), transcriptsKept(),
  ]);
  // The one GIF search service (gifs.provider): its search words are the ones named.
  const klipy = instanceString("gifs.provider") === "klipy";
  return legalFactsFrom({
    cfg, routes,
    saved: (key) => instanceResolve(key).value,
    botName: instanceString("bot.name"),
    youtube,
    stripe: stripeConfigured(),
    subscriptions: subscriptionsSetUp(),
    paypal: paypalConfigured(),
    pointsPurchase: instanceBool("currency.purchasable"),
    currencyName: currencyName(),
    twitch: chatPlatformsSetUp().twitch,
    liabilityCapUsd: liabilityCapUsd(),
    thirdPartyImages: { vods: !!vodPlaylist(), news },
    giphy: { shown: gifs, search: !klipy && !!instanceString("giphy.apiKey") },
    klipy: { shown: gifs && klipy, search: klipy && !!instanceString("klipy.apiKey") },
    cloudflare,
    homeserverRetention: await homeserverRetention(),
    errorLogDays: PRUNE_AFTER_DAYS,
    transcriptsKept: kept,
    // A failed read gives the fuller sentence, as the news feed's does: naming a copy the site does
    // not make is the smaller error.
    plugin: pluginPrivacy(),
  });
}
