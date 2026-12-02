import { requireUser } from "@/app/lib/authGuard";
import pool from "@/lib/db";
import { sanitizeLookBlob } from "@/app/lib/settingsKeys";
import { migrateSettingsBlob } from "@/app/lib/settingsMigrate";
import { NextRequest } from "next/server";

// Account-roaming preset slots (site.setting_presets, migrate-v79). Unlike the
// per-device-class active config in /api/me/settings, presets are a single
// list shared across every device on the account — save on desktop, apply on
// phone. Each slot is a look (app/lib/lookSides.ts): the look settings, with a computer and a
// phone value of each size setting; each value is capped like the active blob's and the whole
// blob too (see PUT).

const MAX_SLOT = 4;
const MAX_NAME_LEN = 40;
const MAX_BLOB_LEN = 16384;

type PresetRow = { slot: number; name: string | null; settings: Record<string, string> };

export async function GET() {
  const matrixId = await requireUser();
  if (typeof matrixId !== "string") return matrixId;

  const { rows } = await pool.query(
    `SELECT slot, name, settings FROM site.setting_presets WHERE matrix_id = $1 ORDER BY slot`,
    [matrixId]
  );
  const presets: PresetRow[] = rows.map((r) => ({
    slot: Number(r.slot),
    name: r.name ?? null,
    settings: migrateSettingsBlob(r.settings ?? {}),
  }));
  return Response.json({ presets });
}

export async function PUT(req: NextRequest) {
  const matrixId = await requireUser();
  if (typeof matrixId !== "string") return matrixId;

  const body = await req.json().catch(() => null);
  const slot = Number(body?.slot);
  if (!Number.isInteger(slot) || slot < 1 || slot > MAX_SLOT) {
    return new Response("Bad Request", { status: 400 });
  }

  let name: string | null = null;
  if (body?.name != null) {
    if (typeof body.name !== "string" || body.name.length > MAX_NAME_LEN) {
      return new Response("Bad Request", { status: 400 });
    }
    name = body.name;
  }

  const incoming = body?.settings;
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
    return new Response("Bad Request", { status: 400 });
  }

  // A look's keys only (both device sides of a phone-value setting kept; never Behavior, Low power,
  // the phone switches or a name colour — lookSides.ts), plus a whole-blob cap.
  const clean = sanitizeLookBlob(incoming as Record<string, unknown>);
  if (JSON.stringify(clean).length > MAX_BLOB_LEN) {
    return new Response("Bad Request", { status: 400 });
  }

  const { rows } = await pool.query(
    `INSERT INTO site.setting_presets (matrix_id, slot, name, settings, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, now())
     ON CONFLICT (matrix_id, slot)
     DO UPDATE SET
       name = COALESCE($3, site.setting_presets.name),
       settings = EXCLUDED.settings,
       updated_at = now()
     RETURNING slot, name, settings`,
    [matrixId, slot, name, JSON.stringify(clean)]
  );
  const r = rows[0];
  return Response.json({ preset: { slot: Number(r.slot), name: r.name ?? null, settings: r.settings ?? {} } });
}

export async function DELETE(req: NextRequest) {
  const matrixId = await requireUser();
  if (typeof matrixId !== "string") return matrixId;

  const slot = Number(req.nextUrl.searchParams.get("slot"));
  if (!Number.isInteger(slot) || slot < 1 || slot > MAX_SLOT) {
    return new Response("Bad Request", { status: 400 });
  }

  await pool.query(
    `DELETE FROM site.setting_presets WHERE matrix_id = $1 AND slot = $2`,
    [matrixId, slot]
  );
  return Response.json({ ok: true });
}
