import { pastStream, transcriptLines } from "@/app/lib/pastStreamsServer";
import { chatHistoryLimited } from "@/app/lib/chatHistoryLimit";
import { ipKey } from "@/app/lib/rateLimit";
import { clipWindow } from "@/app/lib/replayChat";
import { signedIn } from "../chat/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/streams/<id>/transcript?from=<s>&to=<s>&lang=<code> — { lines: [{ a, b, speaker, text }] }:
// the lines of a past stream's kept transcript said during a window of its clock (seconds from its
// zero, as the chat replay and the search), in order, for the subtitles over the past stream
// (replayCaptions.ts). `lang` absent = the stream's first (the spoken language's). The window is cut as the chat replay's (at most 10
// minutes, replayChat.ts clipWindow); a stream that is not a past stream of this site answers 404.
// Public wherever the stream can be watched, counted with the chat replay (chatHistoryLimited), and
// kept a minute like it.
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(req: Request, { params }: { params: Promise<{ streamId: string }> }) {
  const { streamId } = await params;
  if (chatHistoryLimited(ipKey(req), await signedIn())) {
    return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "10" } });
  }
  const stream = await pastStream(streamId).catch(() => null);
  if (!stream) return Response.json({ error: "no such stream" }, { status: 404, headers: NO_STORE });
  const sp = new URL(req.url).searchParams;
  const win = clipWindow(sp.get("from"), sp.get("to"), stream.length);
  const lang = sp.get("lang") || stream.transcriptLangs[0] || "en";
  if (!win || lang.length > 16) return Response.json({ error: "bad window" }, { status: 400, headers: NO_STORE });
  return Response.json({ lines: await transcriptLines(stream, win, lang) }, { headers: { "Cache-Control": "public, max-age=60" } });
}
