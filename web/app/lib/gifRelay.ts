// The GIF relay behind app/api/matrix/media/gif/route.ts.
//
// A bridged Discord GIF (bridgedGif.ts) is a file on a GIF host. The viewer's browser must not
// fetch it from there — the host would learn every viewer's address — so the site does, with the
// Matrix media proxy's envelope: only the exact hosts gifSourceUrl() allows, a redirect followed
// only to another allowed file (checked hop by hop, never by fetch itself), only a GIF's media
// type, streamed through relayMedia (byte cap, clock, cancellation), a concurrency gate, and the
// proxy's sandbox headers. Nothing of the viewer's request (cookies, address, referrer) goes up.

import { gifSourceUrl } from "./bridgedGif.ts";
import { relayMedia } from "./mediaRelay.ts";
import { proxiedContentType, MEDIA_SAFETY_HEADERS } from "./mediaHeaders.ts";
import type { Release } from "./concurrencyGate.ts";

export type GifFetch = (url: string, init: RequestInit) => Promise<Response>;

/** A Discord GIF is small (bridged ones measured 80–400 KB); this leaves room for a long one.
 *  @test-only exported so gifRelay.test.ts can pin the cap's edge without a copied literal. */
export const GIF_MAX_BYTES = 20 * 1024 * 1024;
/** One deadline for every hop and the body, as the Matrix proxy's 8 s. */
const UPSTREAM_TIMEOUT_MS = 8000;
/** The relay's own backstop just past that deadline (a viewer that stops reading). */
const RELAY_MAX_MS = UPSTREAM_TIMEOUT_MS + 2000;
const MAX_REDIRECTS = 3;
/** The only types a GIF is served as. */
const GIF_TYPES = new Set(["video/mp4", "video/webm", "image/gif"]);

const empty = (status: number, headers?: Record<string, string>) => new Response(null, { status, headers });

export async function relayGif(
  raw: string | null,
  deps: { fetch: GifFetch; acquire: () => Promise<Release | null>; origin: string },
): Promise<Response> {
  let url = raw ? gifSourceUrl(raw) : null;
  if (!url) return empty(400);

  const release = await deps.acquire();
  if (!release) return empty(503, { "Retry-After": "1" });
  let handedOff = false;
  try {
    const signal = AbortSignal.timeout(UPSTREAM_TIMEOUT_MS);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const upstream: Response | null = await deps.fetch(url.href, {
        redirect: "manual",
        headers: { Accept: "video/mp4,video/webm,image/gif" },
        signal,
      }).catch(() => null);
      if (!upstream) return empty(502);

      if (upstream.status >= 300 && upstream.status < 400) {
        void upstream.body?.cancel().catch(() => {});
        const loc: string | null = upstream.headers.get("location");
        let next: URL | null = null;
        try {
          next = loc ? gifSourceUrl(new URL(loc, url).href) : null;
        } catch {
          next = null;
        }
        if (!next) return empty(502);
        url = next;
        continue;
      }

      if (!upstream.ok) {
        void upstream.body?.cancel().catch(() => {});
        return empty(404);
      }

      const type = proxiedContentType(upstream.headers.get("content-type"));
      if (!GIF_TYPES.has(type)) {
        void upstream.body?.cancel().catch(() => {});
        return empty(502);
      }

      handedOff = true;
      return relayMedia(upstream, {
        maxBytes: GIF_MAX_BYTES,
        headers: {
          "Content-Type": type,
          "Content-Disposition": "inline",
          "Cache-Control": "private, max-age=86400, immutable",
          "Access-Control-Allow-Origin": deps.origin,
          ...MEDIA_SAFETY_HEADERS,
        },
        release,
        maxMs: RELAY_MAX_MS,
        signal,
      });
    }
    return empty(502);
  } finally {
    // A relay gives its own slot back when the transfer ends; every other way out does it here.
    if (!handedOff) release();
  }
}
