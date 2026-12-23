// The one 60s single-flight build of the Home body, shared by
// GET /api/home and the server render of `/`: a page full of visitors is one
// build a minute, and the first body ships inside the HTML. Each loader fails
// alone (homePayload.ts). The status loader refuses an answer the status cache
// itself would not remember (a stream-api blip reads as "nobody is live"
// there, softly, for the player's sake) — Home would print it as fact, so it
// becomes the widget's "couldn't load" instead, and a body carrying that is
// not remembered for 60s either. Server-only (the DB pool, the forum reader);
// homeCache.test.ts pins the wiring by source scan.
import pool from "@/lib/db";
import { createTtlCache } from "@/app/lib/ttlCache";
import { getStreamStatus, streamStatusFresh } from "@/app/lib/streamStatus";
import { kickRefresh, listItems, listFeeds } from "@/app/lib/rssServer";
import { pastStreams } from "@/app/lib/pastStreamsServer";
import { getLastStream } from "@/app/lib/lastStream";
import { buildHomePayload, statusFromStream, newsFromRss, homePlatforms, HOME_LIST_MAX, type HomePayload } from "@/app/lib/homePayload";
import { getHomeHighlights } from "@/app/lib/homeHighlightsServer";
import { chatPlatformsSetUp } from "@/app/lib/streamPlatformsServer";
import { instanceString, instanceBool, instanceList } from "@/app/lib/instanceConfigServer";
import { modulesOff, servingSnapshot } from "@/app/lib/moduleRunningServer";
import { forumReader, type ReaderPost } from "@/app/lib/forumReader";
import { topThreads, type HomeThread } from "@/app/lib/forumModel";
import { applyJoins } from "@/app/lib/forumJoins";
import { getBoards } from "@/app/lib/boards";
import { boardsWarm } from "@/app/lib/boardFaces";
import { homeBodyCache } from "@/app/lib/homeBodyCache";
import { shortId, choicesAnswer, DEFAULT_CHOICES, type HomeChoices } from "@/app/lib/homeChoices";

/** The sign-in logos: what this install is set up with. Patreon's webhook secret is stream-api's
 *  (never sent to web), so its "set" is read from stream-api's /config snapshot. Also read by the
 *  page itself (two cached reads it already makes), so the sign-in card's first frame knows its
 *  marks and never grows when the body lands. */
export async function homeSignInPlatforms(): Promise<string[]> {
  const [off, snap] = await Promise.all([modulesOff(), servingSnapshot()]);
  return homePlatforms({
    chat: chatPlatformsSetUp(),
    youtube: !off.includes("youtube") && !!instanceString("platform.youtube.channelId"),
    discord: !!instanceString("discordBridge.usernameTemplate"),
    patreon: snap?.self?.["patreon.webhookSecret"]?.display != null,
  });
}

/** A reader post as Active threads reads it: no votes or pins (not shown there), its picture routed
 *  through the media proxy as the Forums tab's is (forumJoins.ts applyJoins). */
const NO_JOINS = { scores: new Map<string, number>(), myVotes: new Map<string, -1 | 1>(), pins: new Set<string>() };
const homePost = (p: ReaderPost) => applyJoins(p, NO_JOINS);

/** What Active threads and News can be narrowed to (task 102): this install's forums and feeds,
 *  each by its short id. Cached apart from the body (homeBodyCache.ts): a failed read is tried
 *  again after a short wait and never makes the body uncacheable. */
async function loadChoices(): Promise<NonNullable<HomePayload["choices"]>> {
  const [rooms, feeds] = await Promise.all([forumReader.rooms(), listFeeds()]);
  return {
    forums: rooms.map((r) => ({ id: shortId(r.roomId), name: r.name })),
    feeds: feeds.map((f) => ({ id: shortId(String(f.id)), name: f.title })),
  };
}

const cache = homeBodyCache<HomePayload, NonNullable<HomePayload["choices"]>>({ choices: loadChoices, none: { forums: [], feeds: [] }, body: async () => {
  const data = await buildHomePayload({
    status: () => getStreamStatus().then((s) => {
      if (!streamStatusFresh()) throw new Error("status not fresh");
      return statusFromStream(s);
    }),
    lastStream: () => getLastStream(pool),
    // Each list carries its widget's LARGEST size (HOME_LIST_MAX); the widget shows its own count.
    news: () => { kickRefresh(); return listItems({ limit: HOME_LIST_MAX.news }).then((items) => newsFromRss(items, HOME_LIST_MAX.news)); },
    vods: () => pastStreams().then((v) => v.slice(0, HOME_LIST_MAX.vods)),
    // The Leaderboard: boards.ts keeps its own per-window caches,
    // so a slow all-time board never holds this body — settle() blanks the
    // widget alone if it fails.
    boards: () => getBoards(),
    // The sign-in logos: what this install is set up with. Patreon's webhook secret is
    // stream-api's (never sent to web), so its "set" is read from stream-api's /config snapshot.
    platforms: homeSignInPlatforms,
    // The forums' most recently active threads, through the same reader (and the same
    // 60s per-room cache) the Forums tab reads; votes are not shown here.
    threads: () => forumReader.rooms()
      .then((rooms) => Promise.all(rooms.map((r) => forumReader.posts(r.roomId))))
      .then((lists) => topThreads(lists.flat().map(homePost), HOME_LIST_MAX.threads)),
  });
  // Not remembered while the boards are still warming either (a deploy, an
  // expired hourly window): the next build a moment later has them.
  return { data, cacheable: data.status !== null && boardsWarm(data.boards) };
} });

