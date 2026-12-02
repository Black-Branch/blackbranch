import pool from "@/lib/db";
import { mirrorFace } from "@/app/lib/forumMirror/mirrorFace";
import { MEDIA_SAFETY_HEADERS } from "@/app/lib/mediaHeaders";
import type { Query } from "@/app/lib/forumMirror/mirror";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const query: Query = (sql, params) => pool.query(sql, params as unknown[]) as unknown as ReturnType<Query>;

// GET /api/forum/face/<key> — the picture of a site author whose forum post the forum mirror sent to
// Discord, for Discord to show beside it. PUBLIC by design (Discord fetches it without a session),
// and safe only because the key is random and made per mirrored author (forumMirror/mirrorFace.ts):
// it names no account, and a key nobody was given finds nothing.
export async function GET(_req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const face = await mirrorFace(query, key ?? "");
  if (!face) return new Response("Not Found", { status: 404 });
  return new Response(face.body, { headers: { "Content-Type": face.type, "Cache-Control": "public, max-age=3600", ...MEDIA_SAFETY_HEADERS } });
}
