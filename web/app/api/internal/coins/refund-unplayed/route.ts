import { refundUnplayedResponse } from "@/app/lib/coinRefundUnplayed";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/internal/coins/refund-unplayed { spendId }: a paid read-aloud or sound clip that did not
// play is given back (coinRefundUnplayed.ts). Internal secret only; 401 otherwise.
export async function POST(req: Request) {
  return refundUnplayedResponse(req);
}
