import { cookies, headers } from "next/headers";
import StreamView from "@/app/components/StreamView";
import { HomeLayoutSeed, homeChoicesFor } from "@/app/features/home";
import { homeLayoutFromCookies, homeCardFactsFromCookies } from "@/app/lib/homeLayoutCookie";
import { auth } from "@/auth";
import { streamApiFetch } from "@/app/lib/streamApi";
import { getChannelAvatar } from "@/app/lib/communityLive";
import { pastStream, pastStreams, peertubeOrigin } from "@/app/lib/pastStreamsServer";
import { readReplayAddress } from "@/app/lib/replayAddress";
import { getHomePayloadWithin, homeSignInPlatforms } from "@/app/lib/homeCache";
import { twitchAppToken, twitchClientId } from "@/app/lib/twitch";
import { latestChatHistory } from "@/app/api/chat/history/route";
import { CHAT_LIVE_CAP } from "@/app/lib/chatCaps";
import { manifestWithin } from "@/app/api/emotes/route";
import { emotesUsedBy } from "@/app/lib/emoteSubset";
import { getUserContext, NO_USER } from "@/app/lib/userContext";
import { instanceList, instanceString } from "@/app/lib/instanceConfigServer";
// The modules not shown, by the module rule (config/modules.mjs "ONE RULE"): the radio's tab
// follows what stream-api RUNS, so it never points at routes that answer 404, and never hides
// while stream-api still runs (and spends on) the station.
import { modulesOff } from "@/app/lib/moduleRunningServer";
import { SupportModulesOff } from "@/app/lib/support/SupportModulesOff";
import { supportFacts } from "@/app/lib/support/supportFactsServer";
import { siteName } from "@/app/lib/siteName";
import { donateTarget } from "@/app/lib/donateTarget";
import { liveSourcesSetUp } from "@/app/lib/playerSource";
import { stripeConfigured } from "@/app/lib/stripe";
import { paypalConfigured } from "@/app/lib/paypalClient";
import { platformRows } from "@/app/lib/streamPlatformsServer";
import { followerTotal, watchTitle } from "@/app/lib/watchHeader";
import { narrowHint, NARROW_COOKIE } from "@/app/lib/viewportHint";
import { NarrowHintProvider } from "@/app/lib/useNarrowViewport";
import { getStreamStatus as getPlayerStatus } from "@/app/lib/streamStatus";
import { getBadgeSnapshot } from "@/app/lib/badgeCache";
import { buildBadgesBody, badgesSeed } from "@/app/lib/badgesBody";
import { staffMatrixIds } from "@/app/lib/staff";
import { BadgesSeed } from "@/app/lib/BadgesContext";

