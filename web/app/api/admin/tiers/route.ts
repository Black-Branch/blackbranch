import { requireAdminMutation, requireAdminResponse } from "@/app/lib/instanceAdminServer";
import { instanceResolve, instanceString } from "@/app/lib/instanceConfigServer";
import { INSTANCE_KEYS } from "@/app/lib/instanceSchema.generated.mjs";
import { parseTierList } from "@/app/lib/tierList";
import { checkStripePrice } from "@/app/lib/setup/setupChecks";
import { tierHolders } from "@/app/lib/tierGuard";
import { isStreamerAccount } from "@/app/lib/platformOAuth";
import { streamerLinkGrants } from "@/app/lib/platformMod/shared";
import { platformCountsNow } from "@/app/lib/subscriptions/platformSettings";
import { kickEventsMissing } from "@/app/lib/subscriptions/platformSubs";
import { TWITCH_SUBS_SCOPE } from "@/app/lib/subscriptions/twitchSubs";
import pool from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET  /api/admin/tiers — Admin Panel › Payments › Tiers: the tier list as stored (or the one
//      Supporter tier), the Supporter price it falls back to, how many hold each tier (a tier held
//      cannot be deleted — the save is refused server-side too, tierGuard.ts), the badges to pick
//      from, and the outside levels' table (`money.countsAs`, when this build has the setting).
//      The list itself is saved through the settings route (billing.tiers).
// POST /api/admin/tiers { priceId } — the pasted price checked at Stripe as the Supporter price's is.
// ADMIN ONLY.

const COUNTS_AS = "money.countsAs";

export async function GET() {
  const admin = await requireAdminResponse();
  if (admin instanceof Response) return admin;
  const tiers = parseTierList(instanceResolve("billing.tiers").value);
  const held = await tierHolders(pool, tiers.map((t) => t.id), null).catch(() => null);
  const badges = await pool.query<{ id: number; name: string }>(`SELECT id, name FROM site.badges ORDER BY id`)
    .then((r) => r.rows.map((b) => ({ id: Number(b.id), name: b.name }))).catch(() => []);
  const hasCountsAs = INSTANCE_KEYS.some((e: { key: string }) => e.key === COUNTS_AS);
  const raw = hasCountsAs ? instanceResolve(COUNTS_AS).value : null;
  let countsAs: unknown = null;
  if (typeof raw === "string") { try { countsAs = JSON.parse(raw); } catch { countsAs = null; } }
  else if (raw && typeof raw === "object") countsAs = raw;
  return Response.json({
    tiers,
    supporterPriceId: instanceString("stripe.supporterPriceId"),
    holders: held ? Object.fromEntries(held) : null,
    badges,
    countsAs: hasCountsAs ? { value: countsAs } : null,
    // What a level that counts still waits for: the streamer's Twitch permission (only the streamer's
    // own account can give it), and Kick's events.
    twitchReconnect: platformCountsNow("twitch") && !(await streamerLinkGrants("twitch", TWITCH_SUBS_SCOPE).catch(() => true))
      ? { canReconnect: isStreamerAccount(admin) } : null,
    kickEventsMissing: platformCountsNow("kick") && kickEventsMissing(),
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const body = (await req.json().catch(() => null)) as { priceId?: unknown } | null;
  const priceId = typeof body?.priceId === "string" ? body.priceId.trim() : null;
  const r = await checkStripePrice(priceId, instanceString("stripe.secretKey"), fetch);
  return Response.json(r, { headers: { "Cache-Control": "no-store" } });
}
