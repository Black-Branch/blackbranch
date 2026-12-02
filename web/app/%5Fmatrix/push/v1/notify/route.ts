import { NextRequest } from "next/server";
import { readBodyCapped } from "@/app/lib/boundedBody";
import { matrixGatewayCall } from "@/app/lib/push/pushServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /_matrix/push/v1/notify — the Matrix Push Gateway API: a homeserver tells the site of one
// notification for a pusher the site set (a person's DM or mention). Unauthenticated by the spec:
// every call is treated as hostile (app/lib/push/matrixGateway.ts). A Matrix notification is a few
// KB; an event is at most 64 KiB, so this cap holds any real one with room.
// (`%5Fmatrix`: a folder starting with `_` is private in the App Router; this is its escaped name.)
const MAX_BODY = 96 * 1024;

export async function POST(req: NextRequest) {
  const r = await matrixGatewayCall(await readBodyCapped(req, MAX_BODY).catch(() => null));
  return Response.json(r.body, { status: r.status, headers: { "Cache-Control": "no-store" } });
}
