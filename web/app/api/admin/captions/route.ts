import { requireAdminResponse } from "@/app/lib/instanceAdminServer";
import { streamApiFetch } from "@/app/lib/streamApi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/admin/captions — the Live subtitles card: this stream's subtitle translation cost so far
// and its cap, and the last stream's after-stream text cost and its cap (stream-api captions.js). ADMIN ONLY. `on: false` while the module is off (its
// routes are not mounted).
export async function GET() {
  const admin = await requireAdminResponse();
  if (admin instanceof Response) return admin;
  const headers = { "Cache-Control": "no-store" };
  let res: Response;
  try { res = await streamApiFetch("/captions/translate", { cache: "no-store" }); } catch {
    return Response.json({ error: "the chat service did not answer" }, { status: 502, headers });
  }
  if (res.status === 404) return Response.json({ on: false }, { headers });
  const body = (await res.json().catch(() => null)) as { spentUsd?: unknown; capUsd?: unknown; capped?: unknown; priced?: unknown; after?: { spentUsd?: unknown; capUsd?: unknown } | null } | null;
  if (!res.ok || typeof body?.spentUsd !== "number" || typeof body.capUsd !== "number") {
    return Response.json({ error: `the chat service answered ${res.status}` }, { status: 502, headers });
  }
  // The after-stream text's spend on the last stream with a transcript; null when there is none.
  const a = body.after;
  const after = a && typeof a.spentUsd === "number" && typeof a.capUsd === "number" ? { spentUsd: a.spentUsd, capUsd: a.capUsd } : null;
  return Response.json({ on: true, spentUsd: body.spentUsd, capUsd: body.capUsd, capped: body.capped === true, priced: body.priced === true, after }, { headers });
}
