"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ContextMenu } from "@/app/components/ContextMenu";
import { measurePills } from "./forumPicker";
import type { PostSort } from "@/app/lib/matrixForum";
import { heldOrder, sortPostViews, type ForumPostView, type ForumRoomInfo, type ForumThreadView } from "@/app/lib/forumModel";
import type { EmoteMap } from "@/app/lib/useEmotes";
import type { ForumViewer } from "@/app/lib/forumPermissions";
import { PostList } from "@/app/components/forum/PostList";
import { ForumToolbar } from "@/app/components/forum/ForumToolbar";
import { ThreadView } from "@/app/components/forum/ThreadView";
import type { ForumActs } from "@/app/components/forum/ForumMessage";

// The Forums tab's page, pure over its props: room chips over the
// toolbar, the shared post list, and the thread — beside the list when the
// pane is wide, in place of it (with a Back arrow) when it is not.
export type ForumsViewProps = {
  rooms: ForumRoomInfo[] | null;
  posts: ForumPostView[] | null;
  loading: boolean;
  error: boolean;
  /** The reader is not configured or the homeserver is down (a 503). */
  unavailable: boolean;
  /** "all" or a room id. */
  room: string;
  onRoom: (r: string) => void;
  sort: PostSort;
  onSort: (s: PostSort) => void;
  query: string;
  onQuery: (q: string) => void;
  thread: ForumThreadView | null;
  threadOpen: boolean;
  threadLoading: boolean;
  threadError: boolean;
  /** The open post was removed and nothing of it is left. */
  threadGone?: boolean;
  onCloseThread: () => void;
  /** Pane ≥ 720px: list and thread side by side. */
  wide: boolean;
  /** Pane < 560px: the toolbar collapses to icons. */
  tight: boolean;
  signedIn: boolean;
  myUserId: string | null;
  isAdmin: boolean;
  userColors: Record<string, string>;
  emotes?: EmoteMap;
  viewer?: ForumViewer;
  acts?: ForumActs;
  /** "Sign in to vote" / "Sign in to post" — one line under the toolbar. */
  hint: string | null;
  /** The thread's composer slot: the reply box, a sign-in line, or nothing. */
  composer: ReactNode;
  onOpen: (p: ForumPostView) => void;
  onTogglePin: (p: ForumPostView) => void;
  onVote: (p: ForumPostView, dir: -1 | 1) => void;
  onNewPost: () => void;
  onRetry: () => void;
};

/** The forum selector: "All" plus one pill per forum while they all fit the toolbar row; when they
 *  do not (forumPicker.ts measures the ROW, not the window), one control that names the chosen
 *  forum and opens the list. A hidden copy of the pills keeps their natural width known in both
 *  shapes, so the choice never flips back and forth.
 *  Re-decided whenever anything in the row changes width — the row, the pills' copy, and each of
 *  the row's other controls (the sort label, the search opening), and when a control comes or goes
 *  (task 101 review E). The compact list is the chrome's menu (ContextMenu: one tab stop, arrows,
 *  Escape and Tab close) with menuitemradio rows; focus goes back to the control on a pick and on
 *  Escape, and the control is named "Forum: <name>". */
