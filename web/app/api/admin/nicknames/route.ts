import pool from "@/lib/db";
import { requireAdmin } from "@/app/lib/admin";
import { nicknamesResponse, setNicknameResponse } from "@/app/lib/adminNicknameServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Admin nicknames (ADR 0148) — admins only, both verbs; a moderator or a viewer gets 403.
// GET → { nicknames: { [matrixId | canonicalId]: nickname } } — the only way a nickname leaves the server.
// POST {matrixId | canonicalId, nickname | null} — set, or clear with null; one Mod history row each.
// Handlers: app/lib/adminNicknameServer.ts.
const query = (sql: string, params: unknown[]) => pool.query(sql, params);

export async function GET() {
  return nicknamesResponse({ admin: () => requireAdmin(), query });
}

export async function POST(req: Request) {
  return setNicknameResponse(req, { admin: () => requireAdmin(), query });
}
