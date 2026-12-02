// A boost whose delivery provably failed (refused, or stream-api unreachable) is dropped: its
// reservation row is deleted and the sticker's stored total is written again from the boosts that
// still stand (config/sticker-total.mjs, the rule stream-api's delivery stores with), in ONE
// transaction under the sticker's own lock. Without the second write, a boost delivered while this
// one was reserved keeps this one's points on the sticker after its refund (task 113). The sticker
// is not moved: nothing new was shown. A card never boosted keeps no total (it is drawn at the
// baseline either way). The refund itself is the caller's and is not touched here.
// Resolves to whether the stored total changed: then the caller, after the refund, tells stream-api
// (notifyStickerTotal), whose buffered copy and live viewers still show the size the last broadcast
// gave (task 113b).
import type { Pool } from "pg";
import { STICKER_TOTAL } from "./stickerTotal.generated.mjs";
import { streamApiFetch } from "./streamApi.ts";

type Q = Pick<Pool, "connect">;

export async function releaseStickerBoost(pool: Q, boostRowId: number, messageId: number): Promise<boolean> {
  const client = await pool.connect();
  // A failed ROLLBACK leaves the transaction's end unconfirmed: release(err) destroys the connection.
  let rollbackErr: Error | null = null;
  try {
    await client.query("BEGIN");
    await client.query(STICKER_TOTAL.lockSql("$1"), [messageId]);
    await client.query(`DELETE FROM site.sticker_boosts WHERE id = $1`, [boostRowId]);
    const upd = await client.query(
      `UPDATE site.chat_messages
          SET event_json = event_json || jsonb_build_object('boostCoins', ${STICKER_TOTAL.totalSql("$1")})
        WHERE id = $1 AND event_kind = 'sticker' AND event_json ? 'boostCoins'
          AND event_json->'boostCoins' IS DISTINCT FROM to_jsonb(${STICKER_TOTAL.totalSql("$1")})`,
      [messageId]
    );
    await client.query("COMMIT");
    return (upd.rowCount ?? 0) > 0;
  } catch (e) {
    await client.query("ROLLBACK").catch((re: Error) => { rollbackErr = re; });
    throw e;
  } finally {
    client.release(rollbackErr ?? undefined);
  }
}

/** Tell stream-api a sticker's stored total changed: by its id only (stream-api re-reads the row and
 *  corrects its buffered copy and live viewers, stream-api/chat-mod.js POST /chat/sticker-total).
 *  Rejects on any failure; the caller catches it, so it never blocks or undoes a refund. */
export async function notifyStickerTotal(messageId: number): Promise<void> {
  const res = await streamApiFetch("/chat/sticker-total", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messageId }),
  }, 3_000);
  if (!res.ok) throw new Error(`stream-api answered ${res.status}`);
}