function Chips({ rooms, room, onRoom }: { rooms: ForumRoomInfo[]; room: string; onRoom: (r: string) => void }) {
  const holder = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [fit, setFit] = useState(true);
  /** Open: where the list hangs (under the control) and whether the keyboard opened it. */
  const [open, setOpen] = useState<{ x: number; y: number; keys: boolean } | null>(null);
  // A press on the control while the list is open closes it (the menu's outside press) and must not
  // open it again on the click that follows.
  const pressedOpen = useRef(false);
  const all = [{ key: "all", label: "All" }, ...rooms.map((r) => ({ key: r.roomId, label: r.name }))];
  const names = all.map((x) => x.label).join("\u0000");
  useLayoutEffect(() => {
    const h = holder.current, m = measure.current, row = h?.parentElement;
    if (!h || !m || !row) return;
    const check = () => setFit(measurePills(row, h, m));
    const ro = new ResizeObserver(check);
    // Observing an element twice is a no-op; one that left the row is simply never resized again.
    const watch = () => {
      ro.observe(row);
      ro.observe(m);
      for (const kid of Array.from(row.children)) if (kid !== h) ro.observe(kid);
    };
    watch();
    check();
    // A control that comes or goes (the search field opening in place of its icon).
    // (Every browser has MutationObserver; a test document may not, and then only resizes re-decide.)
    const mo = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => { watch(); check(); });
    mo?.observe(row, { childList: true });
    return () => { ro.disconnect(); mo?.disconnect(); };
  }, [names]);
  if (fit && open) setOpen(null);
  const pill = "shrink-0 rounded-full px-2.5 py-1 text-xs font-medium whitespace-nowrap";
  const chip = (key: string, label: string) => (
    <button
      key={key}
      type="button"
      aria-pressed={room === key}
      onClick={() => onRoom(key)}
      className={`${pill} transition-colors ${
        room === key ? "bg-surface-4 text-strong" : "bg-surface-1 text-secondary hover:text-strong"
      }`}
    >
      {label}
    </button>
  );
  const chosen = all.find((x) => x.key === room) ?? all[0]!;
  const show = (keys: boolean) => {
    const r = trigger.current?.getBoundingClientRect();
    setOpen({ x: r?.left ?? 0, y: (r?.bottom ?? 0) - 8, keys });
  };
  // Closed by Escape, Tab or a press elsewhere: focus that was in the list goes back to the control;
  // a press elsewhere keeps the focus it moved to.
  const close = () => {
    const a = document.activeElement;
    if (!a || a === document.body || a.closest('[role="menu"]')) trigger.current?.focus({ preventScroll: true });
    setOpen(null);
  };
  const pick = (key: string) => { onRoom(key); setOpen(null); trigger.current?.focus({ preventScroll: true }); };
  return (
    <div ref={holder} data-forum-pills="" className={`relative flex min-w-0 gap-1.5 ${fit ? "overflow-x-auto no-scrollbar" : ""}`}>
      {/* Every pill at its natural width, never seen: what the row is measured against. */}
      <div aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 h-0 w-0 overflow-hidden">
        <div ref={measure} data-forum-pills-measure="" className="flex w-max gap-1.5">
          {all.map((x) => <span key={x.key} className={pill}>{x.label}</span>)}
        </div>
      </div>
      {fit ? all.map((x) => chip(x.key, x.label)) : (
        <>
          <button ref={trigger} type="button" data-forum-picker="" aria-label={`Forum: ${chosen.label}`} aria-expanded={!!open} aria-haspopup="menu"
            onMouseDown={() => { pressedOpen.current = !!open; }}
            onTouchStart={() => { pressedOpen.current = !!open; }}
            onClick={() => { if (pressedOpen.current) { pressedOpen.current = false; return; } if (open) setOpen(null); else show(false); }}
            onKeyDown={(e) => { if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) { e.preventDefault(); show(true); } }}
            className={`${pill} flex max-w-full min-w-0 items-center gap-1 bg-surface-4 text-strong`}>
            <span className="min-w-0 truncate">{chosen.label}</span>
            <span aria-hidden="true" className="text-muted">▾</span>
          </button>
          {open && (
            <ContextMenu x={open.x} y={open.y} onClose={close} focusOnOpen={open.keys} minWidth={224} className="max-h-[60vh] overflow-y-auto py-1">
              {all.map((x) => (
                <button key={x.key} type="button" role="menuitemradio" aria-checked={room === x.key} tabIndex={-1} data-forum-list-item=""
                  onClick={() => pick(x.key)}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 outline-none">
                  <span aria-hidden="true" className="w-3 shrink-0 text-accent">{room === x.key ? "✓" : ""}</span>
                  <span className="min-w-0 truncate text-xs text-body">{x.label}</span>
                </button>
              ))}
            </ContextMenu>
          )}
        </>
      )}
    </div>
  );
}

function Retry({ onRetry }: { onRetry: () => void }) {
  return <button type="button" onClick={onRetry} className="underline hover:text-strong">Try again</button>;
}

/** Scrolled further than this from the top, the list holds its order (heldOrder). */
const HOLD_PX = 8;

