export const dynamic = "force-dynamic";

import { NextRequest } from "next/server";
import { forumLive } from "@/app/lib/forumLiveServer";
import { ipKey } from "@/app/lib/rateLimit";
import { forumStream } from "@/app/lib/forumLiveStream";

// GET /api/forum/live → text/event-stream. Public (the forums read without an account): each
// `data:` line is {"room":"!id"} — that forum room changed, refetch it. Nothing else crosses: no
// words, no names. 429 when this address or the site is at its cap (forumLive.ts); the tab then
// keeps its slow poll. The stream ends when the tab goes, or the moment the process is told to stop.
export function GET(req: NextRequest): Response {
  return forumStream(forumLive(), ipKey(req), req.signal);
}
