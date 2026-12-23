-- v200: past streams as one timeline. Additive: three new tables, nothing existing changes. Nothing
-- reads them before the code that ships with this (stream-api peertube.js, the `peertube` module), so
-- apply it before or with that deploy.
--
-- stream.recording_pieces — one recording of a stream, from one platform, placed on the stream's
--   clock: where its first frame falls and how long it runs. 'peertube': one per published replay of
--   a live session (recording_id = the replay's uuid); 'youtube': one per stream.sessions.yt_video_id
--   (first frame = the session's start, length unknown). `present` false = the platform answered
--   404 on the last check (`checked_at`). Goes with its stream.
-- stream.stream_chapters — a stream's chapters: a wall-clock moment on the stream's timeline and a
--   title. Goes with its stream.
-- stream.platform_credentials — the site's sign-in to a platform, one row per platform. For
--   PeerTube: the instance's local OAuth client (`/oauth-clients/local`) and the tokens of the
--   password grant; the password itself is never stored. client_secret, refresh_token and
--   access_token hold stream-api's encrypted form (instance-config.js encryptSecret, keyed by
--   INSTANCE_MASTER_KEY), never the plain value. refresh_token NULL = signed out (a refused
--   refresh, or Disconnect). origin: the PeerTube the
--   tokens belong to; while the PeerTube address setting names another, the link reads as signed
--   out and nothing is sent anywhere until a new connect. embed_domain: the site's own host, the one domain a recording may be
--   embedded on.

BEGIN;

CREATE TABLE IF NOT EXISTS stream.recording_pieces (
  id             bigserial PRIMARY KEY,
  stream_id      text NOT NULL REFERENCES stream.sessions(stream_id) ON DELETE CASCADE,
  platform       text NOT NULL CONSTRAINT recording_pieces_platform_check CHECK (platform IN ('peertube', 'youtube')),
  recording_id   text NOT NULL,
  first_frame_at timestamptz NOT NULL,
  length_s       double precision,
  present        boolean NOT NULL DEFAULT true,
  checked_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recording_pieces_platform_recording_key UNIQUE (platform, recording_id)
);
CREATE INDEX IF NOT EXISTS idx_recording_pieces_stream ON stream.recording_pieces (stream_id);

CREATE TABLE IF NOT EXISTS stream.stream_chapters (
  id        bigserial PRIMARY KEY,
  stream_id text NOT NULL REFERENCES stream.sessions(stream_id) ON DELETE CASCADE,
  at        timestamptz NOT NULL,
  title     text NOT NULL,
  CONSTRAINT stream_chapters_stream_at_key UNIQUE (stream_id, at)
);

CREATE TABLE IF NOT EXISTS stream.platform_credentials (
  platform      text PRIMARY KEY,
  client_id     text,
  client_secret text,
  refresh_token text,
  access_token  text,
  expires_at    timestamptz,
  account       text,
  origin        text,
  embed_domain  text,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.schema_migrations (version, note)
VALUES (200, 'Past streams: recording_pieces, stream_chapters, platform_credentials')
ON CONFLICT DO NOTHING;

COMMIT;
