"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import nextDynamic from "next/dynamic";
import { useMatrixIdentity } from "@/app/lib/MatrixClientContext";
import { useBadges } from "@/app/lib/BadgesContext";
import { useUserColors } from "@/app/lib/useUserColors";
import { useContainerWidth } from "@/app/lib/useContainerWidth";
import { lsGet, lsSet } from "@/app/lib/safeLocalStorage";
import { postJson, postJsonOrThrow } from "@/app/lib/http";
import type { PostSort } from "@/app/lib/matrixForum";
import type { ForumAction, ForumPostView, ForumReplyView } from "@/app/lib/forumModel";
import type { ThreadRef } from "@/app/lib/forumLinks";
import type { ForumViewer } from "@/app/lib/forumPermissions";
import type { ForumActs } from "@/app/components/forum/ForumMessage";
import { useEmotes } from "@/app/lib/useEmotes";
import { attachmentCaption } from "@/app/lib/mediaInfo";
import { useForumPosts } from "./useForumPosts";
import { useForumThread } from "./useForumThread";
import { useForumLive } from "./useForumLive";
import { ForumsView } from "./ForumsView";

// The registry tab's content: the server adapter. Reading is public
// and never boots the Matrix client; a signed-in viewer's New Post / Reply
// mounts ForumActionHost, which does. The community feature (and with it
// matrix-js-sdk) loads only then — the tab's own static graph never reaches
// the SDK (matrixSdkGraph.test.ts).
const ForumActionHost = nextDynamic(
  () => import("@/app/features/community").then((m) => m.ForumActionHost),
  { ssr: false },
);
const WIDE_PX = 720;
const TIGHT_PX = 560;
/** The pane's shape for its own width (0 = not measured yet): what the tab keeps in state. */
const paneFit = (w: number): "wide" | "tight" | "mid" => (w >= WIDE_PX ? "wide" : w > 0 && w < TIGHT_PX ? "tight" : "mid");
const SORTS: PostSort[] = ["active", "new", "top"];

