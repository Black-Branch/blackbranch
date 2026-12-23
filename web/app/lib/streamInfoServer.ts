// The Stream info card's server side (ROADMAP 28): the real tokens, channels and Streamplace repo
// behind streamInfoPlatforms.ts, the read cache, and the one send. Server only.
//
// Reads are cached for 5 minutes and asked again only on the card's Refresh: YouTube's reads cost
// units from the allowance chat copies to YouTube use. Nothing here polls.
import pool from "@/lib/db";
import { IDENTITY_ONLY_SQL } from "@/app/lib/platformAccountLink";
import { Agent } from "@atproto/api";
import { getAccessToken } from "@/app/lib/platformTokens";
import { getAtprotoClient } from "@/app/lib/atprotoClient";
import { instanceString } from "@/app/lib/instanceConfigServer";
import { twitchAppToken, twitchBroadcasterId, twitchClientId } from "@/app/lib/twitch";
import { kickAppToken } from "@/app/lib/streamPlatformsServer";
import { youtubeQuota } from "@/app/lib/youtubeQuota";
import { planAll, type InfoLinks, type LinkFact, type InfoPlatform, type InfoRead, type PlatformPlan, type SpRecord, type StreamInfoForm } from "@/app/lib/streamInfo";
import { recordTitles, titlesSent } from "@/app/lib/streamTitleSets";
import { readPlatforms, resolveCategories, sendPlans, type AtRepo, type InfoChannels, type InfoDeps, type SendResult } from "@/app/lib/streamInfoPlatforms";
import type { ChaptersContext } from "@/app/lib/recordingChaptersRoute";
import { recordDelivery } from "@/app/lib/deliveries";

const READ_TTL_MS = 5 * 60_000;
const LIVESTREAM = "place.stream.livestream";

export type InfoSnapshot = { reads: InfoRead[]; youtubeUnits: number; at: number };
let cache: InfoSnapshot | null = null;

const streamerId = () => instanceString("streamer.matrixId");

async function twitchChannelId(): Promise<string | null> {
  const known = twitchBroadcasterId();
  if (known) return known;
  const login = instanceString("platform.twitch.channel");
  const token = login ? await twitchAppToken() : null;
  if (!login || !token) return null;
  const r = await fetch(`https://api.twitch.tv/helix/users?login=${encodeURIComponent(login)}`, {
    headers: { Authorization: `Bearer ${token}`, "Client-Id": twitchClientId() }, signal: AbortSignal.timeout(5000), cache: "no-store",
  }).catch(() => null);
  return r?.ok ? ((await r.json()) as { data?: { id?: string }[] }).data?.[0]?.id ?? null : null;
}

async function channels(): Promise<InfoChannels> {
  const twitchSetUp = !!instanceString("platform.twitch.channel");
  return {
    // A Twitch channel set up whose id cannot be found still shows (as unreadable), never vanishes.
    twitchId: twitchSetUp ? (await twitchChannelId()) ?? "" : null,
    kickSlug: instanceString("platform.kick.slug"),
    youtubeChannelId: instanceString("platform.youtube.channelId"),
    streamplaceDid: instanceString("platform.streamplace.did"),
  };
}

async function links(matrixId: string): Promise<InfoLinks> {
  const { rows } = await pool.query<{ provider: string; provider_account_id: string; scope: string | null; refresh_failed_at: Date | null; identity_only: boolean }>(
    `SELECT provider, provider_account_id, scope, refresh_failed_at, ${IDENTITY_ONLY_SQL} AS identity_only FROM site.accounts a
      WHERE matrix_id = $1 AND ((type = 'oauth' AND provider IN ('twitch', 'kick', 'youtube')) OR (type = 'atproto' AND provider = 'streamplace'))`,
    [matrixId],
  );
  // Every row: the gate picks the configured channel's own, never "the" row for a platform.
  const out: Partial<Record<InfoPlatform, LinkFact[]>> = {};
  for (const r of rows) (out[r.provider as InfoPlatform] ??= []).push({ accountId: r.provider_account_id, scope: r.scope, refreshFailed: r.refresh_failed_at !== null, identityOnly: r.identity_only });
  return out;
}

function streamplaceRepo(configured: string): (did: string) => Promise<AtRepo | null> {
  return async (did) => {
    if (did !== configured) return null;
    const session = await (await getAtprotoClient()).restore(did).catch(() => null);
    if (!session) return null;
    const agent = new Agent(session);
    return {
      async latest(): Promise<SpRecord | null> {
        const { data } = await agent.com.atproto.repo.listRecords({ repo: did, collection: LIVESTREAM, limit: 1 });
        const r = data.records[0];
        return r ? { rkey: r.uri.split("/").pop()!, cid: r.cid, value: r.value as Record<string, unknown> } : null;
      },
      async put(rkey, record, swapCid) {
        await agent.com.atproto.repo.putRecord({ repo: did, collection: LIVESTREAM, rkey, record, swapRecord: swapCid });
      },
    };
  };
}

