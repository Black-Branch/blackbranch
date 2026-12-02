-- v179: admin nicknames (ADR 0148) — a nickname an admin sets for a person, shown to admins only.
--
--   site.admin_nicknames  one row per person: their site (Matrix) account, or — for someone who
--                         chats only on a platform — their canonical stream id. Exactly one of the
--                         two keys is set. The web app writes the account key whenever the person
--                         has one (web/app/lib/adminNicknameServer.ts), and reads a row under every
--                         id the person is known by (linked platform identities too).
--                         Read only through the admin-only route /api/admin/nicknames; no socket
--                         frame and no viewer's or moderator's payload carries it.
--                         An account deletion removes the row (accountDeletion.ts).
--
-- Idempotent: CREATE … IF NOT EXISTS.
BEGIN;

CREATE TABLE IF NOT EXISTS site.admin_nicknames (
  id           BIGSERIAL PRIMARY KEY,
  matrix_id    TEXT,
  canonical_id TEXT,
  nickname     TEXT NOT NULL,
  set_by       TEXT NOT NULL,
  set_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT admin_nicknames_one_key CHECK ((matrix_id IS NULL) <> (canonical_id IS NULL)),
  CONSTRAINT admin_nicknames_matrix_shape CHECK (matrix_id IS NULL OR matrix_id LIKE '@%:%'),
  CONSTRAINT admin_nicknames_canonical_shape CHECK (canonical_id IS NULL OR canonical_id ~ '^[0-9a-f]{12}$'),
  CONSTRAINT admin_nicknames_length CHECK (char_length(nickname) BETWEEN 1 AND 24)
);
CREATE UNIQUE INDEX IF NOT EXISTS admin_nicknames_matrix_key ON site.admin_nicknames (matrix_id) WHERE matrix_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS admin_nicknames_canonical_key ON site.admin_nicknames (canonical_id) WHERE canonical_id IS NOT NULL;

INSERT INTO public.schema_migrations (version, note)
VALUES (179, 'admin nicknames: site.admin_nicknames (ADR 0148) — set by an admin, shown to admins only')
ON CONFLICT DO NOTHING;

COMMIT;
