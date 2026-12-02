import pool from "@/lib/db";
import { requireMod } from "@/app/lib/admin";
import { appendModLog } from "@/app/lib/modlog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The forum mirror's pause, for moderators (beside the lockdown): while paused, nothing crosses
// either way — it waits and goes when resumed (held over a day, it is dropped with a reason).
// Pairing it and switching it on or off stay the admin's (Admin Panel › Site › Discord › Forum).
// MOD-GATED on both verbs (requireMod → passesModGate). A pause and a resume are mod-logged.

export async function GET() {
  const actor = await requireMod();
  if (typeof actor !== "string") return actor;
  const r = (await pool.query<{ enabled: boolean; paused_at: string | null; paused_by: string | null }>(
    `SELECT enabled, paused_at, paused_by FROM site.forum_mirror WHERE id = 1`)).rows[0];
  return Response.json({ enabled: r?.enabled === true, paused: !!r?.paused_at, pausedAt: r?.paused_at ?? null, pausedBy: r?.paused_by ?? null },
    { headers: { "Cache-Control": "no-store" } });
}

// POST {paused: boolean}
export async function POST(req: Request) {
  const actor = await requireMod();
  if (typeof actor !== "string") return actor;
  const body = (await req.json().catch(() => null)) as { paused?: unknown } | null;
  if (typeof body?.paused !== "boolean") return Response.json({ error: "Say paused: true or false." }, { status: 400 });
  const r = await pool.query(
    `UPDATE site.forum_mirror SET paused_at = CASE WHEN $1 THEN COALESCE(paused_at, now()) ELSE NULL END,
            paused_by = CASE WHEN $1 THEN COALESCE(paused_by, $2) ELSE NULL END
      WHERE id = 1 AND (paused_at IS NOT NULL) <> $1`, [body.paused, actor]);
  if (r.rowCount) {
    await appendModLog({ action: body.paused ? "forum_mirror_paused" : "forum_mirror_resumed", target: "site", by: actor });
    console.log(`[mod] ${actor}: forum mirror ${body.paused ? "paused" : "resumed"}`);
  }
  return Response.json({ ok: true, paused: body.paused });
}
