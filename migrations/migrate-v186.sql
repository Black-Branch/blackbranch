-- v186: how a chat pin ended (Home's Highlights, task 63).
--
--   site.pinned_messages.ended_by   NULL while the pin is up; set by every path that ends one:
--       'replaced'  a new pin took its place (api/chat/pin POST, the crowd auto-pin in api/chat/vote)
--       'expired'   a crowd pin ran its time (api/chat/pin expireAutoPinIfDue)
--       'takedown'  a moderator unpinned it, its message stopped being visible, or its author's
--                   account was deleted (api/chat/pin DELETE and GET, lib/accountDeletion.ts)
--   Read by Home's Highlights (lib/homeHighlights.ts): a message with a pin that was taken down —
--   or that ended before this column existed (NULL and not active) — is never shown there. No
--   backfill: how an old pin ended cannot be known from its timing, so old ended pins stay out.
--
-- Nothing existing changes meaning. Idempotent.
BEGIN;

ALTER TABLE site.pinned_messages ADD COLUMN IF NOT EXISTS ended_by text;

DO $$ BEGIN
  ALTER TABLE site.pinned_messages ADD CONSTRAINT pinned_messages_ended_by_check
    CHECK (ended_by IS NULL OR (ended_by IN ('replaced', 'expired', 'takedown') AND NOT active));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMENT ON COLUMN site.pinned_messages.ended_by IS
  'How the pin ended: replaced | expired | takedown; NULL while active (and on pins that ended before v186). Home''s Highlights shows only active, replaced and expired pins.';

INSERT INTO public.schema_migrations (version, note)
VALUES (186, 'pinned_messages.ended_by: how a pin ended, so Home''s Highlights never shows one a moderator took down')
ON CONFLICT DO NOTHING;

COMMIT;
