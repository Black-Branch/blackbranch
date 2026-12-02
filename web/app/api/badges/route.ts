import pool from "@/lib/db";
import { auth } from "@/auth";
import { requireAdmin } from "@/app/lib/admin";
import { resetSubscriberBadgeCache, reassignSubscriberBadge } from "@/app/lib/billingServer";
import { notifyBadgesChanged } from "@/app/lib/streamApi";
import { staffMatrixIds } from "@/app/lib/staff";
import { getBadgeSnapshot, invalidateBadgeSnapshot } from "@/app/lib/badgeCache";
import { buildBadgesBody } from "@/app/lib/badgesBody";
import { etagFor, etagMatches } from "@/app/lib/badgeImage";
import { NextRequest } from "next/server";

// Chat badges. GET is public (the chat needs the badge map to render). POST/DELETE/
// PATCH manage badge DEFINITIONS and are admin-only. Assigning badges to
// users is gone — users EQUIP their own unlocked badges (see badge_slots, v60).

// GET /api/badges →
//   { catalog:[{id,name,imageUrl,isSubscriber,isMod}], subscriberBadgeId, modBadgeId,
//     maxSlots, perUser:{ [matrixId]: { slotCount, equipped, unlocked, isMod } } }
export async function GET(req: NextRequest) {
  // Who is asking — a user's UNLOCKED-but-unequipped badges are private (they
  // reveal what someone bought/earned but chose not to display), and are only
  // ever rendered for the signed-in user's own equip palette. So the full
  // `unlocked` list is returned for self only; everyone else gets []. Equipped
  // badges + the mod flag stay public — those already render in chat for all.
  const me = (await auth())?.user?.id ?? null;
  const body = JSON.stringify(buildBadgesBody(await getBadgeSnapshot(), { me, staff: staffMatrixIds() }));
  const etag = etagFor(body);
  const headers = { ETag: etag, "Cache-Control": "private, no-cache", Vary: "Cookie" };
  if (etagMatches(req.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
  return new Response(body, { headers: { ...headers, "Content-Type": "application/json" } });
}

// POST /api/badges { name, imageUrl } → create a badge (admin only)
export async function POST(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) return new Response("Forbidden", { status: 403 });

  const body = await req.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const imageUrl = typeof body?.imageUrl === "string" ? body.imageUrl.trim() : "";
  if (!name || name.length > 60) return new Response("Bad name", { status: 400 });
  // Accept a small data: URL or a same-origin/relative path; cap size so a stray
  // upload can't bloat the row (≈100KB of base64 covers any sane badge icon).
  const okUrl = (imageUrl.startsWith("data:image/") || imageUrl.startsWith("/") || imageUrl.startsWith("https://"));
  if (!okUrl || imageUrl.length > 100_000) return new Response("Bad image", { status: 400 });

  const { rows } = await pool.query(
    `INSERT INTO site.badges (name, image_url) VALUES ($1, $2) RETURNING id`,
    [name, imageUrl]
  );
  invalidateBadgeSnapshot();
  return Response.json({ ok: true, id: Number(rows[0].id) });
}

// DELETE /api/badges?id=<n> → delete a badge def (admin only). Unlocks/equips
// referencing it cascade (badge_unlocks FK); equipped[] entries are cleaned lazily.
export async function DELETE(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) return new Response("Forbidden", { status: 403 });
  const id = Number(req.nextUrl.searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return new Response("Bad id", { status: 400 });
  await pool.query(`DELETE FROM site.badges WHERE id = $1`, [id]);
  // Drop the deleted badge from any equipped slot so it stops rendering.
  await pool.query(
    `UPDATE site.badge_slots SET equipped = array_replace(equipped, $1::bigint, NULL) WHERE $1 = ANY(equipped)`,
    [id]
  ).catch(() => {});
  invalidateBadgeSnapshot();
  void notifyBadgesChanged();
  return Response.json({ ok: true });
}

// PATCH /api/badges?id=<n>  body { subscriber:true } | { mod:true } → designate the
// badge that represents Supporter, or the fixed mod badge (admin only). Each flag is
// single-holder (partial unique index); flip in two statements so it's never violated.
export async function PATCH(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) return new Response("Forbidden", { status: 403 });
  const id = Number(req.nextUrl.searchParams.get("id"));
  if (!Number.isInteger(id) || id <= 0) return new Response("Bad id", { status: 400 });
  const body = await req.json().catch(() => null);

  const exists = await pool.query(`SELECT 1 FROM site.badges WHERE id = $1`, [id]);
  if (exists.rowCount === 0) return new Response("No such badge", { status: 404 });

  // { coinPrice: N } prices the badge in the coin store (unlock_criteria, v67);
  // { coinPrice: null } takes it off sale. Supporter and mod badges can't be sold.
  if (body && "coinPrice" in body) {
    const raw = (body as { coinPrice: unknown }).coinPrice;
    const price = raw == null ? null : Math.round(Number(raw));
    if (price !== null && (!Number.isFinite(price) || price <= 0 || price > 1_000_000)) {
      return new Response("Bad price", { status: 400 });
    }
    if (price !== null) {
      const special = await pool.query(
        `SELECT 1 FROM site.badges WHERE id = $1 AND (is_subscriber OR is_mod)`, [id]
      );
      if ((special.rowCount ?? 0) > 0) return new Response("Supporter and mod badges can't be sold", { status: 400 });
    }
    await pool.query(
      `UPDATE site.badges SET unlock_criteria = $2 WHERE id = $1`,
      [id, price === null ? null : JSON.stringify({ type: "coin", price })]
    );
    return Response.json({ ok: true });
  }

  if (body?.mod === true) {
    await pool.query(`UPDATE site.badges SET is_mod = false WHERE is_mod`);
    await pool.query(`UPDATE site.badges SET is_mod = true WHERE id = $1`, [id]);
    void notifyBadgesChanged();
    return Response.json({ ok: true });
  }

  if (body?.subscriber !== true) return new Response("Nothing to do", { status: 400 });

  // Remember the outgoing subscriber badge so we can migrate holders.
  const prev = await pool
    .query(`SELECT id FROM site.badges WHERE is_subscriber LIMIT 1`)
    .catch(() => ({ rows: [] as { id: number }[] }));
  const oldId = prev.rows[0]?.id != null ? Number(prev.rows[0].id) : null;

  await pool.query(`UPDATE site.badges SET is_subscriber = false WHERE is_subscriber`);
  await pool.query(`UPDATE site.badges SET is_subscriber = true WHERE id = $1`, [id]);

  resetSubscriberBadgeCache();
  await reassignSubscriberBadge(id, oldId);
  invalidateBadgeSnapshot();
  void notifyBadgesChanged();
  return Response.json({ ok: true });
}