function deps(matrixId: string, ch: InfoChannels): InfoDeps {
  return {
    fetch: (url, init) => fetch(url, init),
    userToken: (p, accountId) => getAccessToken(matrixId, p, accountId),
    appToken: (p) => (p === "twitch" ? twitchAppToken() : kickAppToken()),
    twitchClientId: twitchClientId(),
    repo: ch.streamplaceDid ? streamplaceRepo(ch.streamplaceDid) : async () => null,
    noteYoutubeQuota: () => youtubeQuota.note(),
    now: () => Date.now(),
  };
}

/** What the card shows when it opens: the streamer's platforms as they are now. */
export type InfoView = InfoSnapshot & { streamerSet: boolean; youtubeSpentUntil: number | null };

const NO_STREAMER: InfoView = { reads: [], youtubeUnits: 0, at: 0, streamerSet: false, youtubeSpentUntil: null };

export async function streamInfoView(refresh: boolean): Promise<InfoView> {
  const who = streamerId();
  if (!who) return NO_STREAMER;
  if (refresh || !cache || Date.now() - cache.at > READ_TTL_MS) {
    const ch = await channels();
    const { reads, youtubeUnits } = await readPlatforms(deps(who, ch), ch, await links(who));
    cache = { reads, youtubeUnits, at: Date.now() };
    return { ...cache, streamerSet: true, youtubeSpentUntil: youtubeQuota.spentUntil() };
  }
  // A cached answer cost nothing this time.
  return { ...cache, youtubeUnits: 0, streamerSet: true, youtubeSpentUntil: youtubeQuota.spentUntil() };
}

/** The card's own YouTube wiring for a recording's chapters write (recordingChaptersRoute.ts):
 *  the streamer's links and tokens, the configured channel, the spent-day latch. */
export async function youtubeChaptersContext(): Promise<ChaptersContext> {
  const who = streamerId();
  if (!who) return null;
  const ch: InfoChannels = { twitchId: null, kickSlug: null, youtubeChannelId: instanceString("platform.youtube.channelId"), streamplaceDid: null };
  return { d: deps(who, ch), channelId: ch.youtubeChannelId, links: await links(who), spentUntil: youtubeQuota.spentUntil() };
}

export type Thumbnail = { type: string; bytes: Uint8Array };

/** The plans for this form, from the card's last read; with `picked`, the ticked ones are written,
 *  each title first recorded as `by`'s (streamTitleSets.ts). */
export async function streamInfoPlan(form: StreamInfoForm, thumb: Thumbnail | null, picked: readonly string[] | null, by: string): Promise<{ plans: PlatformPlan[]; results: SendResult[] | null; youtubeSpentUntil: number | null }> {
  const who = streamerId();
  if (!who) return { plans: [], results: null, youtubeSpentUntil: null };
  const view = await streamInfoView(false);
  const ch = await channels();
  const d = deps(who, ch);
  const resolved = await resolveCategories(d, form, view.reads);
  const plans = planAll(view.reads, form, {
    now: Date.now(), resolved, youtubeSpentUntil: youtubeQuota.spentUntil(),
    thumbnail: thumb ? { type: thumb.type, size: thumb.bytes.byteLength } : null,
  });
  if (!picked) return { plans, results: null, youtubeSpentUntil: youtubeQuota.spentUntil() };
  // Before the send: a title the site sends is always someone's. Not recorded → not sent (an older
  // row with the same words could otherwise name someone else as its author).
  const titles = titlesSent(plans, picked);
  const noted = await recordTitles((sql, params) => pool.query(sql, params), by, titles).then(() => true, () => false);
  if (!noted) {
    console.warn("[stream-info] send refused: who set the title could not be recorded");
    const words = "Not sent: the site could not note who set the title. Try again in a moment.";
    return { plans, results: plans.filter((p) => picked.includes(p.key) && p.request && p.accountId).map((p) => ({ key: p.key, label: p.label, outcome: "failed" as const, words })), youtubeSpentUntil: youtubeQuota.spentUntil() };
  }
  const results = await sendPlans(d, ch, plans, picked, thumb);
  // Each send's result on `stream-info/<platform>` (deliveries.ts): a refusal in the platform's words
  // or a sign-in to renew is told on the card; a send that failed otherwise is unexplained.
  for (const r of results) {
    const outcome = r.outcome === "sent" || r.outcome === "partly" ? "ok" : r.outcome === "refused" || r.outcome === "reconnect" ? "refused" : "unexplained";
    void recordDelivery(`stream-info/${r.key}`, outcome, outcome === "ok" ? {} : { code: r.outcome });
  }
  cache = null; // the next open reads what the platforms now have
  // Outcomes only: never a title, a token or an account.
  console.info(`[stream-info] send ${results.map((r) => `${r.key}=${r.outcome}`).join(" ") || "nothing ticked"}`);
  return { plans, results, youtubeSpentUntil: youtubeQuota.spentUntil() };
}
