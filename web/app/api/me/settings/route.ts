import { auth } from "@/auth";
import { requireUser } from "@/app/lib/authGuard";
import pool from "@/lib/db";
import { sanitizeSettingsBlob } from "@/app/lib/settingsKeys";
import { migrateSettingsBlob } from "@/app/lib/settingsMigrate";
import { HOME_LAYOUT_LS } from "@/app/lib/homeLayoutCookie";
import { NextRequest } from "next/server";

// Cross-device chat/appearance settings. localStorage is the per-device fast
// path; this endpoint is the durable copy keyed by (Matrix ID, device class)
// (site.user_settings, migrate-v33 + v79). The active config is per device
// class — desktop and mobile keep their own blob — so a font/layout change
// made on a phone doesn't clobber the desktop config (and vice versa). GET
// hydrates, PUT upserts the whole blob for the requested class.
//
// ?device_class=desktop|mobile — absent/invalid defaults to "desktop" for
// backward compatibility with callers that predate this param.

const DEVICE_CLASSES = new Set(["desktop", "mobile"]);

function resolveDeviceClass(req: NextRequest): "desktop" | "mobile" {
  const raw = req.nextUrl.searchParams.get("device_class");
  return DEVICE_CLASSES.has(raw ?? "") ? (raw as "desktop" | "mobile") : "desktop";
}

export async function GET(req: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ settings: null, authed: false });
  const deviceClass = resolveDeviceClass(req);
  // Your name colour rides along from the ACCOUNT (site.users), never from this class's blob: a
  // copy in each blob went stale (#245). `color: null` = the default colour.
  const { rows } = await pool.query(
    `SELECT s.settings, u.username_color
       FROM site.users u
       LEFT JOIN site.user_settings s ON s.matrix_id = u.matrix_id AND s.device_class = $2
      WHERE u.matrix_id = $1`,
    [session.user.id, deviceClass]
  ).catch(() => ({ rows: [] as { settings: Record<string, unknown> | null; username_color: string | null }[] }));
  const row = rows[0];
  return Response.json({
    settings: row?.settings ? migrateSettingsBlob(row.settings) : null,
    // Absent (not null) when the read failed: the page then keeps the colour it has.
    ...(row ? { color: row.username_color ?? null } : {}),
    authed: true,
  });
}

export async function PUT(req: NextRequest) {
  const matrixId = await requireUser();
  if (typeof matrixId !== "string") return matrixId;

  const deviceClass = resolveDeviceClass(req);
  const body = await req.json().catch(() => null);
  const incoming = body?.settings;
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
    return new Response("Bad Request", { status: 400 });
  }

  // Whitelist + coerce (shared with the presets route — see settingsKeys.ts).
  const clean = sanitizeSettingsBlob(incoming as Record<string, unknown>);

  // The blob is replaced — except Home's layout (home_grid, task 102): a blob that does not carry
  // it (a page from before the grid knows no such key) keeps the stored one, so an old page's save
  // never takes a person's arrangement away. A blob that carries it ("" = the site's) replaces it.
  await pool.query(
    `INSERT INTO site.user_settings (matrix_id, device_class, settings, updated_at)
     VALUES ($1, $2, $3::jsonb, now())
     ON CONFLICT (matrix_id, device_class)
     DO UPDATE SET settings = EXCLUDED.settings || CASE WHEN EXCLUDED.settings ? $4 OR NOT user_settings.settings ? $4 THEN '{}'::jsonb ELSE jsonb_build_object($4::text, user_settings.settings -> $4) END, updated_at = now()`,
    [matrixId, deviceClass, JSON.stringify(clean), HOME_LAYOUT_LS]
  );
  return Response.json({ ok: true });
}
