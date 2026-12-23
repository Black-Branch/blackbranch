-- v204: deliveries — every outward action records its result in one place. Additive: three new tables
-- and one function, nothing existing changes. Apply it BEFORE web, stream-api and stream-ingest of this
-- change are deployed (each calls stream.record_delivery; a call that fails is caught and logged, so an
-- older database costs the record, never the action).
--
-- A PATH is an action and the platform or provider it reaches: chat-copy/twitch, token/patreon,
-- stream-info/youtube, caption-upload/peertube, automod/twitch, mod/kick, webhook/<endpoint id>,
-- golive/discord, push/web, reader/<platform>. Each outward send reports one OUTCOME:
--   ok          — delivered;
--   refused     — the platform declined and the person was told (their link is revoked, they are banned
--                 or timed out there, the line is too long, "already done"): never counts toward an alarm;
--   unexplained — anything else: the path may be broken.
--
-- stream.delivery_paths — one row per path: the one answer to "is this path working". The last success
--   and failure, since when it has failed without a success between (failing_since), unexplained failures
--   in a row (fail_streak), the last unexplained code and a short error (at most 120 characters; callers
--   never pass a person's name or message text), since when it is alarmed, and a pending alarm
--   ('fail' / 'recover') that stream-api's sweep takes, pushes and clears once a minute.
-- stream.delivery_counts — per path, per 15-minute window: ok / refused / unexplained. The busy-path
--   rule reads the current and the previous window; the Doctor reads the last 24 hours. Kept two days.
-- stream.delivery_failures — each refused or unexplained result: when, the class, the code, the short
--   error and a reference (for a chat copy, the site line's id, so the after-stream read can join the
--   copies wanted against these). The newest 300 per path are kept.
--
-- stream.record_delivery(path, outcome, code, error, ref, no_retry) is the ONE place the alarm rules live:
--   busy paths (chat-copy/*, push/*: one result per line or per device): alarmed when the current and previous windows hold at least 5 unexplained
--     failures and more unexplained failures than successes; working again on a success once that no
--     longer holds;
--   rare paths (every other): alarmed at 2 unexplained failures in a row, or at 1 when the caller says the
--     action has no retry (no_retry); working again on the next success.
--   A path is alarmed once (alarmed_since) until it works again; one 'fail' push, then one 'recover'.
--   A change of mind before the sweep ran (alarmed and recovered inside a minute, or the reverse) cancels
--   the pending push instead of sending two.
-- It returns the pending alarm it set ('fail' / 'recover'), else NULL.

BEGIN;

CREATE TABLE IF NOT EXISTS stream.delivery_paths (
  path          text PRIMARY KEY CONSTRAINT delivery_paths_path_check
                  CHECK (path ~ '^[a-z][a-z0-9-]{0,30}/[a-z0-9][a-z0-9._-]{0,47}$'),
  last_ok_at    timestamptz,
  last_fail_at  timestamptz,
  failing_since timestamptz,
  fail_streak   integer NOT NULL DEFAULT 0,
  last_code     text,
  last_error    text,
  alarmed_since timestamptz,
  pending_alarm text CONSTRAINT delivery_paths_pending_alarm_check CHECK (pending_alarm IN ('fail', 'recover'))
);

CREATE TABLE IF NOT EXISTS stream.delivery_counts (
  path        text NOT NULL REFERENCES stream.delivery_paths(path) ON DELETE CASCADE,
  bucket      timestamptz NOT NULL,
  ok          integer NOT NULL DEFAULT 0,
  refused     integer NOT NULL DEFAULT 0,
  unexplained integer NOT NULL DEFAULT 0,
  PRIMARY KEY (path, bucket)
);

CREATE TABLE IF NOT EXISTS stream.delivery_failures (
  id    bigserial PRIMARY KEY,
  path  text NOT NULL REFERENCES stream.delivery_paths(path) ON DELETE CASCADE,
  at    timestamptz NOT NULL DEFAULT now(),
  class text NOT NULL CONSTRAINT delivery_failures_class_check CHECK (class IN ('refused', 'unexplained')),
  code  text,
  error text,
  ref   text
);
CREATE INDEX IF NOT EXISTS idx_delivery_failures_path ON stream.delivery_failures (path, id);

CREATE OR REPLACE FUNCTION stream.record_delivery(
  p_path text, p_outcome text, p_code text DEFAULT NULL, p_error text DEFAULT NULL,
  p_ref text DEFAULT NULL, p_no_retry boolean DEFAULT false
) RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  v_bucket timestamptz := date_bin('15 minutes', now(), timestamptz '2000-01-01 00:00:00+00');
  v_busy   boolean := split_part(p_path, '/', 1) IN ('chat-copy', 'push');
  v_code   text := left(p_code, 60);
  v_error  text := left(p_error, 120);
  r        stream.delivery_paths%ROWTYPE;
  v_ok     integer;
  v_bad    integer;
  v_failing boolean;
  v_pending text;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('ok', 'refused', 'unexplained') THEN
    RAISE EXCEPTION 'record_delivery: outcome must be ok, refused or unexplained';
  END IF;

  INSERT INTO stream.delivery_paths (path) VALUES (p_path) ON CONFLICT (path) DO NOTHING;
  SELECT * INTO r FROM stream.delivery_paths WHERE path = p_path FOR UPDATE;

  INSERT INTO stream.delivery_counts (path, bucket, ok, refused, unexplained)
  VALUES (p_path, v_bucket, (p_outcome = 'ok')::int, (p_outcome = 'refused')::int, (p_outcome = 'unexplained')::int)
  ON CONFLICT (path, bucket) DO UPDATE SET
    ok = stream.delivery_counts.ok + EXCLUDED.ok,
    refused = stream.delivery_counts.refused + EXCLUDED.refused,
    unexplained = stream.delivery_counts.unexplained + EXCLUDED.unexplained;
  DELETE FROM stream.delivery_counts WHERE path = p_path AND bucket < v_bucket - interval '2 days';

  IF p_outcome <> 'ok' THEN
    INSERT INTO stream.delivery_failures (path, class, code, error, ref)
    VALUES (p_path, p_outcome, v_code, v_error, left(p_ref, 80));
    DELETE FROM stream.delivery_failures
     WHERE path = p_path
       AND id <= (SELECT id FROM stream.delivery_failures WHERE path = p_path ORDER BY id DESC OFFSET 300 LIMIT 1);
  END IF;

  IF p_outcome = 'refused' THEN
    RETURN NULL;
  END IF;

  SELECT coalesce(sum(ok), 0), coalesce(sum(unexplained), 0) INTO v_ok, v_bad
    FROM stream.delivery_counts WHERE path = p_path AND bucket >= v_bucket - interval '15 minutes';
  v_pending := r.pending_alarm;

  IF p_outcome = 'ok' THEN
    v_failing := v_busy AND v_bad >= 5 AND v_bad > v_ok;
    IF r.alarmed_since IS NOT NULL AND NOT v_failing THEN
      r.alarmed_since := NULL;
      v_pending := CASE WHEN r.pending_alarm = 'fail' THEN NULL ELSE 'recover' END;
    END IF;
    UPDATE stream.delivery_paths
       SET last_ok_at = now(), failing_since = NULL, fail_streak = 0,
           alarmed_since = r.alarmed_since, pending_alarm = v_pending
     WHERE path = p_path;
  ELSE
    r.fail_streak := r.fail_streak + 1;
    v_failing := CASE WHEN v_busy THEN v_bad >= 5 AND v_bad > v_ok
                      -- a chat reader alarms only by stream-api's 3-minute rule (deliveries.js)
                      WHEN p_path LIKE 'reader/%' THEN false
                      ELSE r.fail_streak >= 2 OR p_no_retry END;
    IF r.alarmed_since IS NULL AND v_failing THEN
      r.alarmed_since := now();
      v_pending := CASE WHEN r.pending_alarm = 'recover' THEN NULL ELSE 'fail' END;
    END IF;
    UPDATE stream.delivery_paths
       SET last_fail_at = now(), failing_since = coalesce(failing_since, now()), fail_streak = r.fail_streak,
           last_code = v_code, last_error = v_error,
           alarmed_since = r.alarmed_since, pending_alarm = v_pending
     WHERE path = p_path;
  END IF;

  RETURN CASE WHEN v_pending IS DISTINCT FROM r.pending_alarm THEN v_pending END;
END;
$$;

INSERT INTO public.schema_migrations (version, note)
VALUES (204, 'Deliveries: delivery_paths, delivery_counts, delivery_failures and stream.record_delivery')
ON CONFLICT DO NOTHING;

COMMIT;