export function ForumsView(p: ForumsViewProps) {
  const q = p.query.trim().toLowerCase();
  const filtered = (p.posts ?? []).filter((x) =>
    !q || x.title.toLowerCase().includes(q) || x.tags.some((t) => t.toLowerCase().includes(q)) || x.preview.toLowerCase().includes(q),
  );
  const sorted = sortPostViews(filtered, p.sort);
  // A live change never moves what a scrolled-down reader is reading: while they are away from
  // the top the order they saw is kept (numbers and words still update), and what is new waits
  // behind a pill. Back at the top, or a different sort, search or room, shows the live order.
  const [frozen, setFrozen] = useState<{ ids: string[]; key: string } | null>(null);
  const viewKey = `${p.room}\u0000${p.sort}\u0000${q}`;
  if (frozen && frozen.key !== viewKey) setFrozen(null);
  const held = heldOrder(sorted, frozen && frozen.key === viewKey ? frozen.ids : null);
  const onListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const away = e.currentTarget.scrollTop > HOLD_PX;
    if (away && !frozen) setFrozen({ ids: held.posts.map((x) => x.id), key: viewKey });
    else if (!away && frozen && held.waiting === 0) setFrozen(null);
  };
  const showNew = (el: HTMLElement | null) => {
    setFrozen(null);
    el?.parentElement?.querySelector("[data-forum-list]")?.scrollTo({ top: 0 });
  };
  // Not asked yet is loading, not failure (Home's lesson: the first frame has no body).
  const pending = p.posts === null && !p.error && !p.unavailable;
  const list = (
    <div className="relative flex-1 min-h-0 flex flex-col">
    {/* Over the list, never in it: its arrival moves nothing. */}
    {held.waiting > 0 && (
      <button type="button" data-forum-new="" onClick={(e) => showNew(e.currentTarget)}
        className="absolute top-1 left-1/2 -translate-x-1/2 z-10 rounded-full bg-accent text-strong px-3 py-1 text-xs font-semibold shadow min-h-6">
        New activity · show
      </button>
    )}
    <div data-forum-list="" onScroll={onListScroll} className="flex-1 overflow-y-auto no-scrollbar px-3 pb-3 min-h-0">
      {p.unavailable ? (
        <p className="text-muted text-center mt-10 px-6">Forums aren&apos;t available right now. <Retry onRetry={p.onRetry} /></p>
      ) : p.posts === null ? (
        <p className="text-muted text-center mt-10 px-6">
          {pending || p.loading ? "Loading…" : <>Couldn&apos;t load the forums right now. <Retry onRetry={p.onRetry} /></>}
        </p>
      ) : (
        <PostList
          posts={held.posts}
          query={p.query}
          showRoom={p.room === "all"}
          myUserId={p.myUserId}
          isAdmin={p.isAdmin}
          votesLoaded
          userColors={p.userColors}
          onOpen={p.onOpen}
          onTogglePin={p.onTogglePin}
          onVote={p.onVote}
        />
      )}
    </div>
    </div>
  );
  const thread = p.threadOpen ? (
    <ThreadView
      thread={p.thread}
      loading={p.threadLoading}
      error={p.threadError}
      gone={p.threadGone}
      onBack={p.wide ? undefined : p.onCloseThread}
      onClose={p.wide ? p.onCloseThread : undefined}
      composer={p.composer}
      userColors={p.userColors}
      emotes={p.emotes}
      viewer={p.viewer}
      acts={p.acts}
    />
  ) : null;
  return (
    <div className="flex flex-col h-full min-h-0">
      {(p.wide || !p.threadOpen) && (
        <ForumToolbar
          sort={p.sort}
          onSort={p.onSort}
          query={p.query}
          onQuery={p.onQuery}
          tight={p.tight}
          onNewPost={p.onNewPost}
          hint={p.hint}
          leading={<Chips rooms={p.rooms ?? []} room={p.room} onRoom={p.onRoom} />}
        />
      )}
      {p.wide && p.threadOpen ? (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(320px,42%)] flex-1 min-h-0">
          {list}
          <div className="border-l border-edge min-h-0">{thread}</div>
        </div>
      ) : p.threadOpen ? thread : list}
    </div>
  );
}
