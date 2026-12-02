-- v189: who a Discord bridge account is (task 70, ADR 0158 "what a Discord link joins").
--
--   site.discord_puppets  one row per Discord user the site has asked the bridge about: the Matrix
--                         account the bridge made for that Discord user (Out Of Your Element's `sim`
--                         table, read through the bridge's door, install/ooye/door.js /v1/sims).
--                         A bridge FACT, not a link: who the person is comes only from the person's
--                         own Discord link (site.accounts provider 'discord', proved by Discord's
--                         sign-in), or from the restriction a deleted account left on that Discord
--                         id (stream.erased_restrictions). Deleting a link leaves this row nobody's.
--                         The row goes with the link (unlink, account deletion) unless a live
--                         restriction still names the Discord id.
--
-- Nothing existing changes meaning. Idempotent: IF NOT EXISTS.
BEGIN;

CREATE TABLE IF NOT EXISTS site.discord_puppets (
  discord_id  text PRIMARY KEY CHECK (discord_id ~ '^[0-9]{17,20}$'),
  puppet_mxid text NOT NULL UNIQUE CHECK (puppet_mxid ~ '^@[^:[:space:]]{1,255}:[^[:space:]]{1,255}$'),
  seen_at     timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE site.discord_puppets IS
  'The Discord bridge''s Matrix account for a Discord user (OOYE sim, via the door). Who it IS comes only from site.accounts provider discord (or a deleted account''s stream.erased_restrictions row). v189, task 70.';

INSERT INTO public.schema_migrations (version, note)
VALUES (189, 'discord puppets: the bridge''s Matrix account for a Discord user, joined to a person only through their Discord link')
ON CONFLICT DO NOTHING;

COMMIT;
