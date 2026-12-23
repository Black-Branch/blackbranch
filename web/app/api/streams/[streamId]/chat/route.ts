import { auth } from "@/auth";
import { loadChatHistory } from "@/app/api/chat/history/route";
import { pastStream } from "@/app/lib/pastStreamsServer";
import { chatHistoryLimited } from "@/app/lib/chatHistoryLimit";
import { ipKey } from "@/app/lib/rateLimit";
import { clipWindow, LINE_CAP, type Window } from "@/app/lib/replayChat";
import type { ChatMsg } from "@/app/lib/chatMsg";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/streams/<id>/chat?from=<s>&to=<s> — { messages }: a past stream's chat between two
// moments of its clock (seconds from its zero), oldest first, for the chat panel's Replay tab. The
// chat history's own query (loadChatHistory) read as an anonymous viewer who does not moderate, so
// what it hides from the public it hides here: a removed line, a deleted account's line (erased:
// marked removed, account-erase.js and accountDeletion.ts), and moderator-only fields. A held line
// is never in chat at all (site.automod_held). One window is at most 10 minutes and 300 lines
// (replayChat.ts); a stream that is not a past stream of this site answers 404. Public, counted
// with the chat history (chatHistoryLimited), and kept a minute: a past stream's chat only changes
// by a removal.
export async function GET(req: Request, { params }: { params: Promise<{ streamId: string }> }) {
  const { streamId } = await params;
  if (chatHistoryLimited(ipKey(req), await signedIn())) {
    return new Response("Too Many Requests", { status: 429, headers: { "Retry-After": "10" } });
  }
  const stream = await pastStream(streamId).catch(() => null);
  if (!stream) return Response.json({ error: "no such stream" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  const sp = new URL(req.url).searchParams;
  const win = clipWindow(sp.get("from"), sp.get("to"), stream.length);
  if (!win) return Response.json({ error: "bad window" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  return Response.json({ messages: await loadReplayChat(stream.zero, win) }, { headers: { "Cache-Control": "public, max-age=60" } });
}

/** Whether the caller is signed in: only the rate limit's tier depends on it (the transcript's
 *  route counts with the same limit). */
export async function signedIn(): Promise<boolean> {
  try {
    return !!(await auth())?.user?.id;
  } catch {
    return false;
  }
}

/** The chat of [from, to) seconds after `zero` (epoch ms): the newest LINE_CAP lines, oldest first. */
export async function loadReplayChat(zero: number, win: Window): Promise<ChatMsg[]> {
  const { messages } = await loadChatHistory({
    before: zero + win.to * 1000,
    after: zero + win.from * 1000,
    limit: LINE_CAP,
    viewer: { me: null, isMod: false },
  });
  return messages;
}
