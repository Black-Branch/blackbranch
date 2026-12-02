// Per-request Postgres join for the forum routes: vote scores, the caller's own
// votes and admin pins for a set of rooms. The Matrix side is cached 60s in
// forumReader; this side is per request, so a vote shows the moment it lands
// and one viewer's votes never reach another's cache.
//
// `.ts` relative imports: node --test loads this module (dockState.ts says why).
import { mxcToHttp } from "./matrixMedia.ts";
import type { PowerLevels, ReaderPost, ReaderThread } from "./forumReader.ts";
import type { ForumPostView, ForumThreadView } from "./forumModel.ts";
import { aggregateReactionInputs } from "./matrixReactions.ts";

type Pool = { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
export type ForumJoins = { scores: Map<string, number>; myVotes: Map<string, -1 | 1>; pins: Set<string> };

export async function loadForumJoins(pool: Pool, roomIds: readonly string[], myId: string | null): Promise<ForumJoins> {
  const joins: ForumJoins = { scores: new Map(), myVotes: new Map(), pins: new Set() };
  if (roomIds.length === 0) return joins;
  try {
    const ids = [...roomIds];
    const [scores, pins, mine] = await Promise.all([
      pool.query(`SELECT event_id, COALESCE(SUM(vote), 0)::int AS score FROM site.forum_votes WHERE room_id = ANY($1) GROUP BY event_id`, [ids]),
      pool.query(`SELECT event_id FROM site.forum_pins WHERE room_id = ANY($1)`, [ids]),
      myId
        ? pool.query(`SELECT event_id, vote FROM site.forum_votes WHERE room_id = ANY($1) AND voter_matrix_id = $2`, [ids, myId])
        : Promise.resolve({ rows: [] as unknown[] }),
    ]);
    for (const r of scores.rows as { event_id: string; score: number }[]) joins.scores.set(r.event_id, Number(r.score));
    for (const r of pins.rows as { event_id: string }[]) joins.pins.add(r.event_id);
    for (const r of mine.rows as { event_id: string; vote: number }[]) {
      if (r.vote === 1 || r.vote === -1) joins.myVotes.set(r.event_id, r.vote);
    }
  } catch { /* empty joins: the list still renders */ }
  return joins;
}

/** Whether the room's power levels let `userId` delete other people's messages (a signed-out reader,
 *  or unreadable power levels: never).
 *  @test-only exported so the permission tests run the rule; applyThreadJoins calls it in-file. */
export function mayModerate(power: PowerLevels | null, userId: string | null): boolean {
  if (!power || !userId) return false;
  const mine = power.users[userId] ?? power.usersDefault;
  return mine >= power.redact;
}

/** A reader thread for one viewer: votes on the post AND each comment from the one tally
 *  (site.forum_votes), reactions aggregated with their own reaction ids as `mine`, and whether the
 *  room's power levels let them delete other people's messages. */
export function applyThreadJoins(t: ReaderThread, joins: ForumJoins, myId: string | null): ForumThreadView {
  // Counts and the emoji, never WHO reacted (the lead's call, k may reverse): the viewer's own reaction
  // id only, so they can take it back. Who reacted is the Community's, through a person's own session.
  const counted = aggregateReactionInputs(t.reactions, myId);
  const reactions = new Map([...counted].map(([id, list]) => [id, list.map((r) => ({ ...r, senders: [] as string[] }))]));
  const { reactions: _raw, power, ...rest } = t;
  void _raw;
  return {
    ...rest,
    root: { ...applyJoins(t.root, joins), description: t.root.description, content: t.root.content, edited: t.root.edited, attachments: t.root.attachments, reactions: reactions.get(t.root.id) ?? [] },
    replies: t.replies.map((r) => ({
      ...r,
      reactions: reactions.get(r.id) ?? [],
      score: joins.scores.get(r.id) ?? 0,
      myVote: joins.myVotes.get(r.id) ?? null,
    })),
    canModerate: mayModerate(power, myId),
  };
}

/** A reader post plus this viewer's joins, with the thumbnail routed through the media proxy. */
export function applyJoins(post: ReaderPost, joins: ForumJoins): ForumPostView {
  const { thumbnailMxc, ...rest } = post;
  return {
    ...rest,
    thumbnail: mxcToHttp(thumbnailMxc, 256),
    score: joins.scores.get(post.id) ?? 0,
    myVote: joins.myVotes.get(post.id) ?? null,
    pinned: joins.pins.has(post.id),
  };
}
