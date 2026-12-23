// What Twitch says of the channel's subscribers, asked with the broadcaster's own token:
// GET /helix/subscriptions?broadcaster_id&user_id=… (dev.twitch.tv/docs/api/reference/subscriptions,
// read 2026-12-21). Only ever asked about ids that are linked here, so no stranger's row is read.
//   • tier 1000 / 2000 / 3000 → tier1 / tier2 / tier3. A Prime sub reads as 1000 with nothing to tell
//     it apart; a gifted sub counts as any other; a free trial is not a payment and does not count.
//   • An id absent from a complete, successful answer has no subscription. Anything else — an error, a
//     timeout, an answer of another shape — throws, and ends nobody.
//   • A cursor in the answer means nothing: at most 100 ids are asked about at 100 a page, so one page
//     is the whole answer. Twitch documents none for a question by user_id, and on this endpoint one
//     "even on the last page".

/** The permission the streamer's Twitch link must carry (platformOAuth.ts ownerScopes). */
export const TWITCH_SUBS_SCOPE = "channel:read:subscriptions";

/** Twitch takes at most 100 user ids in one question. */
export const TWITCH_IDS_PER_READ = 100;

const LEVEL: Record<string, string> = { "1000": "tier1", "2000": "tier2", "3000": "tier3" };

/** The level each of `ids` is subscribed at; an id not in the map has no paid subscription. */
export async function readTwitchSubs(ids: readonly string[], cap: { token: string; actorPlatformId: string }, clientId: string, fetchImpl: typeof fetch = fetch): Promise<Map<string, string>> {
  if (ids.length > TWITCH_IDS_PER_READ) throw new Error("too many Twitch ids");
  const url = new URL("https://api.twitch.tv/helix/subscriptions");
  url.searchParams.set("broadcaster_id", cap.actorPlatformId);
  // The page size: its default is 20, and an answer cut short would read as "not subscribed".
  url.searchParams.set("first", String(TWITCH_IDS_PER_READ));
  for (const id of ids) url.searchParams.append("user_id", id);
  const res = await fetchImpl(url.href, {
    headers: { Authorization: `Bearer ${cap.token}`, "Client-Id": clientId }, signal: AbortSignal.timeout(10_000), cache: "no-store",
  });
  if (!res.ok) throw new Error(`Twitch answered ${res.status} (subscriptions)`);
  const body = (await res.json()) as { data?: unknown } | null;
  if (!body || !Array.isArray(body.data)) throw new Error("unreadable Twitch subscriber list");
  const asked = new Set(ids);
  const out = new Map<string, string>();
  for (const row of body.data as { user_id?: unknown; tier?: unknown; is_free_trial?: unknown }[]) {
    const id = String(row?.user_id ?? "");
    if (!asked.has(id) || row.is_free_trial === true) continue;
    const level = LEVEL[String(row.tier)];
    if (!level) throw new Error("unknown Twitch subscription tier");
    out.set(id, level);
  }
  return out;
}
