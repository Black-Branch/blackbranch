// The plain forum model both adapters feed the presentation with:
// the Matrix pane's ForumView builds it from live MatrixEvents, the Forums tab
// gets it from /api/forum/*. Pure; no SDK, no React.
//
// `.ts` relative import: node --test loads this module (dockState.ts says why).
import type { PostSort } from "./matrixForum.ts";
import type { ReactionAgg } from "./matrixReactions.ts";

export type ForumRoomInfo = { roomId: string; name: string };

export type ForumPostView = {
  roomId: string;
  roomName: string;
  id: string;
  sender: string;
  senderName: string;
  /** mxc:// of the author's avatar, or null. */
  senderAvatar: string | null;
  title: string;
  preview: string;
  body: string;
  /** The org.matrix.custom.html formatted_body, or null. */
  formatted: string | null;
  tags: string[];
  /** An http URL (already proxied), or null when the post has no image. */
  thumbnail: string | null;
  replyCount: number;
  lastTs: number;
  postedTs: number;
  score: number;
  myVote: -1 | 1 | null;
  pinned: boolean;
  /** The post was deleted but has comments: it keeps its place as "[removed]" (Reddit's and
   *  Discord's rule) with no words, author or actions. */
  removed: boolean;
};

/** What a post or a comment carries for the room's row parts (messageRowParts.tsx). Rendered through
 *  the same sanitizer as a community row: this is hostile input from any signed-in account. */
export type ForumMessageParts = {
  /** The content to show (the newest edit's m.new_content when edited), cut to the keys a row reads. */
  content: Record<string, unknown>;
  /** The "(edited)" mark. The words an edit replaced are never carried in this public model. */
  edited: boolean;
  /** Counts and emoji; `mine` is the viewer's own reaction event's id; `senders` always empty here —
   *  who reacted is not part of this public model. */
  reactions: ReactionAgg[];
  /** The pictures and files that belong to this message (forumAttachments.ts): its author's media
   *  events in the thread that answer it with a real m.in_reply_to. Each is its own event, so one can
   *  be deleted alone. */
  attachments: ForumAttachment[];
};

export type ForumAttachment = { id: string; content: Record<string, unknown> };

export type ForumReplyView = ForumMessageParts & {
  id: string;
  sender: string;
  senderName: string;
  senderAvatar: string | null;
  body: string;
  formatted: string | null;
  ts: number;
  /** The comment this one answers (m.in_reply_to inside the thread — never the thread's fallback). */
  replyTo: string | null;
  score: number;
  myVote: -1 | 1 | null;
};

export type ForumThreadView = {
  /** `description`: the post's words in full, without its title and #tags (matrixForum.ts). */
  root: ForumPostView & ForumMessageParts & { description: string };
  replies: ForumReplyView[];
  /** The viewer may delete other people's posts and comments here (their power ≥ the room's redact
   *  level). The homeserver decides in the end; this decides only what the menu offers. */
  canModerate: boolean;
};

/** The comment a reply answers: what the quote line and the reply's fallback need. */
export type ForumReplyTarget = { eventId: string; sender: string; senderName: string; body: string };

/** What a signed-in viewer asked the booted client to do (ForumActionHost). */
export type ForumAction =
  | { kind: "post"; roomId: string; roomName: string }
  | { kind: "reply"; roomId: string; rootId: string; latestId: string; rootSenderName: string; replyTo?: ForumReplyTarget }
  | { kind: "editPost"; roomId: string; eventId: string; title: string; body: string; tags: string[];
      /** The post's content as shown (an image post keeps its picture through the edit). */
      original: Record<string, unknown> }
  | { kind: "editComment"; roomId: string; eventId: string; body: string;
      /** The comment as shown: a picture keeps its file through the edit (buildEditContent). */
      original: Record<string, unknown> }
  | { kind: "react"; roomId: string; eventId: string; key: string; mxc?: string }
  | { kind: "unreact"; roomId: string; reactionId: string }
  | { kind: "delete"; roomId: string; eventId: string; attachmentIds: string[] };

/** One row of Home's Active-threads widget. */
export type HomeThread = { roomId: string; roomName: string; eventId: string; title: string; replyCount: number; lastTs: number;
  /** The opening post's picture through the media proxy (the post's `thumbnail`: the same address the
   *  Forums tab shows, which the proxy answers or refuses for each viewer), or none. */
  picture?: string | null };

/** new: newest post first · top: score, ties by activity · active: newest activity first. */
export function sortPostViews(posts: readonly ForumPostView[], sort: PostSort): ForumPostView[] {
  const out = [...posts];
  if (sort === "new") out.sort((a, b) => b.postedTs - a.postedTs);
  else if (sort === "top") out.sort((a, b) => b.score - a.score || b.lastTs - a.lastTs);
  else out.sort((a, b) => b.lastTs - a.lastTs);
  return out;
}

/** The list while its reader is scrolled down: the order they were reading (`frozen`, post ids)
 *  with every post's numbers and words kept current, no post added or moved — a new one, or one a
 *  comment would move up, waits behind the "new activity" pill (`waiting`). A post that is gone
 *  goes (nothing can hold its place). `frozen` null: not held, the live order. */
export function heldOrder(live: readonly ForumPostView[], frozen: readonly string[] | null): { posts: ForumPostView[]; waiting: number } {
  if (!frozen) return { posts: [...live], waiting: 0 };
  const byId = new Map(live.map((p) => [p.id, p]));
  const posts = frozen.map((id) => byId.get(id)).filter((p): p is ForumPostView => !!p);
  const kept = new Set(frozen);
  const fresh = live.filter((p) => !kept.has(p.id)).length;
  const liveKept = live.filter((x) => kept.has(x.id));
  const moved = posts.some((p, i) => liveKept[i]?.id !== p.id);
  return { posts, waiting: fresh + (moved ? 1 : 0) };
}

/** Pinned posts float to the top, each half keeping its order. */
export function pinnedFirst(posts: readonly ForumPostView[]): ForumPostView[] {
  return [...posts.filter((p) => p.pinned), ...posts.filter((p) => !p.pinned)];
}

/** The widget's rows: most recent activity first (the newest reply, or the post itself when it has
 *  none), capped — the Forums tab's "active" order. Replied threads used to go first, which parked a
 *  new post under weeks-old threads (#237: Home should default to most recent activity). */
export function topThreads(posts: readonly ForumPostView[], limit: number, sort: "a" | "n" | "r" = "a"): HomeThread[] {
  // Home's Active threads (task 102): latest activity (the default), newest, or most replies (ties:
  // the latest activity first).
  const sorted = sort === "r"
    ? [...posts].sort((a, b) => b.replyCount - a.replyCount || b.lastTs - a.lastTs)
    : sortPostViews(posts, sort === "n" ? "new" : "active");
  return sorted.slice(0, limit).map((p) => ({
    roomId: p.roomId, roomName: p.roomName, eventId: p.id, title: p.title, replyCount: p.replyCount, lastTs: p.lastTs,
    picture: p.removed ? null : p.thumbnail,
  }));
}
