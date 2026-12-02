import { requireAdminMutation } from "@/app/lib/instanceAdminServer";
import { communityDeps } from "@/app/lib/community/communityAdminServer";
import { decideResponse } from "@/app/lib/community/outsideChangesServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/admin/community/outside — Keep or Unban a ban made outside the site, Adopt or Leave out a
// room not in the panel, or Undo (task 85). ADMIN ONLY, same-origin.
export async function POST(req: Request) {
  const admin = await requireAdminMutation(req);
  if (admin instanceof Response) return admin;
  const d = communityDeps(admin);
  return decideResponse(req, { pool: d.pool, ask: d.ask, admin });
}
