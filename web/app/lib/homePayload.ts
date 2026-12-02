// What GET /api/home answers with: one body for every widget on the Home tab.
// Each part comes from its own loader and each loader fails ALONE — a dead
// feed blanks one widget, never the page. Pure: the route hands in
// the real loaders, the test hands in fakes.
import type { StreamStatus } from "./streamStatus.ts";
import type { RssItem } from "./rssServer.ts";
import type { Vod } from "./vods.ts";
import type { LastStream } from "./lastStream.ts";
import type { HomeThread } from "./forumModel.ts";
import type { HomeBoards } from "./boardFaces.ts";
import type { HomeHighlight } from "./homeHighlights.ts";

export type HomeStatus = {
  live: boolean;
  viewers: number | null;
  community: { name: string; avatarUrl: string | null } | null;
  /** ms epoch of the streamer's next scheduled stream (YouTube's upcoming broadcast), present only
   *  while one is scheduled and the streamer is offline. */
  nextStart?: number;
  /** The Featured videos (the community playlist) are there to play: only while nobody is live.
   *  Absent in a body cached before the field = false. */
  playlist?: boolean;
};

/** A Home news row IS the feed item: the widget shows its
 *  picture, and a click hands the whole item to the News tab's reader. */
export type HomeNewsItem = RssItem;

export type HomePayload = {
  status: HomeStatus | null;
  lastStream: LastStream | null;
  news: HomeNewsItem[] | null;
  vods: Vod[] | null;
  /** The forums' threads with the most recent activity, from the forum reader. */
  threads: HomeThread[] | null;
  /** The Leaderboard's top fives, every face × window. */
  boards: HomeBoards | null;
  /** The chat messages pinned most recently (homeHighlights.ts) — laid over the cached body at every
   *  answer (homeCache.ts), never cached with it. Absent in a body remembered from
   *  before Highlights existed — read as none. */
  highlights?: HomeHighlight[] | null;
  /** The platforms this install is set up with (homePlatforms) — the sign-in logos. [] when the
   *  read failed: no logo is shown on a guess. */
  platforms: string[];
  generatedAt: string;
  /** What Active threads and News can be narrowed to on this install (task 102): its forums and its
   *  feeds, each by shortId (lib/homeChoices.ts) with its name. Absent in an older body = none. */
  choices?: { forums: { id: string; name: string }[]; feeds: { id: string; name: string }[] };
  /** The choices this body answers (choicesQuery: "" = the defaults), so a body remembered for
   *  other choices is never shown as the answer to these (useHomeData). */
  chosen?: string;
  /** The install's forums and feeds could not be read for this body (`choices` absent): the page
   *  asks again soon (useHomeData) and offers no Forum or Source choice meanwhile. */
  choicesUnknown?: true;
  /** The Leaderboard's settings (leaderboard.off / leaderboard.hidden), read at every answer,
   *  not cached with the body: a change shows on the next load. Absent = on, every board. */
  leaderboard?: { on: boolean; hidden: string[] };
};

export type HomeLoaders = {
  status: () => Promise<HomeStatus>;
  lastStream: () => Promise<LastStream | null>;
  news: () => Promise<HomeNewsItem[]>;
  vods: () => Promise<Vod[]>;
  threads: () => Promise<HomeThread[]>;
  boards: () => Promise<HomeBoards>;
  platforms: () => Promise<string[]>;
};

/** The platforms this install is set up with, for the Home tab's sign-in logos: the chat
 *  platforms with a channel, YouTube while its module runs with a channel, Discord while the
 *  bridge has a username template, Patreon while its webhook secret is set. Pure. */
export function homePlatforms(i: {
  chat: { twitch: boolean; kick: boolean; streamplace: boolean };
  youtube: boolean;
  discord: boolean;
  patreon: boolean;
}): string[] {
  const out = (Object.keys(i.chat) as (keyof typeof i.chat)[]).filter((k) => i.chat[k]) as string[];
  if (i.youtube) out.push("youtube");
  if (i.discord) out.push("discord");
  if (i.patreon) out.push("patreon");
  return out;
}

/** A loader's failure is that widget's `null`, never a rejection of the whole body. */
async function settle<T>(load: () => Promise<T>): Promise<T | null> {
  try {
    return await load();
  } catch {
    return null;
  }
}

export async function buildHomePayload(loaders: HomeLoaders, nowMs: number = Date.now()): Promise<HomePayload> {
  const [status, lastStream, news, vods, threads, boards, platforms] = await Promise.all([
    settle(loaders.status),
    settle(loaders.lastStream),
    settle(loaders.news),
    settle(loaders.vods),
    settle(loaders.threads),
    settle(loaders.boards),
    settle(loaders.platforms),
  ]);
  return { status, lastStream, news, vods, threads, boards, platforms: platforms ?? [], generatedAt: new Date(nowMs).toISOString() };
}

/** The status route's answer, cut down to what Home shows. */
export function statusFromStream(s: StreamStatus): HomeStatus {
  const next = s.liveness?.platforms?.youtube?.scheduledStart;
  return {
    live: s.live,
    viewers: typeof s.viewers === "number" ? s.viewers : null,
    community: s.community ? { name: s.community.display_name, avatarUrl: s.community.avatar_url ?? null } : null,
    playlist: (s.loopVideos?.length ?? 0) > 0,
    ...(!s.live && typeof next === "number" && Number.isFinite(next) ? { nextStart: next } : {}),
  };
}

/** The most rows a Home list may show (its largest size, features/home/widgetLayout.ts): the
 *  body carries this many, the widget shows its size's count. */
export const HOME_LIST_MAX = { news: 8, vods: 6, threads: 8, highlights: 8 } as const;

/** The newest headlines, `limit` of them (the News widget's largest size by default). */
export function newsFromRss(items: RssItem[], limit: number = HOME_LIST_MAX.news): HomeNewsItem[] {
  return items.slice(0, limit);
}
