-- v199: GIFs in the live chat. Additive and nullable; nothing reads a column before its code ships, and
-- the code runs without them only until this is applied (the INSERTs name `gifs`, so apply it BEFORE
-- stream-api and web of this change are deployed).
--
-- stream.chat_log.gifs, site.chat_messages.gifs — a line's GIFs, the same shape as `emotes`:
--   { "<placeholder text, brackets included>": { "id", "url", "w"?, "h"? } }, at most 5 entries. The
--   line's text keeps the placeholder; the map says what to draw in its place. Checked on the way in
--   by config/gif-address.mjs (stream-api) and again where it is drawn (web). Cleared with `emotes`
--   when an account is deleted.
-- site.chat_settings (the one row, id 1):
--   gif_mode         who may send a GIF on the site and whether chat draws any: off, subscribers, everyone.
--   gif_gap_seconds  seconds between one person's GIFs (0–3600).
--   gif_rating       the highest content rating a GIF search may return: g, pg, pg-13, r.

BEGIN;

ALTER TABLE stream.chat_log ADD COLUMN IF NOT EXISTS gifs jsonb;
ALTER TABLE site.chat_messages ADD COLUMN IF NOT EXISTS gifs jsonb;

ALTER TABLE site.chat_settings
  ADD COLUMN IF NOT EXISTS gif_mode text NOT NULL DEFAULT 'subscribers'
    CONSTRAINT chat_settings_gif_mode_check CHECK (gif_mode IN ('off', 'subscribers', 'everyone')),
  ADD COLUMN IF NOT EXISTS gif_gap_seconds integer NOT NULL DEFAULT 30
    CONSTRAINT chat_settings_gif_gap_seconds_check CHECK (gif_gap_seconds >= 0 AND gif_gap_seconds <= 3600),
  ADD COLUMN IF NOT EXISTS gif_rating text NOT NULL DEFAULT 'pg'
    CONSTRAINT chat_settings_gif_rating_check CHECK (gif_rating IN ('g', 'pg', 'pg-13', 'r'));

INSERT INTO public.schema_migrations (version, note)
VALUES (199, 'GIFs in chat: gifs on chat_log and chat_messages; gif mode, gap and rating on chat_settings')
ON CONFLICT DO NOTHING;

COMMIT;
