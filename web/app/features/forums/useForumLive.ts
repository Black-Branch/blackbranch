import { useEffect, useRef } from "react";

// The Forums tab's live word (GET /api/forum/live, forumLive.ts): "room X changed". One event
// stream per open, visible tab — closed while the page is hidden (a phone in a pocket holds no
// connection) and reopened, with one catch-up read, when it shows again. Each tab waits a random
// moment up to JITTER_MS before it reads, so a change does not land every open tab on the server
// in the same instant. If the stream is refused (the site is at its cap) the tab's slow poll stays.
const JITTER_MS = 1500;
const LIVE_URL = "/api/forum/live";

export function useForumLive(active: boolean, onChange: (roomId: string | null) => void): void {
  const cb = useRef(onChange);
  useEffect(() => { cb.current = onChange; });

  useEffect(() => {
    if (!active || typeof window === "undefined" || typeof EventSource === "undefined") return;
    let es: EventSource | null = null;
    let opened = false;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (room: string | null) => {
      const t = setTimeout(() => { timers.delete(t); cb.current(room); }, Math.random() * JITTER_MS);
      timers.add(t);
    };
    const open = () => {
      if (es || document.hidden) return;
      es = new EventSource(LIVE_URL);
      es.onopen = () => {
        // A reconnect (not the first open): changes may have happened while it was down.
        if (opened) later(null);
        opened = true;
      };
      es.onmessage = (e) => {
        try {
          const room = (JSON.parse(String(e.data)) as { room?: unknown }).room;
          if (typeof room === "string") later(room);
        } catch { /* not ours */ }
      };
    };
    const close = () => { es?.close(); es = null; };
    const onVisibility = () => {
      if (document.hidden) close();
      else open(); // its onopen reads once: the page missed what changed while hidden
    };
    open();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      close();
      for (const t of timers) clearTimeout(t);
    };
  }, [active]);
}
