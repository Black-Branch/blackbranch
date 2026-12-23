import pool from "@/lib/db";
import { requireUser } from "@/app/lib/authGuard";
import { createSlidingWindowLimiter } from "@/app/lib/rateLimit";
import { recordDelivery } from "@/app/lib/deliveries";
import { heldCopyFailed } from "@/app/lib/heldCopyArm";
import { createCopyReportHandler } from "@/app/lib/twitchCopyReport";

// POST /api/chat/copy-outcome — the result of a Twitch copy the sender's own browser sent
// (twitchCopy.ts). Body: { id: <the site line's id>, ok, error?, reason?, code?, dropCode? }. Signed in,
// the sender's own recent line only, once per line, 20 a minute (twitchCopyReport.ts). 204 when taken.

const limited = createSlidingWindowLimiter(60_000, 20);
const handle = createCopyReportHandler({
  user: requireUser,
  query: (sql, params) => pool.query(sql, params),
  record: recordDelivery,
  failed: heldCopyFailed,
  limited: (matrixId) => limited(matrixId),
});

export async function POST(req: Request) {
  return handle(req);
}
