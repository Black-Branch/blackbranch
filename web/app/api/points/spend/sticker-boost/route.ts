import pool from "@/lib/db";
import { requireUser } from "@/app/lib/authGuard";
import { debitCoins, refundCoins } from "@/app/lib/coinsServer";
import { STICKER_BASE_COINS, stickerBoostMax } from "@/app/lib/coins";
import { storePricing } from "@/app/lib/storePricingServer";
import { deliverChatEvent } from "@/app/lib/chatEventDelivery";
import { notifyStickerTotal, releaseStickerBoost } from "@/app/lib/stickerBoostRelease";
import { STICKER_TOTAL } from "@/app/lib/stickerTotal.generated.mjs";
import { createCooldown } from "@/app/lib/rateLimit";
import { NextRequest } from "next/server";

export const runtime = "nodejs";

// Per-user cooldown, mirroring the sibling /spend/sticker route. A boost re-pops
// the OBS overlay, so without this a single viewer could re-trigger the on-stream
// sticker as fast as they can issue requests. Slightly looser than the 7s send
// cooldown — boosting an existing sticker is a smaller interruption than a new one.
const userCooldown = createCooldown(5_000);

// A boost must cost at least the advertised price. Accepting `requested` on
// `> 0` alone would let a 1-point request buy a full overlay pop —
// on-stream griefing for a hundredth of the intended price. The ceiling is a
// sanity bound on a single call; the size limit is the sticker's own
// (stickerBoostMax, checked below against its boosts so far).
// A ceiling on ONE call, not on the cumulative total. Expressed as a fixed
// amount (1,000 points) rather than a multiple of the live
// floor, so raising the floor between streams cannot quietly raise the most a
// single tap can spend.
const BOOST_MAX_PER_CALL = 1_000;

type StickerCard = {
  emoteName?: string;
  emoteUrl?: string;
  username?: string;
  senderMatrixId?: string | null;
  usernameColor?: string | null;
  usernameStyle?: object | null;
};

