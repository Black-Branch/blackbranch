-- v202: the site keeps what was said on a stream. Additive: three new tables, nothing existing
-- changes. Apply it BEFORE stream-api and web of this change are deployed (their queries name them).
--
-- stream.transcripts — one stream's transcript in one language, as the transcriber last posted it
--   (stream-api recording-subtitles.js, POST /recordings/subtitles). A second post for the same
--   stream and language replaces it whole: the row is deleted (its lines with it) and written again.
--   Goes with its stream.
-- stream.transcript_lines — its lines: when each was said (starts_at, ends_at: wall-clock moments,
--   never a position in a recording), who said it (NULL = the owner; 'video', 'guest', 'bot voice')
--   and the words. Subtitles are cut from them for each recording by the stream clock
--   (config/stream-clock.mjs), and web's search of a past stream reads them.
-- stream.subtitle_tracks — the timing each recording's track was last written with: the recording's
--   first frame and the length the lines were cut to (NULL = no end). stream-api writes a track again
--   when the clock places the recording differently, or when the transcript is posted again; a
--   recording with no row has not been written. Goes with its recording.

BEGIN;

CREATE TABLE IF NOT EXISTS stream.transcripts (
  stream_id text NOT NULL REFERENCES stream.sessions(stream_id) ON DELETE CASCADE,
  language  text NOT NULL,
  posted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stream_id, language)
);

CREATE TABLE IF NOT EXISTS stream.transcript_lines (
  id        bigserial PRIMARY KEY,
  stream_id text NOT NULL,
  language  text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at   timestamptz NOT NULL,
  speaker   text CONSTRAINT transcript_lines_speaker_check CHECK (speaker IN ('video', 'guest', 'bot voice')),
  text      text NOT NULL,
  CONSTRAINT transcript_lines_transcript_fkey FOREIGN KEY (stream_id, language)
    REFERENCES stream.transcripts (stream_id, language) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_transcript_lines_stream ON stream.transcript_lines (stream_id, language, starts_at);

CREATE TABLE IF NOT EXISTS stream.subtitle_tracks (
  piece_id       bigint NOT NULL REFERENCES stream.recording_pieces(id) ON DELETE CASCADE,
  language       text NOT NULL,
  first_frame_at timestamptz NOT NULL,
  length_s       double precision,
  written_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (piece_id, language)
);

INSERT INTO public.schema_migrations (version, note)
VALUES (202, 'The site keeps what was said: transcripts, transcript_lines, subtitle_tracks')
ON CONFLICT DO NOTHING;

COMMIT;
