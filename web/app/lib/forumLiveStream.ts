// The event stream GET /api/forum/live answers with, apart from the route so a test can run it.
// SERVER ONLY. `retry:` tells EventSource to come back after 15 s (not its 3 s default) when the
// stream drops; a comment line every HEARTBEAT_MS keeps a quiet stream open through proxies that
// close idle connections (Cloudflare: 100 s). Over the cap → 429, and EventSource does not retry a
// refused stream: the tab keeps its slow poll.
import type { ForumLive } from "./forumLive.ts";

const HEARTBEAT_MS = 25_000;
const RETRY_MS = 15_000;

export function forumStream(live: ForumLive, key: string, signal: AbortSignal, heartbeatMs = HEARTBEAT_MS): Response {
  if (signal.aborted) return new Response(null, { status: 499 });
  const enc = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let open = true;
  let beat: ReturnType<typeof setInterval> | null = null;
  const write = (s: string) => {
    if (!open || !controller) return;
    try { controller.enqueue(enc.encode(s)); } catch { end(); }
  };
  const end = () => {
    if (!open) return;
    open = false;
    if (beat) clearInterval(beat);
    unsubscribe?.();
    signal.removeEventListener("abort", end);
    try { controller?.close(); } catch { /* already closed */ }
  };
  const unsubscribe = live.subscribe(key, {
    send: (roomId) => write(`data: ${JSON.stringify({ room: roomId })}\n\n`),
    close: end,
  });
  if (!unsubscribe) {
    return Response.json({ error: "busy" }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "60" } });
  }
  signal.addEventListener("abort", end, { once: true });
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      beat = setInterval(() => write(": hb\n\n"), heartbeatMs);
      write(`retry: ${RETRY_MS}\n: open\n\n`);
    },
    cancel() { end(); },
  });
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // no-transform: the server's compression would otherwise hold the stream back.
      "Cache-Control": "no-cache, no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