async function getStreamStatus() {
  try {
    const res = await streamApiFetch("/stream/current", {
      next: { revalidate: 30 },
    } as RequestInit);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// Module-level caches — persist across requests in standalone mode.
// (The Twitch app token is cached in app/lib/twitch.ts, shared with /api/emotes.)
let twitchFollowerCache: { count: number; fetchedAt: number } | null = null;
let ytSubscriberCache: { count: number; fetchedAt: number } | null = null;

async function getYouTubeSubscriberCount(): Promise<number | null> {
  const apiKey    = instanceString("youtube.apiKey");
  const channelId = instanceString("platform.youtube.channelId");
  if (!apiKey || !channelId) return null;

  if (ytSubscriberCache && Date.now() - ytSubscriberCache.fetchedAt < 5 * 60 * 1000) {
    return ytSubscriberCache.count;
  }

  try {
    const r = await fetch(
      `https://www.googleapis.com/youtube/v3/channels?part=statistics&id=${channelId}&key=${apiKey}`,
      { next: { revalidate: 300 } }
    );
    if (!r.ok) return null;
    const d = await r.json();
    const count = parseInt(d.items?.[0]?.statistics?.subscriberCount ?? "", 10);
    if (isNaN(count)) return null;
    ytSubscriberCache = { count, fetchedAt: Date.now() };
    return count;
  } catch {
    return null;
  }
}

async function getTwitchInfo(isLive: boolean): Promise<{
  title: string | null;
  viewerCount: number | null;
  followerCount: number | null;
}> {
  const channel = instanceString("platform.twitch.channel");
  const token   = await twitchAppToken();
  if (!token || !channel) return { title: null, viewerCount: null, followerCount: null };

  try {
    const hdrs = { Authorization: `Bearer ${token}`, "Client-Id": twitchClientId() };

    // Fetch stream data and user ID in parallel
    const [streamRes, userRes] = await Promise.all([
      isLive
        ? fetch(`https://api.twitch.tv/helix/streams?user_login=${channel}`, {
            headers: hdrs,
            next: { revalidate: 60 },
          })
        : Promise.resolve(null),
      fetch(`https://api.twitch.tv/helix/users?login=${channel}`, {
        headers: hdrs,
        next: { revalidate: 3600 },
      }),
    ]);

    let title: string | null = null;
    let viewerCount: number | null = null;
    if (streamRes?.ok) {
      const sd = await streamRes.json();
      title       = sd.data?.[0]?.title ?? null;
      viewerCount = sd.data?.[0]?.viewer_count ?? null;
    }

    // Follower count — cached for 5 min since it changes slowly
    let followerCount: number | null = null;
    const followerFresh = twitchFollowerCache && Date.now() - twitchFollowerCache.fetchedAt < 5 * 60 * 1000;
    if (followerFresh) {
      followerCount = twitchFollowerCache!.count;
    } else if (userRes?.ok) {
      const ud = await userRes.json();
      const broadcasterId = ud.data?.[0]?.id;
      if (broadcasterId) {
        const fr = await fetch(
          `https://api.twitch.tv/helix/channels/followers?broadcaster_id=${broadcasterId}`,
          { headers: hdrs, next: { revalidate: 300 } }
        );
        if (fr.ok) {
          const fd = await fr.json();
          followerCount = fd.total ?? null;
          if (followerCount !== null) twitchFollowerCache = { count: followerCount, fetchedAt: Date.now() };
        }
      }
    }

    return { title, viewerCount, followerCount };
  } catch {
    return { title: null, viewerCount: null, followerCount: null };
  }
}

type PageProps = { searchParams: Promise<{ stream?: string | string[]; t?: string | string[] }> };

export default async function StreamPage({ searchParams }: PageProps) {
  // Each read chains off its OWN dependency instead of a staged waterfall:
  // the platform-info reads need only `status`, the signed-in reads only
  // `session`, so a signed-in load never waits for Twitch/YouTube before
  // touching the DB. One barrier at the end.
  const sessionP = auth();
  const statusP = getStreamStatus();
  const vodsP = pastStreams();
  // A past stream's address (`?stream=<id>&t=…`, replayAddress.ts): the player opens on it. A
  // stream that is not there (or a read that fails) is the page as usual.
  const replayP = searchParams.then(readReplayAddress).then(async (a) => {
    const stream = a ? await pastStream(a.streamId).catch(() => null) : null;
    return a && stream ? { stream, startAt: a.t, peertube: peertubeOrigin() } : null;
  });
  // The Home body, so the tab's first frame is the page — waited
  // on briefly: a cold cache (a Matrix read) must not hold the page.
  // With the person's Active threads order and forum and News source (task 102), from the same
  // layout cookie the page draws Home with.
  const homeP = cookies().then((c) => getHomePayloadWithin(1500, homeChoicesFor(instanceString("home.layout"), homeLayoutFromCookies((n) => c.get(n)?.value))));
  const offP = modulesOff();
  // The sign-in card's marks, known at first paint (the same two cached reads as offP).
  // A failed read is "not given" (undefined): the body's own list then gives the marks.
  const platformsP = homeSignInPlatforms().catch(() => undefined);
  // What the help desk may promise here: bounded reads, never throws.
  const supportP = supportFacts();
  // What the player shows offline (a featured streamer, the playlist): the same cached answer the
  // status poll reads, so the first paint is the poll's first answer.
  const playerP = getPlayerStatus().catch(() => null);
  // The phone shape or the computer shape, decided here so the first paint is the right one.
  const narrowP = Promise.all([cookies(), headers()]).then(([c, h]) =>
    narrowHint({ cookie: c.get(NARROW_COOKIE)?.value ?? null, chMobile: h.get("sec-ch-ua-mobile"), userAgent: h.get("user-agent") }));

  const infoP = statusP.then((status) => {
    const live = !!status?.live;
    const ytVideoId = typeof status?.ytVideoId === "string" && status.ytVideoId ? status.ytVideoId : null;
    return Promise.all([
      getTwitchInfo(live),
      // The other platforms' titles, for an install that is not live on Twitch (the Stream tab's rows).
      live ? platformRows(ytVideoId).catch(() => []) : Promise.resolve([]),
      getYouTubeSubscriberCount(),
      instanceString("youtube.apiKey") && instanceString("platform.youtube.channelId")
        ? getChannelAvatar(instanceString("platform.youtube.channelId")!, instanceString("youtube.apiKey")!)
        : Promise.resolve(null),
    ]);
  });
  const userP = sessionP.then((session) =>
    session?.user?.id
      ? getUserContext(session.user.id)
      : NO_USER
  );
  // The newest page of chat history, so the column opens with its rows in the
  // HTML (chatHistorySeed.test.ts). Chained off the user read: a mod's page
  // carries struck-out deletions, and `myVote` needs the viewer. A failure
  // here costs the seed, never the page.
  const historyP = Promise.all([sessionP, userP]).then(([session, ctx]) =>
    latestChatHistory({ me: session?.user?.id ?? null, isMod: ctx.isModerator }, CHAT_LIVE_CAP)
  ).catch(() => []);
  // The emotes those rows use, so they render as <img>s in the HTML and the
  // browser fetches them before any script runs (emoteSubset.ts). The manifest
  // is the route's own cached copy (30-min stale-while-revalidate), waited on
  // only briefly — a cold rebuild must not hold the page.
  // The badges those rows (and the viewer) wear, so they are in the HTML at their own size: a
  // badge arriving after load pushed its row's text onto a second line (task 65 follow-up).
  // A failed read costs the seed, never the page: the provider's own read still fills them in.
  const badgesP = Promise.all([sessionP, historyP, getBadgeSnapshot()])
    .then(([session, rows, snap]) => {
      const me = session?.user?.id ?? null;
      return badgesSeed(buildBadgesBody(snap, { me, staff: staffMatrixIds() }), [me, ...rows.map((m) => m.matrixId)]);
    })
    .catch(() => null);
  const emotesP = Promise.all([historyP, manifestWithin().catch(() => ({}))])
    .then(([rows, manifest]) => emotesUsedBy(rows.map((m) => m.message), manifest));

  const [session, status, vods, [twitchInfo, liveRows, ytSubscribers, ytAvatar], userCtx, messages, initialEmotes, home, off, support, cookieStore, player, narrow, badges, signInPlatforms, replay] =
    await Promise.all([sessionP, statusP, vodsP, infoP, userP, historyP, emotesP, homeP, offP, supportP, cookies(), playerP, narrowP, badgesP, platformsP, replayP]);

  const isLive = !!status?.live;
  const streamTitle = watchTitle({ live: isLive, twitchLive: twitchInfo.title, rows: liveRows, fallback: instanceString("player.fallbackTitle") ?? "" });
  // Viewer count = stream-ingest's 60s snapshots via stream-api (all four
  // platforms combined); the Twitch API count is only a fallback. This seeds
  // the render — StreamView keeps it fresh via the 30s status poll.
  const viewerCount = isLive ? status?.viewers?.total ?? twitchInfo.viewerCount : null;
  const followerCount = followerTotal([twitchInfo.followerCount, ytSubscribers]);

  const canonicalId = userCtx.canonicalId;
  const isMod = userCtx.isModerator;

  return (
    <div className="h-full">
      {/* The page's one heading — visually the stream UI is its own title, but
          the document outline needs a root. */}
      <h1 className="sr-only">{siteName()} — live stream and community chat</h1>
      <SupportModulesOff off={off} facts={support} />
      {/* Home's layout as the server draws it: the site's and this browser's own (the cookie
          homeLayoutCookie.ts keeps), so the first frame is the viewer's arrangement. */}
      <HomeLayoutSeed site={instanceString("home.layout")} mine={homeLayoutFromCookies((n) => cookieStore.get(n)?.value)} isAdmin={userCtx.is_admin} isMod={userCtx.isModerator} platforms={signInPlatforms} ownFacts={homeCardFactsFromCookies((n) => cookieStore.get(n)?.value, session?.user?.id ?? null)}>
      <NarrowHintProvider narrow={narrow}>
      <BadgesSeed initial={badges}>
      <StreamView
        isLive={isLive}
        initialPlayer={isLive || !player ? null : { community: player.community, communities: player.communities, loopVideos: player.loopVideos ?? [], lastStream: player.lastStream ?? null }}
        vods={vods}
        homeInitial={home}
        streamTitle={streamTitle}
        viewerCount={viewerCount}
        initialYtVideoId={isLive && typeof status?.ytVideoId === "string" && status.ytVideoId ? status.ytVideoId : null}
        initialLiveness={status?.liveness ?? { at: 0, platforms: {} }}
        followerCount={followerCount}
        // Contract 7: a provider on → /donate; else the streamer's https donate link; else null (no button).
        donateUrl={donateTarget({ providerOn: stripeConfigured() || paypalConfigured(), donateUrl: instanceString("site.donateUrl") })}
        subscribeUrl={instanceString("money.subscribeUrl") ?? ""}
        spChannel={instanceString("platform.streamplace.channel") ?? ""}
        ytChannelId={instanceString("platform.youtube.channelId") ?? ""}
        twitchChannel={instanceString("platform.twitch.channel") ?? ""}
        streamerName={instanceString("streamer.displayName") ?? ""}
        streamerAvatar={instanceString("streamer.picture") ?? ytAvatar ?? "/api/streamer/avatar"}
        isSignedIn={!!session?.user}
        userId={session?.user?.id ?? null}
        canonicalId={canonicalId}
        isMod={isMod}
        isAdmin={userCtx.is_admin}
        initialMessages={messages}
        initialEmotes={initialEmotes}
        offModules={off}
        embedsOff={instanceList("player.embedsOff")}
        // Only the sources this install has a channel for; none = the player says so.
        liveSetUp={liveSourcesSetUp({
          streamplaceChannel: instanceString("platform.streamplace.channel") ?? "",
          youtubeChannelId: instanceString("platform.youtube.channelId") ?? "",
          youtubeShown: !off.includes("youtube"),
          twitchChannel: instanceString("platform.twitch.channel") ?? "",
          kickSlug: instanceString("platform.kick.slug") ?? "",
        })}
        kickChannel={instanceString("platform.kick.slug") ?? ""}
        initialReplay={replay}
      />
      </BadgesSeed>
      </NarrowHintProvider>
      </HomeLayoutSeed>
    </div>
  );
}
