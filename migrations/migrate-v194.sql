-- v194: a refused support-ledger credit can be marked "settled by hand" (task 108).
--
-- A credit stream-api refused (site.ledger_credits.refused_at, v193: a 4xx to the card itself) was
-- listed in Admin Panel → Payments → Payment history for good. The admin now has two ways out of it:
-- "Send again" (refused_at cleared, the stored payload sent again with the same spendId — no schema
-- change) and "Settled by hand": the streamer dealt with the payment outside the site. That mark is
-- NOT delivered_at — the history and the owed box must never claim a delivery that did not happen —
-- so it gets its own columns: who (the admin's account id) and when.
--
-- A settled row stays refused (refused_at kept), so every reader that sends a credit — the sweep, a
-- redelivery's settle, owe() — already passes it over (they all require refused_at IS NULL), the code
-- before this migration included. Its payload (names, the message) is dropped when it is settled,
-- as a delivered row's is: nothing will ever send it again, the history shows the money columns
-- only, and an account erase then has nothing of the person left on it. So the payload CHECK now
-- also allows a settled row with no payload.
--
-- Additive: two nullable columns, one CHECK loosened, one CHECK added (dropped first if there, so a
-- re-run puts the current text in place). Existing rows: settled_at and
-- settled_by NULL (nothing settled yet); every existing row satisfies both CHECKs.
--
-- 🔴 ORDER: apply BEFORE deploying the task-108 web (it reads settled_at in the sweep, the owed box
-- and the history; without the column those queries fail). The web before task 108 never reads the
-- new columns and keeps working on this schema.

BEGIN;

ALTER TABLE site.ledger_credits ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ;
ALTER TABLE site.ledger_credits ADD COLUMN IF NOT EXISTS settled_by TEXT;

-- An owed row carries what to send; a delivered or a settled one need not.
ALTER TABLE site.ledger_credits DROP CONSTRAINT IF EXISTS ledger_credits_payload_check;
ALTER TABLE site.ledger_credits ADD CONSTRAINT ledger_credits_payload_check
  CHECK (payload IS NOT NULL OR delivered_at IS NOT NULL OR settled_at IS NOT NULL);

-- Only a refused credit is settled by hand (the action asks that it is not delivered too), and always by
-- someone. A delivery that lands AFTER it was settled (a send in flight when another path refused it and
-- the admin settled it) is recorded as what it is: delivered_at set beside settled_at — both happened.
ALTER TABLE site.ledger_credits DROP CONSTRAINT IF EXISTS ledger_credits_settled_check;
ALTER TABLE site.ledger_credits ADD CONSTRAINT ledger_credits_settled_check
  CHECK (settled_at IS NULL OR (refused_at IS NOT NULL AND settled_by IS NOT NULL));

COMMENT ON COLUMN site.ledger_credits.settled_at IS
  'v194: an admin marked this refused credit settled by hand (dealt with outside the site). Not a delivery; never sent again. delivered_at beside it: a send already in flight landed after.';
COMMENT ON COLUMN site.ledger_credits.settled_by IS
  'v194: the account id of the admin who marked it settled by hand.';

INSERT INTO public.schema_migrations (version, note)
VALUES (194, 'site.ledger_credits.settled_at/settled_by: a refused support-ledger credit settled by hand, never sent again')
ON CONFLICT DO NOTHING;

COMMIT;
