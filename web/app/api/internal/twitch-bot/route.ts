import { internalBearerOk } from "@/app/lib/internalSecret";
import { twitchBot, TwitchBotLater } from "@/app/lib/twitchBot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

// POST /api/internal/twitch-bot { rejected? } — the chat reader (stream-ingest lib/twitchToken.js) asks
// for the bot account's current access token; `rejected` is the sha256 of one Twitch just refused.
// 503 = it cannot be had now, try later. Never the refresh token. Internal secret only; 401 otherwise.
export async function POST(req: Request) {
  if (!internalBearerOk(req.headers.get("authorization"))) return Response.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  const body = (await req.json().catch(() => null)) as { rejected?: unknown } | null;
  const rejected = typeof body?.rejected === "string" && /^[0-9a-f]{64}$/.test(body.rejected) ? body.rejected : undefined;
  try {
    return Response.json(await (await twitchBot()).token(rejected), { headers: NO_STORE });
  } catch (e) {
    console.warn(`[twitch-bot] no token for the chat reader: ${e instanceof TwitchBotLater ? e.message : e instanceof Error ? e.name : "error"}`);
    return Response.json({ error: "try later" }, { status: 503, headers: NO_STORE });
  }
}