// A person's own order or forum for Active threads, or feed for News (task 102): answered from
// their own 60 s caches, keyed only by values this install has (choicesKnown: an unknown forum or
// feed is the default and never makes a key) — at most 3 × (forums + 1) thread lists and one news
// list per feed, each the card's largest size. The default order is the shared body's own list.
type ListCache<T> = ReturnType<typeof createTtlCache<T>>;
// While the install's forums and feeds are unknown (their read failed: held 10 s), a choice is kept
// as the person saved it and answered only from a list already made for it (never a new key from a
// value nobody checked); else that card's "couldn't load" — never every forum's threads under it.
const already = <T,>(m: Map<string, ListCache<T>>, key: string, known: boolean, make: () => Promise<T>): Promise<T> | null =>
  known || m.has(key) ? make() : null;
const threadLists = new Map<string, ListCache<HomeThread[]>>();
const newsLists = new Map<string, ListCache<HomePayload["news"]>>();
function threadsFor(c: HomeChoices): Promise<HomeThread[]> {
  const key = `${c.sort}:${c.forum}`;
  let one = threadLists.get(key);
  if (!one) {
    one = createTtlCache<HomeThread[]>({ ttlMs: 60_000, load: async () => {
      const rooms = (await forumReader.rooms()).filter((r) => c.forum === "all" || shortId(r.roomId) === c.forum);
      const lists = await Promise.all(rooms.map((r) => forumReader.posts(r.roomId)));
      const data = topThreads(lists.flat().map(homePost), HOME_LIST_MAX.threads, c.sort);
      return { data, cacheable: true };
    } });
    threadLists.set(key, one);
  }
  return one.get();
}
function newsFor(source: string): Promise<HomePayload["news"]> {
  let one = newsLists.get(source);
  if (!one) {
    one = createTtlCache<HomePayload["news"]>({ ttlMs: 60_000, load: async () => {
      const feed = (await listFeeds()).find((f) => shortId(String(f.id)) === source);
      // A strict read: a failure rejects (not remembered, the card's "couldn't load"); a silent
      // feed's empty answer is remembered like any other (second review, finding 4).
      const items = feed ? await listItems({ limit: HOME_LIST_MAX.news, feedId: feed.id, strict: true }) : [];
      return { data: newsFromRss(items, HOME_LIST_MAX.news), cacheable: true };
    } });
    newsLists.set(source, one);
  }
  return one.get();
}

/** The shared body with a person's choices laid over it: their threads and news lists when they
 *  are not the defaults (each list fails alone: the card's "couldn't load", never the page's). */
async function withChoices(p: HomePayload, asked: HomeChoices): Promise<HomePayload> {
  const { c, chosen, known } = choicesAnswer(asked, p.choices);
  if (!chosen) return { ...p, chosen };
  const [threads, news] = await Promise.all([
    c.sort !== "a" || c.forum !== "all" ? (already(threadLists, `${c.sort}:${c.forum}`, known, () => threadsFor(c))?.catch(() => null) ?? null) : p.threads,
    c.source !== "all" ? (already(newsLists, c.source, known, () => newsFor(c.source))?.catch(() => null) ?? null) : p.news,
  ]);
  return { ...p, threads, news, chosen };
}

/** The body, fresh within 60s — one build shared by everyone asking — with the Leaderboard's
 *  settings as they are now, and the Highlights as they are now (their own short read, dropped by
 *  every take-down in web — homeHighlightsServer.ts): a line taken down never rides a cached body.
 *  A failed Highlights read is that card's null, never the page's. */
export function getHomePayload(asked: HomeChoices = DEFAULT_CHOICES): Promise<HomePayload> {
  // `choicesOk` false (the forums / feeds read failed): no `choices` (the page then offers no Forum
  // or Source choice rather than a wrong one) and `choicesUnknown`, so the page asks again soon.
  return Promise.all([cache.get().then((r) => withChoices(r.choicesOk ? { ...r.body, choices: r.choices } : { ...r.body, choices: undefined, choicesUnknown: true }, asked)), getHomeHighlights().catch(() => null)])
    .then(([p, highlights]) => ({ ...p, highlights, leaderboard: { on: !instanceBool("leaderboard.off"), hidden: instanceList("leaderboard.hidden") } }));
}

/** The body if it arrives within `ms`, else null: the page render must never
 *  wait on a cold cache (a Matrix read can take longer than the whole page).
 *  Never rejects — a failure costs the head start, not the page. */
export function getHomePayloadWithin(ms: number, asked: HomeChoices = DEFAULT_CHOICES): Promise<HomePayload | null> {
  return Promise.race([
    getHomePayload(asked).catch(() => null),
    new Promise<null>((resolve) => { setTimeout(() => resolve(null), ms); }),
  ]);
}
