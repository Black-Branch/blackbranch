-- v178: the tip page's "Hide my username styling" checkbox (ADR 0150).
--
--   site.users.tip_hide_styling  the signed-in tipper's remembered choice: the box starts ticked
--                                next time. Per ACCOUNT (not per device: the settings blob in
--                                site.user_settings is per device class). Default off.
--   site.donations.hide_styling  the choice carried by one PayPal tip from its order to its capture
--                                (a Stripe tip carries it in the Checkout Session's metadata). A
--                                PRESENTATION flag only: the capture handler reads it to send the
--                                card plain (web/app/lib/tipCardIdentity.ts). No amount, take-home,
--                                ledger row or support_events column reads it; the row keeps its
--                                matrix_id, so refunds, statements and the admin's history still
--                                name who paid.
--
-- Idempotent: ADD COLUMN IF NOT EXISTS.
BEGIN;

ALTER TABLE site.users ADD COLUMN IF NOT EXISTS tip_hide_styling BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE site.donations ADD COLUMN IF NOT EXISTS hide_styling BOOLEAN NOT NULL DEFAULT FALSE;

INSERT INTO public.schema_migrations (version, note)
VALUES (178, 'tip "Hide my username styling": site.users.tip_hide_styling (remembered) + site.donations.hide_styling (a PayPal tip''s presentation flag)')
ON CONFLICT DO NOTHING;

COMMIT;
