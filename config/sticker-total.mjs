// A sticker's total points — ONE rule, two writers (task 113):
//   stream-api: a boost's delivery stores it on the sticker's row and broadcasts it (money.js);
//   web: a boost whose delivery was refused or failed drops its reservation and stores it again
//        (app/api/points/spend/sticker-boost/route.ts).
// The total is the size baseline plus every boost that STANDS (site.sticker_boosts: a reservation is
// written before its delivery and deleted when the delivery provably failed), read at the write and
// under the sticker's own lock (pg_advisory_xact_lock(<the sticker's id>), the web reserve's lock). So it
// never depends on the order deliveries arrive in, and a refunded boost leaves no points behind.
// The baseline is a SIZE, not a price: a never-boosted sticker is drawn as `BASE` points.
//
// Do not import this file from a package: each carries a GENERATED, byte-identical copy
// (`node tools/gen-instance-schema.mjs`; `check:instance-schema` fails when one drifts):
//   stream-api/stickerTotal.generated.js   (CommonJS)
//   web/app/lib/stickerTotal.generated.mjs (ESM)
// So this file imports NOTHING and exports ONE name.

export const STICKER_TOTAL = {
  /** The points an unboosted sticker is drawn at. */
  BASE: 10,
  /** SQL: the sticker's lock, `id` its site.chat_messages id parameter ("$1"). */
  lockSql(id) {
    return `SELECT pg_advisory_xact_lock(${id}::bigint)`;
  },
  /** SQL expression: the sticker's total now — the baseline plus every boost that stands. */
  totalSql(id) {
    return `(${STICKER_TOTAL.BASE} + COALESCE((SELECT SUM(b.coins) FROM site.sticker_boosts b WHERE b.original_message_id = ${id}), 0))::int`;
  },
};
