import { requireAdminResponse } from "@/app/lib/instanceAdminServer";
import { patreonApi, PatreonRefused } from "@/app/lib/patreonApi";
import { patreonConfigured, patreonTierMap } from "@/app/lib/subscriptions/patreonSettings";
import { patreonRefusalWords } from "@/app/lib/subscriptions/patreonSetup";
import pool from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/admin/patreon/tiers — the Patreon perks card (task 71): the campaign's tiers as Patreon
// lists them (read with the creator's token) and what each gives here now (`patreon.tierMap`). The
// card saves the map through the settings route. ADMIN ONLY; Patreon's own words never reach the page.
export async function GET() {
  const admin = await requireAdminResponse();
  if (admin instanceof Response) return admin;
  const map = patreonTierMap();
  if (!patreonConfigured()) return Response.json({ configured: false, tiers: [], map, failed: 0 }, { headers: { "Cache-Control": "no-store" } });
  // Patreon updates the inbox gave up on (or Patreon refused) in the last 30 days — each is also a
  // `[patreon-inbox-gave-up]` / `[patreon-inbox-failed]` journal line.
  const failed = (await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM site.subscription_events
      WHERE provider = 'patreon' AND outcome IN ('failed:gave up', 'failed:refused') AND received_at > now() - interval '30 days'`)
    .catch(() => ({ rows: [{ n: 0 }] }))).rows[0]?.n ?? 0;
  try {
    const { tiers } = await (await patreonApi()).campaign();
    return Response.json({ configured: true, tiers, map, failed }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    // Which value Patreon refused, from its fixed OAuth code (never its own words); the journal line
    // carries the same code (patreonApi.ts PatreonRefused).
    if (e instanceof PatreonRefused) console.warn(`[patreon] perks card: ${e.message}`);
    const error = e instanceof PatreonRefused ? patreonRefusalWords(e)
      : "Patreon didn’t answer just now. Try again in a few minutes.";
    return Response.json({ configured: true, tiers: [], map, failed, error }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
