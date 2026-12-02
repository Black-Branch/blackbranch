-- v187 — Patreon pledges are credited only when Patreon says the charge is PAID (security read S9a).
--
-- The Patreon webhook used to credit every `members:pledge:create` in full — alert, support bar,
-- timer, support_events — whatever the charge did, so a pledge whose card declined was counted as
-- money. Now a pledge is credited once, on the first delivery that reports `last_charge_status`
-- 'Paid' (the create itself when the charge cleared at once; otherwise the `members:update` that
-- says so). A refund, a fraud refund or a deleted charge of the credited payment goes through the
-- same reversal path native payments use (stream.support_reversal_holds included).
--
-- stream.patreon_pledges: one row per pledge chain Patreon told us began (Patreon's member id +
-- `pledge_relationship_start`, which stays the same across upgrades and renewals). It is the
-- evidence that a later 'Paid' belongs to a NEW pledge — a renewal of a pledge whose start we never
-- saw is not credited, as before — and it remembers which charge was credited, so a refund of a
-- later renewal (never credited) reverses nothing. The ledger's unique event_id stays the
-- guarantee that a pledge is credited once.

BEGIN;

CREATE TABLE IF NOT EXISTS stream.patreon_pledges (
  member_id             TEXT        NOT NULL,
  pledge_start          TIMESTAMPTZ NOT NULL,
  first_event           TEXT        NOT NULL,
  first_charge_status   TEXT,
  seen_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  credited_at           TIMESTAMPTZ,
  credited_charge_date  TIMESTAMPTZ,
  reversed_at           TIMESTAMPTZ,
  PRIMARY KEY (member_id, pledge_start)
);

-- Every column and constraint below is added on its own, guarded, so the table ends up the same
-- however it got here (a draft of it in a local or throwaway database included).
ALTER TABLE stream.patreon_pledges ADD COLUMN IF NOT EXISTS credited_cents INTEGER;
ALTER TABLE stream.patreon_pledges ADD COLUMN IF NOT EXISTS credited_event_id TEXT;

-- A credit is a charge, its date, the amount it paid and the ledger key it was written under, all or
-- none: claimed together, so a later delivery for that charge can never credit a different amount or
-- under a different key (a pledge credited before this rule keeps its old key).
ALTER TABLE stream.patreon_pledges DROP CONSTRAINT IF EXISTS patreon_pledges_credit_has_charge;
DO $$ BEGIN
  ALTER TABLE stream.patreon_pledges ADD CONSTRAINT patreon_pledges_credit_complete CHECK (
    (credited_at IS NULL) = (credited_charge_date IS NULL) AND (credited_at IS NULL) = (credited_cents IS NULL)
    AND (credited_at IS NULL) = (credited_event_id IS NULL) AND (credited_cents IS NULL OR credited_cents > 0));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- One charge credits once per member: a patron who cancels and rejoins keeps their member record
-- and, before their access ends, their bill date — the rejoin carries the SAME paid charge.
DO $$ BEGIN
  ALTER TABLE stream.patreon_pledges ADD CONSTRAINT patreon_pledges_one_credit_per_charge UNIQUE (member_id, credited_charge_date);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;

COMMENT ON TABLE stream.patreon_pledges IS
  'Patreon pledge chains seen starting (member id + pledge_relationship_start): the evidence a later Paid charge is a new pledge, and which charge was credited. stream-api patreon-pledges.js is the only writer.';

INSERT INTO public.schema_migrations (version, note)
VALUES (187, 'stream.patreon_pledges: Patreon pledges credited only once Patreon says the charge is paid (S9a)')
ON CONFLICT DO NOTHING;

COMMIT;
