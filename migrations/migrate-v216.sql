-- v216: the bot's own Twitch account, connected in the Admin Panel. Its token pair is one more row of
-- site.provider_tokens (v192), provider 'twitch-bot', sealed as every token there is and renewed by the
-- site; the chat reader asks the site for the current access token. The account's name comes from
-- Twitch, never from a typed value.
--   connected_at  when the account was connected: which connection a row is. Every write a renewal
--                 makes names it, so a late one cannot overwrite a new connection.
--   refused_at    Twitch refused to renew the pair: nothing asks again until the account is reconnected.

BEGIN;

ALTER TABLE site.provider_tokens DROP CONSTRAINT IF EXISTS provider_tokens_provider_check;
ALTER TABLE site.provider_tokens ADD CONSTRAINT provider_tokens_provider_check
  CHECK (provider IN ('patreon', 'twitch-bot'));

ALTER TABLE site.provider_tokens ADD COLUMN IF NOT EXISTS account_id text;
ALTER TABLE site.provider_tokens ADD COLUMN IF NOT EXISTS account_name text;
ALTER TABLE site.provider_tokens ADD COLUMN IF NOT EXISTS connected_at timestamptz;
ALTER TABLE site.provider_tokens ADD COLUMN IF NOT EXISTS refused_at timestamptz;

COMMENT ON TABLE site.provider_tokens IS
  'A service''s token pair the site keeps renewed, one row per service, encrypted (web tokenCrypto.ts). patreon: the campaign''s members are read with it (web/app/lib/patreonApi.ts writes it). twitch-bot: the bot''s own Twitch account, which reads and writes chat (web/app/lib/twitchBot.ts writes it).';

INSERT INTO public.schema_migrations (version, note)
VALUES (216, 'the bot''s own Twitch account: provider_tokens takes twitch-bot; account_id, account_name, connected_at, refused_at')
ON CONFLICT DO NOTHING;

COMMIT;
