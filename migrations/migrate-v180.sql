-- v180: what a sign-in pre-link must remember for a person (ROADMAP 29, after ADR 0154).
--
-- A sign-in through Twitch or Discord links that platform identity on the site at once
-- (web/app/lib/signinPrelink.ts, through claimPlatformAccount). Two things it must not forget:
--
--   site.prelink_marks  one row per (person, platform, platform account), `kind` the value:
--     'unlinked'            the person unlinked this platform account on purpose (Linked accounts →
--                           Unlink). A later sign-in never links it again; linking it by hand does,
--                           and removes the mark. Keyed by the account, not a yes/no per platform:
--                           signing in with ANOTHER account of that platform is a new proof.
--     'held_elsewhere'      the last sign-in found that account linked to another site account
--                           here (or held by a deleted account's restriction). Nothing changed;
--                           Linked accounts says so in one line.
--     'other_account_here'  the last sign-in proved a different account of that platform from the
--                           one this site account already holds. Nothing changed; said in one line.
--   A sign-in that links the platform removes that platform's two refusal marks; a refusal never
--   replaces an 'unlinked' mark. `kind` has no CHECK (v90): a junk value is harmless, a refused
--   write would forget a decision.
--   An account deletion removes the rows (accountDeletion.ts).
--
-- Idempotent: CREATE … IF NOT EXISTS.
BEGIN;

CREATE TABLE IF NOT EXISTS site.prelink_marks (
  matrix_id   TEXT NOT NULL REFERENCES site.users(matrix_id) ON DELETE CASCADE,
  platform    TEXT NOT NULL,
  platform_id TEXT NOT NULL,
  kind        TEXT NOT NULL,
  marked_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (matrix_id, platform, platform_id)
);

INSERT INTO public.schema_migrations (version, note)
VALUES (180, 'sign-in pre-link: site.prelink_marks (a deliberate unlink is remembered by account; a refused pre-link is shown once)')
ON CONFLICT DO NOTHING;

COMMIT;
