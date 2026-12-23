import pool from "@/lib/db";
import { requireAdminResponse, requireAdminMutation } from "@/app/lib/instanceAdminServer";
import { readGifSettings, parseGifSettings, saveGifSettings, type GifSettings } from "@/app/lib/chatGifSettings";
import { streamApiFetch } from "@/app/lib/streamApi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/admin/chat/gifs — the room's GIF settings (Admin Panel › Platforms › Emotes). ADMIN ONLY.
export async function GET() {
  const admin = await requireAdminResponse();
  if (admin instanceof Response) return admin;
  return Response.json(await readGifSettings(pool), { headers: { "Cache-Control": "no-store" } });
}

// POST /api/admin/chat/gifs — { gifMode?, gifGapSeconds?, gifRating? }. ADMIN ONLY, same-origin. What
// changed is told to stream-api, as stored, whose `chat_settings` frame moves every open chat
// (best-effort: the setting is stored either way, and a chat that opens later reads it).
export async function POST(req: Request) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const parsed = parseGifSettings(await req.json().catch(() => null));
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  const settings = await saveGifSettings(pool, parsed.change, admin);
  const changed = Object.fromEntries(Object.keys(parsed.change).map((k) => [k, settings[k as keyof GifSettings]]));
  await streamApiFetch("/chat/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(changed),
  }).catch(() => {});
  return Response.json(settings, { headers: { "Cache-Control": "no-store" } });
}
