-- v193: a recorded payment's support-ledger credit is OWED until stream-api has taken it (task 96).
--
-- A card or PayPal payment reaches the support ledger (stream.support_events, the bar, the alert)
-- only through web's POST to stream-api /chat/event. That POST used to be retried in this process's
-- memory alone: a restart, a crash or a long stream-api outage between "the payment is recorded" and
-- "stream-api took it" lost the credit for good, because every redelivery of the payment returned
-- early on its own replay guard (site.donations' ON CONFLICT, the PayPal row's status) and nothing
-- else knew a credit was still owed.
--
-- One row per credit, keyed by the spendId the delivery carries (stream-api's ledger dedups on it
-- for ever: support_events.event_id is unique). Written BEFORE the provider is answered, in the same
-- transaction as the record that would otherwise hide it, so a credit the site recorded is always
-- either here or the provider redelivers it. `delivered_at` is set only when stream-api answered 2xx
-- (or a deduped replay of it); web's sweep (ledgerCredits.ts) re-sends every other row through the
-- same delivery with the same spendId. `refused_at`: stream-api judged the card itself invalid (a
-- 4xx), so it is not re-sent and the Admin Panel shows it for a by-hand fix.
--
-- `payload` is the exact /chat/event body (names, the message: what the card shows) and is set to
-- NULL once delivered — the row then only marks that the credit landed.
--
-- History: payments recorded before this migration have no row and are treated as delivered (no
-- backfill, no late alerts). Additive: the code before task 96 never reads this table.
--
-- 🔴 ORDER: apply BEFORE deploying the task-96 web: that code writes this table inside the payment
-- webhooks' transactions, and without it every card and PayPal tip webhook answers 500 (the
-- providers redeliver for about three days, so nothing is lost, but nothing is credited either).

BEGIN;

CREATE TABLE IF NOT EXISTS site.ledger_credits (
  spend_id        TEXT        PRIMARY KEY,
  kind            TEXT        NOT NULL,
  payload         JSONB,
  amount_cents    INTEGER     NOT NULL,
  currency        TEXT        NOT NULL,
  paid_at         TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '10 minutes',
  attempts        INTEGER     NOT NULL DEFAULT 0,
  last_outcome    TEXT,
  delivered_at    TIMESTAMPTZ,
  refused_at      TIMESTAMPTZ
);

DO $$ BEGIN
  ALTER TABLE site.ledger_credits ADD CONSTRAINT ledger_credits_kind_check CHECK (kind IN ('donation', 'gift', 'sub'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE site.ledger_credits ADD CONSTRAINT ledger_credits_spend_id_check CHECK (length(spend_id) BETWEEN 1 AND 200);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- An owed row carries what to send; a delivered one need not.
DO $$ BEGIN
  ALTER TABLE site.ledger_credits ADD CONSTRAINT ledger_credits_payload_check CHECK (payload IS NOT NULL OR delivered_at IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The sweep's read: the credits still owed, by when they are next due.
CREATE INDEX IF NOT EXISTS ledger_credits_owed ON site.ledger_credits (next_attempt_at)
  WHERE delivered_at IS NULL AND refused_at IS NULL;

COMMENT ON TABLE site.ledger_credits IS
  'v193: one row per recorded payment''s support-ledger credit (the /chat/event spendId). Owed until delivered_at; web ledgerCredits.ts writes and sweeps it. Rows from before v193 do not exist (treated as delivered).';

INSERT INTO public.schema_migrations (version, note)
VALUES (193, 'site.ledger_credits: a recorded payment''s support-ledger credit is owed until stream-api takes it, and swept until it does')
ON CONFLICT DO NOTHING;

COMMIT;