// POST /api/points/spend/sticker-boost { originalMessageId, amount?, spendId }
// → { ok, balance, charged, cumulative }
//
// Escalates an EXISTING sticker send — bigger, moved to the bottom of the feed
// — for an extra currency spend (migrate-v70). One row for the sticker's whole
// life: stream-api updates it in place and broadcasts a `stickerMove` (never
// a second row — no duplicate). A boost may spend at most the growth the
// sticker has left before STICKER_BOOST_CAP, never less than the floor
// (stickerBoostMax): at its largest a boost is a re-post at the floor. More is
// refused with `past_max` and charges nothing — before the debit, and again
// under the sticker's lock (another boost may have landed in between; then
// the debit is refunded in full). A retried spendId skips the first check: its
// own first attempt may be what took the sticker to its largest.
export async function POST(req: NextRequest) {
  const matrixId = await requireUser();
  if (typeof matrixId !== "string") return matrixId;

  const body = await req.json().catch(() => null) as
    { originalMessageId?: unknown; amount?: unknown; spendId?: unknown } | null;
  const messageId = Number(body?.originalMessageId);
  const spendId = typeof body?.spendId === "string" ? body.spendId.slice(0, 64) : "";
  // The boost floor is a FLOOR ON A VARIABLE AMOUNT, not a price: the viewer
  // picks what to spend and is charged exactly that, so there is no
  // expectedPrice guard here — there is no price to disagree about. What the
  // table supplies is the minimum (and the popover's step).
  const floor = await storePricing.getPrice("sticker_boost");
  if (floor === null) {
    return Response.json({ error: "price_unavailable", price: null }, { status: 503 });
  }
  // No amount: the floor. Any other value must be a whole number of points, exactly as sent: a
  // string, a fraction or a list is refused (charging nothing), never rounded into a charge. The
  // boost control only ever sends whole numbers.
  const raw = body?.amount;
  const requested = raw === undefined ? floor : typeof raw === "number" && Number.isSafeInteger(raw) ? raw : 0;
  if (!Number.isInteger(messageId) || messageId <= 0 || spendId.length < 8 || requested <= 0) {
    return new Response("Bad Request", { status: 400 });
  }
  // Clamp into [price, max] rather than trusting the client's amount. Reject a
  // request below the advertised price instead of silently charging more than
  // was asked for — a surprise overcharge is worse than a refusal.
  if (requested < floor || requested > BOOST_MAX_PER_CALL) {
    return Response.json(
      { error: "bad_amount", min: floor, max: BOOST_MAX_PER_CALL },
      { status: 400 }
    );
  }

  const cooldownMs = userCooldown.remainingMs(matrixId);
  if (cooldownMs > 0) {
    return Response.json(
      { error: "throttled", retryAfterSeconds: Math.ceil(cooldownMs / 1000) },
      { status: 429 }
    );
  }

  const { rows } = await pool.query<{ event_kind: string | null; event_json: StickerCard | null }>(
    `SELECT event_kind, event_json FROM site.chat_messages WHERE id = $1`,
    [messageId]
  );
  const card = rows[0]?.event_json;
  if (rows[0]?.event_kind !== "sticker" || !card?.emoteUrl) {
    return Response.json({ error: "not_a_sticker" }, { status: 404 });
  }

  const charge = requested;

  // The size limit, before any points move (task 109). The sticker's points so far, and whether this
  // spendId was already debited (a retry is answered by the debit's replay below, never refused).
  const { rows: pre } = await pool.query<{ total: string; seen: boolean }>(
    `SELECT COALESCE(SUM(coins), 0) AS total,
            EXISTS (SELECT 1 FROM site.coin_ledger WHERE kind = 'spend' AND ref = $2) AS seen
       FROM site.sticker_boosts WHERE original_message_id = $1`,
    [messageId, spendId]
  );
  if (!pre[0]?.seen) {
    const cumulative = STICKER_BASE_COINS + Number(pre[0]?.total ?? 0);
    const max = stickerBoostMax(cumulative, floor);
    // The sticker's real total rides the answer: the control's own copy can be older (it is what
    // the last broadcast said), and it takes this one.
    if (charge > max) return Response.json({ error: "past_max", min: floor, max, cumulative }, { status: 409 });
  }

  const debit = await debitCoins({
    matrixId, amount: charge, sink: "sticker_boost", ref: spendId, meta: { originalMessageId: messageId },
  });
  if (!debit.ok) return Response.json({ error: "insufficient_coins" }, { status: 402 });
  if (debit.replay) return Response.json({ ok: true, balance: debit.balance });
  // Arm only on a real (non-replay) debit, so a retried spendId is not punished.
  userCooldown.arm(matrixId);

  // Reserve the boost and compute the running total ATOMICALLY.
  //
  // Summing the existing boosts and inserting later would let two concurrent
  // boosts on the same sticker both read the same stale total and both
  // broadcast it, so the on-stream sticker would render SMALLER than the points
  // actually spent — the viewer paying for growth they never saw.
  //
  // pg_advisory_xact_lock serializes boosts per-sticker (and only per-sticker),
  // so the read and the insert cannot interleave. The row is written here rather
  // than after the effect so the total is authoritative at broadcast time; if the
  // effect then fails we delete it below, preserving the "never persist a no-op"
  // shape every other coin sink uses.
  //
  // The original send counts as the starting balance toward the size cap — a
  // never-boosted sticker is already "10 of 250".
  let newCumulative: number;
  let boostRowId: number;
  let pastMax: number | null = null;
  let pastCumulative = 0;
  const client = await pool.connect();
  // A failed ROLLBACK leaves the transaction's end unconfirmed: release(err) destroys the connection.
  let rollbackErr: Error | null = null;
  try {
    await client.query("BEGIN");
    await client.query(STICKER_TOTAL.lockSql("$1"), [messageId]);
    const { rows: sumRows } = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(coins), 0) AS total FROM site.sticker_boosts WHERE original_message_id = $1`,
      [messageId]
    );
    const before = STICKER_BASE_COINS + Number(sumRows[0]?.total ?? 0);
    // The limit again, under the lock: another boost may have landed since the check above.
    const max = stickerBoostMax(before, floor);
    if (charge > max) {
      pastMax = max;
      pastCumulative = before;
      throw new Error("past_max");
    }
    newCumulative = before + charge;
    const ins = await client.query<{ id: number }>(
      `INSERT INTO site.sticker_boosts (original_message_id, booster_matrix_id, coins)
       VALUES ($1, $2, $3) RETURNING id`,
      [messageId, matrixId, charge]
    );
    boostRowId = ins.rows[0]!.id;
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch((re: Error) => { rollbackErr = re; });
    if (pastMax === null) console.error("[spend/sticker-boost] reserve failed:", e);
    await refundCoins({ matrixId, amount: charge, ref: spendId, meta: { reason: pastMax === null ? "reserve failed" : "past the sticker's largest size" } })
      .catch((err) => console.error("[spend/sticker-boost] refund failed:", err));
    // The boost did not happen: the wait it armed is lifted, so the viewer can try again at once.
    userCooldown.release(matrixId);
    if (pastMax !== null) return Response.json({ error: "past_max", min: floor, max: pastMax, cumulative: pastCumulative }, { status: 409 });
    return Response.json({ error: "boost_failed" }, { status: 500 });
  } finally {
    client.release(rollbackErr ?? undefined);
  }
  const delivery = await deliverChatEvent({
    kind: "sticker_boost",
    originalMessageId: messageId,
    username: card.username,
    senderMatrixId: card.senderMatrixId,
    usernameColor: card.usernameColor,
    usernameStyle: card.usernameStyle,
    emoteName: card.emoteName,
    emoteUrl: card.emoteUrl,
    coins: charge,
    boostCoins: newCumulative,
    spendId,
    spendAttempt: debit.spendRowId, // this debit's ledger row (coinsServer.ts DebitResult)
  });
  if (delivery.outcome === "unconfirmed") {
    // NO refund and the reservation row STAYS — the boost may have credited
    // the bar and broadcast the move already; releasing the reservation would
    // understate every future boost's cumulative for a boost that DID appear
    // (see chatEventDelivery.ts).
    console.error("[spend/sticker-boost] unconfirmed delivery — coins kept, spendId:", spendId);
    return Response.json({ error: "boost_unconfirmed" }, { status: 502 });
  }
  if (delivery.outcome !== "delivered") {
    // The reservation above already persisted the boost row so the broadcast total
    // would be authoritative. The effect provably failed, so drop it — otherwise it
    // would inflate every future boost's cumulative for a boost that never appeared.
    // The sticker's stored total is written again from the boosts that still stand: one delivered
    // while this one was reserved counted it (task 113).
    const changed = await releaseStickerBoost(pool, boostRowId, messageId)
      .catch((e) => { console.error("[spend/sticker-boost] failed to release reservation:", boostRowId, e); return false; });
    await refundCoins({ matrixId, amount: charge, ref: spendId,
      meta: { reason: delivery.outcome === "refused" ? `refused_${delivery.status}` : "stream-api unreachable" } })
      .catch((e) => console.error("[spend/sticker-boost] refund failed:", e));
    // After the refund, and only when the stored total changed: stream-api's buffered copy and every
    // live viewer still show the size the last broadcast gave. Its failure is logged, nothing more.
    if (changed) await notifyStickerTotal(messageId)
      .catch((e) => console.error("[spend/sticker-boost] could not tell stream-api the sticker's size:", (e as Error).message));
    userCooldown.release(matrixId);
    return Response.json({ error: "boost_failed" }, { status: 502 });
  }

  return Response.json({ ok: true, balance: debit.balance, charged: charge, cumulative: newCumulative });
}
