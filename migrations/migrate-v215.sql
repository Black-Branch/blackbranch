-- v215: the tier system's second push. Two additive changes:
--   1. `youtube` joins the services a subscription record can come from (a linked YouTube account
--      whose chat line carried the member badge; web/app/lib/subscriptions/). twitch and kick have
--      been allowed since v161.
--   2. A channel's "supporters" rule can name a tier: see_tier / post_tier hold a tier id of the
--      `billing.tiers` setting, meaning that tier and every tier above it. NULL = as before: every
--      tier that carries the Tier rooms perk. Read only while the rule beside it is 'supporters'.

BEGIN;

ALTER TABLE site.subscription_records DROP CONSTRAINT IF EXISTS subscription_records_provider_check;
ALTER TABLE site.subscription_records ADD CONSTRAINT subscription_records_provider_check
  CHECK (provider = ANY (ARRAY['stripe'::text, 'paypal'::text, 'patreon'::text, 'kofi'::text, 'twitch'::text, 'kick'::text, 'youtube'::text]));

ALTER TABLE site.community_rooms ADD COLUMN IF NOT EXISTS see_tier text;
ALTER TABLE site.community_rooms ADD COLUMN IF NOT EXISTS post_tier text;

COMMENT ON COLUMN site.community_rooms.see_tier IS
  'With see_rule supporters: the lowest tier (an id of billing.tiers) that sees the channel. NULL = every tier carrying the rooms perk.';
COMMENT ON COLUMN site.community_rooms.post_tier IS
  'With post_rule supporters: the lowest tier (an id of billing.tiers) that posts in the channel. NULL = every tier carrying the rooms perk.';

INSERT INTO public.schema_migrations (version, note)
VALUES (215, 'youtube as a subscription record''s service; a channel''s tier: community_rooms.see_tier, post_tier')
ON CONFLICT DO NOTHING;

COMMIT;
