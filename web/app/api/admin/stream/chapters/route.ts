import { requireAdminMutation, requireAdminResponse } from "@/app/lib/instanceAdminServer";
import { pastStreams } from "@/app/lib/pastStreamsServer";
import { chaptersBlockOnSite, storeChapters } from "@/app/lib/streamChaptersServer";
import { chaptersProblem } from "@/app/lib/streamChapters";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const ID = /^[A-Za-z0-9_:.-]{1,100}$/;

// GET /api/admin/stream/chapters — the Chapters card's streams: the site's past streams, newest
// first, by date and title. ?stream=<id> — that stream's chapters as a block, times from the
// player's zero. ADMIN ONLY. Read-only.
export async function GET(req: Request) {
  const admin = await requireAdminResponse();
  if (admin instanceof Response) return admin;
  const id = new URL(req.url).searchParams.get("stream");
  if (id === null) {
    const streams = (await pastStreams()).flatMap((v) => (v.streamId ? [{ streamId: v.streamId, title: v.title, when: v.when }] : []));
    return Response.json({ streams }, { headers: NO_STORE });
  }
  const block = ID.test(id) ? await chaptersBlockOnSite(id) : null;
  if (block === null) return Response.json({ error: "no such stream" }, { status: 404, headers: NO_STORE });
  return Response.json({ block }, { headers: NO_STORE });
}

// POST /api/admin/stream/chapters { streamId, block } — replace the stream's chapters (an empty
// block clears them) on the site and its PeerTube recordings. ADMIN ONLY, same-origin.
export async function POST(req: Request) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const body = (await req.json().catch(() => null)) as { streamId?: unknown; block?: unknown } | null;
  const streamId = body?.streamId;
  const block = body?.block;
  if (typeof streamId !== "string" || !ID.test(streamId) || typeof block !== "string" || block.length > 64 * 1024) {
    return Response.json({ error: "the body must be { streamId, block }" }, { status: 400, headers: NO_STORE });
  }
  const problem = chaptersProblem(block);
  if (problem) return Response.json({ error: problem }, { status: 422, headers: NO_STORE });
  const r = await storeChapters({ streamId }, block);
  if (!r) return Response.json({ error: "no such stream" }, { status: 404, headers: NO_STORE });
  console.info(`[stream-chapters] admin ${r.streamId} stored=${r.stored} peertube=${r.written}/${r.pieces}`);
  return Response.json(r, { headers: NO_STORE });
}
