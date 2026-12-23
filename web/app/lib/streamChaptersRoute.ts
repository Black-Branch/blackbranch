// POST /api/internal/stream/chapters { streamId | platform + recordingId, block }: any tooling keeps a
// stream's chapters on the site and on its PeerTube recordings (streamChapters.ts), with no YouTube
// channel needed and nothing written to YouTube. Internal secret only. One journal line per call: the
// stream and the counts, never a title.
//
// `.ts` extensions on imports: exercised under `node --test`.
import { internalBearerOk } from "./internalSecret.ts";
import { chapterTarget, chaptersProblem, type ChapterTarget, type StoreResult } from "./streamChapters.ts";

type RouteDeps = {
  secret: string | undefined; log: Pick<Console, "info" | "error">;
  store: (target: ChapterTarget, block: string) => Promise<StoreResult | null>;
};

const MAX_BODY = 64 * 1024;
const NO_STORE = { "Cache-Control": "no-store" };

export async function streamChaptersPostResponse(req: Request, deps: RouteDeps): Promise<Response> {
  if (!internalBearerOk(req.headers.get("authorization"), deps.secret)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const text = await req.text();
  if (text.length > MAX_BODY) return Response.json({ error: "too large" }, { status: 413 });
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* answered below */ }
  const body = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  const { block, ...rest } = body;
  const target = chapterTarget(rest);
  if (!target || typeof block !== "string") {
    return Response.json({ error: "the body must be JSON: { streamId, block } or { platform, recordingId, block }" }, { status: 400, headers: NO_STORE });
  }
  const problem = chaptersProblem(block);
  if (problem) return Response.json({ error: problem }, { status: 422, headers: NO_STORE });
  const r = await deps.store(target, block);
  if (!r) return Response.json({ error: "no such stream" }, { status: 404, headers: NO_STORE });
  deps.log.info(`[stream-chapters] ${r.streamId} stored=${r.stored} peertube=${r.written}/${r.pieces}`);
  return Response.json(r, { headers: NO_STORE });
}
