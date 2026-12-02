// A money credit's /chat/event body with a person taken off it — ONE rule, two readers (task 108):
//   web: "Delete my account" edits every credit still owed or refused (ledgerCredits.ts
//        eraseFromLedgerCredits), and a send to an account being deleted goes out without them
//        (ledgerCredits.ts current());
//   stream-api: /chat/event credits a body naming an account being deleted, or deleted, as nobody's
//        (money.js), under the deletion's own lock, so no interleaving puts the name back after the
//        stream-side erase.
// The money stays — kind, spendId, amount, currency, netUsd, paidAt, count, months, tier — so the
// credit still lands once, as an anonymous one. A tip's donor/payer/look/message and a sub's
// subscriber become "Anonymous" with no account, a gift's gifter likewise: stream-api reads a name
// "Anonymous" with no account as nobody's (money.js supportPlatformId), never pooling them. Their
// entry in a gift's recipients becomes "Deleted account" IN PLACE, never dropped: a direct gift with
// no recipient credits nothing.
//
// Do not import this file from a package: each carries a GENERATED, byte-identical copy
// (`node tools/gen-instance-schema.mjs`; `check:instance-schema` fails when one drifts):
//   stream-api/erasedPayer.generated.js   (CommonJS)
//   web/app/lib/erasedPayer.generated.mjs (ESM)
// So this file imports NOTHING and exports ONE name.

export const ERASED_PAYER = {
  /** Every account a money body names (donor, payer, gifter, subscriber, recipients), once each. */
  named(body) {
    const b = body && typeof body === "object" ? body : {};
    const ids = [b.donorMatrixId, b.payerMatrixId, b.gifterMatrixId, b.subscriberMatrixId,
      ...(Array.isArray(b.recipients) ? b.recipients.map((r) => (r && typeof r === "object" ? r.matrixId : null)) : [])];
    return [...new Set(ids.filter((x) => typeof x === "string" && x !== ""))];
  },

  /** `body` with the account `matrixId` taken off it (a new object; the same one when it is not on
   *  it). `paidBy`: the credit is this account's own payment even where the body names no account —
   *  an anonymous tip carries their words (its message) without their id (the payment row knows). */
  scrub(body, matrixId, paidBy = false) {
    if (!body || typeof body !== "object" || typeof matrixId !== "string" || matrixId === "") return body;
    let out = body;
    const set = (patch) => { out = { ...out, ...patch }; };
    if (body.kind === "donation" && (paidBy || body.donorMatrixId === matrixId || body.payerMatrixId === matrixId)) {
      set({ donor: "Anonymous", donorMatrixId: null, payerMatrixId: null, anonymous: true, tipIdentity: "plain",
        usernameColor: null, usernameStyle: null, message: null });
    }
    if (body.kind === "gift") {
      if (paidBy || body.gifterMatrixId === matrixId) {
        set({ gifter: "Anonymous", gifterMatrixId: null, gifterColor: null, usernameStyle: null, anonymous: true });
      }
      if (Array.isArray(body.recipients) && body.recipients.some((r) => r && r.matrixId === matrixId)) {
        set({ recipients: body.recipients.map((r) => (r && r.matrixId === matrixId ? { name: "Deleted account", matrixId: null } : r)) });
      }
    }
    if (body.kind === "sub" && (paidBy || body.subscriberMatrixId === matrixId)) {
      set({ subscriber: "Anonymous", subscriberMatrixId: null, usernameColor: null, usernameStyle: null });
    }
    return out;
  },
};
