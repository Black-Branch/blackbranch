// The money hold (task 79; the journal's rules and its file format are in config/money-journal.mjs).
//
// While an update has the front door closed — by an updater whose release replays (door/journal) —
// every money ingress of this service, AFTER its own check of the sender, keeps the event here instead
// of writing the ledger: Ko-fi and Patreon (webhooks.js), the Streamlabs socket (webhooks.js), and
// POST /alert, which stream-ingest's Twitch, Kick and YouTube readers post to (money.js). The ledger's
// one writer refuses while the door is closed too (alert.js fireStreamEffects): a path this list
// missed fails loudly there, never writes what a rollback would erase.
//
// keep(ingress, key, fields): null when nothing is held (the door is open, or this is not a bundle
// install: no BB_DOOR_DIR / BB_MONEY_JOURNAL_DIR — the site Black Branch was cut from has neither, so
// the hold is never on there); the kept line when the event is on disk (answer the sender "ok"); a
// THROW when the door is closed and the line could not be written (answer an error: the sender sends
// it again; never "ok" for money a rollback could lose).
//
// The replay: once the door is open, every PASS_MS (and at start), each kept line is applied through
// the ingress's normal path (the appliers index.js registers), in order, once:
//   • a line is marked applied (flushed) only after its applier resolved; a crash between the two
//     re-applies it at the next start, and the ledger's durable dedup on the provider's event id makes
//     that a duplicate — no second row, no second alert;
//   • two lines with one key are one event (a redelivery, a Streamlabs history replay): the second is
//     marked "same-event" without being applied;
//   • a line whose applier throws is left for the next pass and never stops the lines after it (each
//     line is its own event, deduped on its own key); it is retried every pass until it applies, and
//     counted as waiting — shown in `blackbranch status` and the Admin Panel — meanwhile;
//   • a line in a format, or of a kind, this release cannot apply is KEPT on disk, counted and shown,
//     never applied and never dropped: a later release applies it;
//   • between two applied lines the replay waits SPACING_MS, so the alerts of thirty kept events fire
//     one after another, not in one second;
//   • a replayed line's alert that finds no alert overlay connected (the door has just opened, and the
//     overlays come back on their own retry) is held for the first one that connects (ws-hub.js
//     broadcastAlert), so the replay starts as soon as the door is open.
// When every line is applied the journal's files are removed and status.json keeps the counts.
'use strict';

const nodeFs = require('fs');
const nodePath = require('path');
const nodeCrypto = require('crypto');
const { MONEY_JOURNAL } = require('./moneyJournal.generated');

/** This service's hold: the shared implementation (config/money-journal.mjs createHold) over this
 *  process's environment and file system, its journal folder named stream-api. The options are for
 *  tests. */
function createMoneyHold({ env = process.env, fs = nodeFs, path = nodePath, crypto = nodeCrypto, ...opts } = {}) {
  return MONEY_JOURNAL.createHold({ env, fs, path, crypto, writer: 'stream-api', ...opts });
}

module.exports = { createMoneyHold };
