import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, HttpError } from "@/app/lib/http";
import type { ForumThreadView } from "@/app/lib/forumModel";
import type { ThreadRef } from "@/app/lib/forumLinks";

// One thread from GET /api/forum/thread. It changes on the live feed's word (useForumLive → the
// tab calls refresh()) and after the viewer's own action; a refresh keeps what is shown until the
// new answer lands, so nothing blinks. `gone`: the post was removed and nothing of it is left.
export function useForumThread(ref: ThreadRef | null): {
  thread: ForumThreadView | null;
  loading: boolean;
  error: boolean;
  gone: boolean;
  refresh: () => void;
  /** Rewrite the shown thread locally — the optimistic half of a comment vote. */
  patch: (fn: (t: ForumThreadView) => ForumThreadView) => void;
} {
  const [thread, setThread] = useState<ForumThreadView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [gone, setGone] = useState(false);
  const loadRef = useRef<() => void>(() => {});
  const roomId = ref?.roomId ?? null;
  const eventId = ref?.eventId ?? null;

  useEffect(() => {
    if (!roomId || !eventId) return;
    let cancelled = false;
    let seq = 0;
    const load = async () => {
      const mine = ++seq;
      setLoading(true);
      try {
        const body = await getJson<{ thread: ForumThreadView }>(
          `/api/forum/thread?room=${encodeURIComponent(roomId)}&event=${encodeURIComponent(eventId)}`,
        );
        // An older answer never overwrites a newer one (two refreshes in flight).
        if (!cancelled && mine === seq) { setThread(body.thread); setError(false); setGone(false); }
      } catch (e) {
        if (cancelled || mine !== seq) return;
        if (e instanceof HttpError && e.status === 404) { setThread(null); setGone(true); }
        else setError(true);
      } finally {
        if (!cancelled && mine === seq) setLoading(false);
      }
    };
    loadRef.current = () => { void load(); };
    load();
    return () => {
      cancelled = true;
      loadRef.current = () => {};
    };
  }, [roomId, eventId]);

  // A different thread (or none) shows nothing until its own load lands —
  // render-time adjust keyed on the ref, no effect pass.
  const [shownFor, setShownFor] = useState<string | null>(null);
  const key = roomId && eventId ? `${roomId}\u0000${eventId}` : null;
  if (shownFor !== key) {
    setShownFor(key);
    setThread(null);
    setError(false);
    setGone(false);
  }

  const refresh = useCallback(() => { loadRef.current(); }, []);
  const patch = useCallback((fn: (t: ForumThreadView) => ForumThreadView) => {
    setThread((t) => (t ? fn(t) : t));
  }, []);
  return { thread: key ? thread : null, loading, error, gone, refresh, patch };
}
