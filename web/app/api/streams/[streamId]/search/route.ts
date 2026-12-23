import { transcriptSearch } from "@/app/lib/pastStreamsServer";
import { SEARCH_WORDS } from "@/app/lib/pastStreams";
import { createSlidingWindowLimiter, ipKey } from "@/app/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/streams/<id>/search?q=<words> — { count, results: [{ t, speaker, text }] }: the lines of a
// past stream's kept transcript that hold the words (pastStreams.ts searchTranscript), at most 100,
// each at its time into the stream. Public, like the stream it searches; the words 2 to 80
// characters (400 otherwise); 404 for no such ended stream; 30 searches a minute per address (429).
// The band's search box asks it as a person types, a pause between.
const isRateLimited = createSlidingWindowLimiter(60_000, 30);
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(req: Request, { params }: { params: Promise<{ streamId: string }> }) {
  if (isRateLimited(ipKey(req))) return Response.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  const { streamId } = await params;
  const words = (new URL(req.url).searchParams.get("q") ?? "").trim();
  const length = [...words].length;
  if (length < SEARCH_WORDS.min || length > SEARCH_WORDS.max) {
    return Response.json({ error: "bad_query" }, { status: 400, headers: NO_STORE });
  }
  const found = await transcriptSearch(streamId, words).catch(() => undefined);
  if (found === undefined) return Response.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  if (!found) return Response.json({ error: "no such stream" }, { status: 404, headers: NO_STORE });
  return Response.json(found, { headers: NO_STORE });
}
