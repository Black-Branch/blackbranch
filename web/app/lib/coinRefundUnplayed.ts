// POST /api/internal/coins/refund-unplayed { spendId }: stream-api (refund-unplayed.js) asks for the
// coins of a paid read-aloud or sound clip back when the buyer was told it was accepted and it did not
// play. Only the live read-aloud or sound spend row with that ref is refunded, for that row's own amount and
// owner (never an amount or a person from the caller), through refundCoins, which voids the row, so a
// second call does nothing. No such row (refunded already, another kind of spend, unknown): ok, nothing
// done. Internal secret only; 401 otherwise.
import pool from "../../lib/db.ts";
import { refundCoins } from "./coinsServer.ts";
import { internalBearerOk } from "./internalSecret.ts";

export async function refundUnplayedResponse(req: Request, secret = process.env.STREAM_API_SECRET): Promise<Response> {
  if (!internalBearerOk(req.headers.get("authorization"), secret)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { spendId?: unknown } | null;
  const spendId = typeof body?.spendId === "string" ? body.spendId : "";
  if (!spendId || spendId.length > 64) return Response.json({ error: "bad_body" }, { status: 400 });
  const { rows } = await pool.query<{ matrix_id: string; amount: string }>(
    `SELECT matrix_id, -delta AS amount FROM site.coin_ledger
      WHERE kind = 'spend' AND sink IN ('tts', 'sound') AND ref = $1 LIMIT 1`,
    [spendId],
  );
  const row = rows[0];
  if (!row || !(Number(row.amount) > 0)) return Response.json({ ok: true, refunded: false });
  const r = await refundCoins({ matrixId: row.matrix_id, amount: Number(row.amount), ref: spendId, meta: { reason: "not_played" } });
  if (r.replay) {
    // refundCoins answers a replay when its own lookup found no live row, and also when that lookup
    // failed. A row still live here means nothing was refunded: answer an error, so stream-api tries again.
    const still = await pool.query(`SELECT 1 FROM site.coin_ledger WHERE kind = 'spend' AND sink IN ('tts', 'sound') AND ref = $1 LIMIT 1`, [spendId]);
    if (still.rows.length) return Response.json({ error: "not_refunded" }, { status: 503 });
  }
  return Response.json({ ok: true, refunded: !r.replay });
}