export function ForumsTab({ active, signedIn, openThread, onThreadConsumed }: {
  /** The host's "this pane is on screen" — polling runs only then. */
  active: boolean;
  signedIn: boolean;
  /** A thread deep link the host claimed (bb:open-forum-thread); consumed once. */
  openThread: ThreadRef | null;
  onThreadConsumed: () => void;
}) {
  const { matrixId } = useMatrixIdentity();
  const { isAdmin } = useBadges();
  const userColors = useUserColors();
  const emotes = useEmotes();
  const [paneRef, fit] = useContainerWidth(paneFit);
  const wide = fit === "wide";
  const tight = fit === "tight";
  const [room, setRoomState] = useState<string>(() => lsGet("forums_room") || "all");
  const [sort, setSortState] = useState<PostSort>(() => {
    const s = lsGet("mx-forum-sort") as PostSort | null;
    return s && SORTS.includes(s) ? s : "active";
  });
  const [query, setQuery] = useState("");
  const [thread, setThread] = useState<ThreadRef | null>(null);
  const [action, setAction] = useState<ForumAction | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const posts = useForumPosts(active, room);
  const th = useForumThread(thread);
  const setRoom = (r: string) => { setRoomState(r); lsSet("forums_room", r); setHint(null); };
  const setSort = (s: PostSort) => { setSortState(s); lsSet("mx-forum-sort", s); };
  // A stored room that no longer exists → All (render-time state adjust, no
  // effect, no storage write — the next explicit choice overwrites the key).
  if (posts.data && room !== "all" && !posts.data.rooms.some((r) => r.roomId === room)) setRoomState("all");

  // The deep link: consume once, microtask-deferred (ForumView's
  // initialPost pattern keeps the setters out of the synchronous effect pass).
  useEffect(() => {
    if (!openThread) return;
    Promise.resolve().then(() => {
      setThread(openThread);
      setRoomState(openThread.roomId);
      onThreadConsumed();
    });
  }, [openThread, onThreadConsumed]);

  // The hooks hand back fresh objects each render; the action host's callback
  // reads the latest refreshers through a ref.
  const refreshRef = useRef<() => void>(() => {});
  useEffect(() => { refreshRef.current = () => { posts.refresh(); th.refresh(); }; });

  const onVote = (p: ForumPostView, dir: -1 | 1) => {
    if (!signedIn) { setHint("Sign in to vote"); return; }
    const cur = p.myVote ?? 0;
    const next = cur === dir ? 0 : dir;
    posts.patch(p.id, (x) => ({ ...x, score: x.score - cur + next, myVote: next === 0 ? null : next }));
    postJsonOrThrow<{ score: number; myVote: number | null }>("/api/forum/vote", { roomId: p.roomId, eventId: p.id, vote: next })
      .then((d) => posts.patch(p.id, (x) => ({ ...x, score: Number(d.score), myVote: d.myVote === 1 || d.myVote === -1 ? d.myVote : null })))
      // A refused vote is SAID — a lit arrow that quietly unlights reads as a
      // broken site. The list refreshes to the server's truth.
      .catch(() => { setHint("Couldn't vote right now."); posts.refresh(); });
  };
  const onTogglePin = (p: ForumPostView) => {
    postJsonOrThrow("/api/forum/pins", { roomId: p.roomId, eventId: p.id, pinned: !p.pinned })
      .then(() => posts.refresh())
      .catch(() => posts.refresh());
  };
  // A comment's vote: the same route and tally as a post's (site.forum_votes), optimistic, the
  // server's answer reconciling it.
  const patchReply = (id: string, fn: (r: ForumReplyView) => ForumReplyView) =>
    th.patch((t) => ({ ...t, replies: t.replies.map((r) => (r.id === id ? fn(r) : r)) }));
  const viewer: ForumViewer = { matrixId: signedIn ? matrixId : null, canModerate: !!th.thread?.canModerate };
  const needSignIn = (what: string) => { setHint(`Sign in to ${what}`); };
  const roomOf = thread?.roomId ?? "";
  const acts: ForumActs = {
    react: (m, key, extra) => {
      if (!signedIn) return needSignIn("react");
      setAction({ kind: "react", roomId: roomOf, eventId: m.id, key, mxc: extra?.mxc });
    },
    unreact: (_m, reactionId) => {
      if (!signedIn) return needSignIn("react");
      setAction({ kind: "unreact", roomId: roomOf, reactionId });
    },
    reply: (m) => {
      if (!signedIn) return needSignIn("reply");
      if (!thread || !th.thread || m.id === thread.eventId) { onReply(); return; }
      const last = th.thread.replies[th.thread.replies.length - 1];
      setAction({
        kind: "reply", roomId: thread.roomId, rootId: thread.eventId, latestId: last?.id ?? thread.eventId,
        rootSenderName: th.thread.root.senderName,
        replyTo: { eventId: m.id, sender: m.sender, senderName: m.senderName, body: typeof m.content.body === "string" ? m.content.body : "" },
      });
    },
    edit: (m) => {
      if (!th.thread) return;
      if (m.id === th.thread.root.id) {
        const r = th.thread.root;
        setAction({ kind: "editPost", roomId: roomOf, eventId: r.id, title: r.title, body: r.description, tags: r.tags, original: r.content });
      } else {
        // A picture: its caption, never its file name (the edit keeps the file).
        const c = m.content;
        const isFile = typeof c.url === "string";
        const words = isFile ? (attachmentCaption(c.body, c.filename) ?? "") : typeof c.body === "string" ? c.body : "";
        setAction({ kind: "editComment", roomId: roomOf, eventId: m.id, body: words, original: c });
      }
    },
    remove: (m) => setAction({ kind: "delete", roomId: roomOf, eventId: m.id, attachmentIds: m.attachments.map((a) => a.id) }),
    vote: (m, dir) => {
      if (!signedIn) return needSignIn("vote");
      if (th.thread && m.id === th.thread.root.id) {
        const p = posts.data?.posts.find((x) => x.id === m.id) ?? { ...th.thread.root };
        onVote(p, dir);
        th.patch((t) => {
          const cur = t.root.myVote ?? 0;
          const next = cur === dir ? 0 : dir;
          return { ...t, root: { ...t.root, score: t.root.score - cur + next, myVote: next === 0 ? null : next } };
        });
        return;
      }
      const cur = m.myVote ?? 0;
      const next = cur === dir ? 0 : dir;
      patchReply(m.id, (x) => ({ ...x, score: x.score - cur + next, myVote: next === 0 ? null : next }));
      postJsonOrThrow<{ score: number; myVote: number | null }>("/api/forum/vote", { roomId: roomOf, eventId: m.id, vote: next })
        .then((d) => patchReply(m.id, (x) => ({ ...x, score: Number(d.score), myVote: d.myVote === 1 || d.myVote === -1 ? d.myVote : null })))
        .catch(() => { setHint("Couldn't vote right now."); th.refresh(); });
    },
  };
  // The live word: a change in a room this tab shows → read it again (the list and the open post).
  useForumLive(active, (changed) => {
    if (changed === null || room === "all" || changed === room) posts.refresh();
    if (thread && (changed === null || changed === thread.roomId)) th.refresh();
  });

  const onNewPost = () => {
    if (!signedIn) { setHint("Sign in to post"); return; }
    const target = room !== "all" ? posts.data?.rooms.find((r) => r.roomId === room) : posts.data?.rooms[0];
    if (target) setAction({ kind: "post", roomId: target.roomId, roomName: target.name });
  };
  const onReply = () => {
    if (!thread || !th.thread) return;
    const last = th.thread.replies[th.thread.replies.length - 1];
    setAction({ kind: "reply", roomId: thread.roomId, rootId: thread.eventId, latestId: last?.id ?? thread.eventId, rootSenderName: th.thread.root.senderName });
  };
  const onDone = useCallback((roomId: string) => {
    setAction(null);
    // Drop the reader's snapshot so the viewer's own post shows, then refetch.
    postJson("/api/forum/refresh", { roomId }).catch(() => {}).then(() => { refreshRef.current(); });
  }, []);

  const composer: ReactNode = !thread ? null : !signedIn
    ? <a href="/auth/signin" className="inline-flex items-center min-h-6 text-sm text-accent hover:underline">{hint?.startsWith("Sign in") ? hint : "Sign in to reply"}</a>
    : (
      <button type="button" onClick={onReply} className="w-full text-left rounded-lg bg-surface-1 border border-edge px-3 py-2 text-secondary hover:text-strong">
        Reply…
      </button>
    );

  return (
    // `.mx-scope`: the Community's scope (globals.css) — the forum's posts are sized as the rooms' are:
    // the chat size on a computer, Settings › On a phone › Community text (16px by default) under
    // 608px, never × Text › Pages (that factor sizes only the tab's own controls, as a page's).
    <div ref={paneRef} className="h-full min-h-0 mx-scope page-text-scope">
      <ForumsView
        rooms={posts.data?.rooms ?? null}
        posts={posts.data?.posts ?? null}
        loading={posts.loading}
        error={posts.error}
        unavailable={posts.unavailable}
        room={room}
        onRoom={setRoom}
        sort={sort}
        onSort={setSort}
        query={query}
        onQuery={setQuery}
        thread={th.thread}
        threadOpen={thread !== null}
        threadLoading={th.loading}
        threadError={th.error}
        threadGone={th.gone}
        onCloseThread={() => setThread(null)}
        wide={wide}
        tight={tight}
        signedIn={signedIn}
        myUserId={matrixId}
        isAdmin={isAdmin}
        userColors={userColors}
        emotes={emotes}
        viewer={viewer}
        acts={acts}
        hint={hint}
        composer={composer}
        onOpen={(p) => { setHint(null); setThread({ roomId: p.roomId, eventId: p.id }); }}
        onTogglePin={onTogglePin}
        onVote={onVote}
        onNewPost={onNewPost}
        onRetry={posts.refresh}
      />
      {action && (
        <ForumActionHost action={action} onDone={() => onDone(action.roomId)} onClose={() => setAction(null)} />
      )}
    </div>
  );
}
