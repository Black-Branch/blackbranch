-- v192 — "Link Patreon" (task 71): the Patreon creator token the site keeps renewed, the Patreon
-- inbox's retry columns, and an account deletion's current attempt.
--
-- A linked patron's membership is read from Patreon with the CREATOR's token (the campaign's own
-- members, read-only), never with the patron's: the patron's token proves who they are once and is
-- thrown away. Patreon renews a creator token by its refresh token and hands back a NEW refresh
-- token each time (the old one stops working), so the renewed pair must be kept somewhere the next
-- renewal reads — not the install setting, which holds only the first refresh token the owner
-- pasted. One row per service; the tokens are encrypted with the key that seals the platform
-- tokens (web tokenCrypto.ts, TOKEN_ENC_KEY). `seed_hash` is the SHA-256 of the setting's refresh
-- token the row was started from: a different one pasted later starts the row again from it.

BEGIN;

CREATE TABLE IF NOT EXISTS site.provider_tokens (
  provider      TEXT        PRIMARY KEY,
  access_token  TEXT,
  refresh_token TEXT,
  expires_at    TIMESTAMPTZ,
  seed_hash     TEXT,
  refreshed_at  TIMESTAMPTZ,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- A renewal in flight (one at a time across processes; its Patreon call holds no lock).
ALTER TABLE site.provider_tokens ADD COLUMN IF NOT EXISTS renewing_until TIMESTAMPTZ;

DO $$ BEGIN
  ALTER TABLE site.provider_tokens ADD CONSTRAINT provider_tokens_provider_check CHECK (provider IN ('patreon'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The Patreon inbox (site.subscription_events, provider 'patreon'): a row whose member cannot be read
-- right now is tried again later with a growing wait, so it never holds up the rows behind it; after
-- the last try it is given up on (outcome 'failed:gave up', a journal line, a count on the Admin card).
ALTER TABLE site.subscription_events ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE site.subscription_events ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;

-- An account deletion's current ATTEMPT (config/deletion-in-progress.mjs): web stamps its start, under
-- the account's viewer lock, before the stream erase, and its end — with an outcome — when it fails or
-- when the site erase commits. While an attempt is in progress nothing writes about the person's
-- Patreon (a payment is answered 503 with nothing written and Patreon redelivers it; a link or a
-- membership write is refused). `stall_notified_at`: the hourly
-- check told the operator this attempt stopped partway (once per attempt).
ALTER TABLE site.account_deletions ADD COLUMN IF NOT EXISTS attempt_started_at TIMESTAMPTZ;
ALTER TABLE site.account_deletions ADD COLUMN IF NOT EXISTS attempt_ended_at TIMESTAMPTZ;
ALTER TABLE site.account_deletions ADD COLUMN IF NOT EXISTS attempt_outcome TEXT;
ALTER TABLE site.account_deletions ADD COLUMN IF NOT EXISTS stall_notified_at TIMESTAMPTZ;
-- Each attempt's own id: its end names it, and is a no-op for any other attempt.
ALTER TABLE site.account_deletions ADD COLUMN IF NOT EXISTS attempt_id TEXT;

-- An Unlink is ONE durable intent (web subscriptions/patreon.ts): it marks the link first; a link so
-- marked resolves to nobody; the stream side is separated; then the row goes. A restart between the
-- steps leaves the mark, and the site finishes it (and the panel offers Unlink again).
ALTER TABLE site.subscription_accounts ADD COLUMN IF NOT EXISTS unlinking_at TIMESTAMPTZ;

COMMENT ON TABLE site.provider_tokens IS
  'v192: a service''s creator/owner token pair the site keeps renewed (Patreon: the campaign''s members are read with it). Encrypted (web tokenCrypto.ts). web/app/lib/patreonApi.ts is the only writer.';

INSERT INTO public.schema_migrations (version, note)
VALUES (192, 'site.provider_tokens: the Patreon creator token the site keeps renewed (Link Patreon)')
ON CONFLICT DO NOTHING;

COMMIT;
