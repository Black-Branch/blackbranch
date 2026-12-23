"use client";

import { useMemo, type ReactNode } from "react";
import type { EmoteMap } from "@/app/lib/useEmotes";
import type { ForumReplyView, ForumThreadView } from "@/app/lib/forumModel";
import type { ForumViewer } from "@/app/lib/forumPermissions";
import { ForumAuthor, ForumMessage, quoteFor, type ForumActs, type ForumMsg } from "./ForumMessage";
import { Card } from "@/app/components/chrome";

// The thread the Forums tab shows, from the server model: the post in full and its comments, each
// drawn with the community row's parts (ForumMessage) — pictures, emotes, reactions, a reply's
// quote line, the "(edited)" mark, votes — and the composer slot the host fills (the reply box
// after the client boots, a "Sign in to reply" line, or nothing). The Matrix pane keeps its live
// ThreadPanel. Comments stay one flat list in time order; a reply to a comment shows whom it
// answers as the room's quote line (Discord's forum shape), not by nesting.

const NO_ACTS: ForumActs = { react: () => {}, unreact: () => {}, edit: () => {}, remove: () => {}, vote: () => {} };

export function ThreadView({
  thread,
  loading,
  error,
  gone = false,
  onBack,
  onClose,
  composer,
  userColors,
  emotes = {},
  viewer = { matrixId: null, canModerate: false },
  acts = NO_ACTS,
}: {
  thread: ForumThreadView | null;
  loading: boolean;
  error: boolean;
  /** The post was removed and nothing of it is left to show. */
  gone?: boolean;
  /** Drill-in (phone): a ← back to the list. */
  onBack?: () => void;
  /** Side by side (desktop): a ✕ that closes the thread. */
  onClose?: () => void;
  composer: ReactNode;
  userColors: Record<string, string>;
  emotes?: EmoteMap;
  viewer?: ForumViewer;
  acts?: ForumActs;
}) {
  const byId = useMemo(() => {
    const m = new Map<string, ForumReplyView>();
    for (const r of thread?.replies ?? []) m.set(r.id, r);
    return m;
  }, [thread]);
  const root = thread?.root ?? null;
  const rootMsg: (ForumMsg & { tags: string[] }) | null = root ? { ...root, ts: root.postedTs } : null;

  return (
    <div className="flex flex-col min-h-0 h-full">
      <div className="flex items-center gap-2 px-3 py-2 shrink-0 min-w-0">
        {onBack && (
          <button type="button" onClick={onBack} aria-label="Back" className="text-secondary hover:text-strong text-sm min-w-6 min-h-6 flex items-center justify-center shrink-0">←</button>
        )}
        <span className="truncate flex-1 min-w-0 font-semibold text-heading" style={{ fontSize: "var(--text-row-body)" }}>
          {root?.title ?? "Thread"}
        </span>
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close thread" className="text-muted hover:text-strong min-w-6 min-h-6 flex items-center justify-center shrink-0">✕</button>
        )}
      </div>
      {/* The row scale (globals.css; DESIGN-STANDARD "Rows"): reading text a step under the body,
          and people one --gap-person apart, as in the Community. Scroll anchoring on: an image
          loading or a reaction landing above the reader keeps what they read in place. */}
      <div data-forum-thread="" className="flex-1 overflow-y-auto no-scrollbar px-3 pb-3 flex flex-col [overflow-anchor:auto]" style={{ fontSize: "var(--text-row-name)", gap: "var(--gap-person)" }}>
        {thread === null || rootMsg === null ? (
          <p className="text-muted">{loading ? "Loading…" : gone ? "This post was removed." : error ? "Couldn't load this thread right now." : ""}</p>
        ) : (
          <>
            <Card as="article" size="compact">
              <div className="flex flex-col gap-2">
              {rootMsg.removed ? (
                <p data-removed="" className="text-muted italic">[removed]</p>
              ) : (
                <>
                  <ForumAuthor sender={rootMsg.sender} name={rootMsg.senderName} avatar={rootMsg.senderAvatar} ts={rootMsg.ts} userColors={userColors} />
                  {rootMsg.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {rootMsg.tags.slice(0, 6).map((t) => (
                        <span key={t} className="px-1.5 py-0.5 rounded-md bg-accent/15 text-accent font-medium" style={{ fontSize: "var(--text-row-label)" }}>#{t}</span>
                      ))}
                    </div>
                  )}
                  <ForumMessage
                    kind="post"
                    msg={rootMsg}
                    quote={null}
                    viewer={viewer}
                    emotes={emotes}
                    acts={acts}
                    // Formatted words render as the room renders them (links, emphasis, custom
                    // emoji); plain ones as the post's words in full, without its title and #tags.
                    bodyOverride={root?.formatted ? undefined : root?.description ?? ""}
                  />
                </>
              )}
              </div>
            </Card>
            {thread.replies.length === 0 && <p className="text-muted">No replies yet.</p>}
            {thread.replies.map((r) => (
              <div key={r.id} className="px-1">
                <ForumMessage
                  kind="comment"
                  msg={r}
                  quote={quoteFor(r.replyTo, byId, rootMsg.id)}
                  viewer={viewer}
                  emotes={emotes}
                  acts={acts}
                  head={<ForumAuthor sender={r.sender} name={r.senderName} avatar={r.senderAvatar} ts={r.ts} userColors={userColors} />}
                />
              </div>
            ))}
          </>
        )}
      </div>
      {composer && <div className="shrink-0 px-3 pb-3">{composer}</div>}
    </div>
  );
}
