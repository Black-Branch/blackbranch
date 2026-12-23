-- Fresh-install BASELINE — the schema a full replay of migrations/schema.sql + every
-- migration up to v216 leaves, with NO data.
--
-- 🔴 GENERATED. Never edit by hand: run `node tools/check-baseline.mjs --generate`.
-- CI fails until this file matches the chain,
-- so every new migration lands together with a regenerated baseline.
--
-- Applied ONCE, to an EMPTY database, followed by baseline/seed.sql and then every migration
-- newer than v216. It is not re-runnable on purpose: a database that already holds a
-- schema must take migrations, never a second baseline. See migrations/baseline/README.md.

--
-- PostgreSQL database dump
--

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: site; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA site;

--
-- Name: stream; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA stream;

--
-- Name: pg_trgm; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

--
-- Name: EXTENSION pg_trgm; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION pg_trgm IS 'text similarity measurement and index searching based on trigrams';

--
-- Name: vector; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

--
-- Name: EXTENSION vector; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON EXTENSION vector IS 'vector data type and ivfflat and hnsw access methods';

--
-- Name: name_fold(text); Type: FUNCTION; Schema: stream; Owner: -
--

CREATE FUNCTION stream.name_fold(name text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    RETURN translate(lower((translate(regexp_replace(NORMALIZE(name, NFKD), '[\u0001-\u001F\u007F-\u009F\u00AD\u0300-\u036F\u0483-\u0489\u0591-\u05BD\u05BF\u05C1-\u05C2\u05C4-\u05C5\u05C7\u0610-\u061A\u061C\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E4\u06E7-\u06E8\u06EA-\u06ED\u0711\u0730-\u074A\u07A6-\u07B0\u07EB-\u07F3\u07FD\u0816-\u0819\u081B-\u0823\u0825-\u0827\u0829-\u082D\u0859-\u085B\u0897-\u089F\u08CA-\u08E1\u08E3-\u0902\u093A\u093C\u0941-\u0948\u094D\u0951-\u0957\u0962-\u0963\u0981\u09BC\u09C1-\u09C4\u09CD\u09E2-\u09E3\u09FE\u0A01-\u0A02\u0A3C\u0A41-\u0A42\u0A47-\u0A48\u0A4B-\u0A4D\u0A51\u0A70-\u0A71\u0A75\u0A81-\u0A82\u0ABC\u0AC1-\u0AC5\u0AC7-\u0AC8\u0ACD\u0AE2-\u0AE3\u0AFA-\u0AFF\u0B01\u0B3C\u0B3F\u0B41-\u0B44\u0B4D\u0B55-\u0B56\u0B62-\u0B63\u0B82\u0BC0\u0BCD\u0C00\u0C04\u0C3C\u0C3E-\u0C40\u0C46-\u0C48\u0C4A-\u0C4D\u0C55-\u0C56\u0C62-\u0C63\u0C81\u0CBC\u0CBF\u0CC6\u0CCC-\u0CCD\u0CE2-\u0CE3\u0D00-\u0D01\u0D3B-\u0D3C\u0D41-\u0D44\u0D4D\u0D62-\u0D63\u0D81\u0DCA\u0DD2-\u0DD4\u0DD6\u0E31\u0E34-\u0E3A\u0E47-\u0E4E\u0EB1\u0EB4-\u0EBC\u0EC8-\u0ECE\u0F18-\u0F19\u0F35\u0F37\u0F39\u0F71-\u0F7E\u0F80-\u0F84\u0F86-\u0F87\u0F8D-\u0F97\u0F99-\u0FBC\u0FC6\u102D-\u1030\u1032-\u1037\u1039-\u103A\u103D-\u103E\u1058-\u1059\u105E-\u1060\u1071-\u1074\u1082\u1085-\u1086\u108D\u109D\u115F-\u1160\u135D-\u135F\u1712-\u1714\u1732-\u1733\u1752-\u1753\u1772-\u1773\u17B4-\u17B5\u17B7-\u17BD\u17C6\u17C9-\u17D3\u17DD\u180B-\u180F\u1885-\u1886\u18A9\u1920-\u1922\u1927-\u1928\u1932\u1939-\u193B\u1A17-\u1A18\u1A1B\u1A56\u1A58-\u1A5E\u1A60\u1A62\u1A65-\u1A6C\u1A73-\u1A7C\u1A7F\u1AB0-\u1ADD\u1AE0-\u1AEB\u1B00-\u1B03\u1B34\u1B36-\u1B3A\u1B3C\u1B42\u1B6B-\u1B73\u1B80-\u1B81\u1BA2-\u1BA5\u1BA8-\u1BA9\u1BAB-\u1BAD\u1BE6\u1BE8-\u1BE9\u1BED\u1BEF-\u1BF1\u1C2C-\u1C33\u1C36-\u1C37\u1CD0-\u1CD2\u1CD4-\u1CE0\u1CE2-\u1CE8\u1CED\u1CF4\u1CF8-\u1CF9\u1DC0-\u1DFF\u200B-\u200F\u202A-\u202E\u2060-\u206F\u20D0-\u20F0\u2800\u2CEF-\u2CF1\u2D7F\u2DE0-\u2DFF\u302A-\u302D\u3099-\u309A\u3164\uA66F-\uA672\uA674-\uA67D\uA69E-\uA69F\uA6F0-\uA6F1\uA802\uA806\uA80B\uA825-\uA826\uA82C\uA8C4-\uA8C5\uA8E0-\uA8F1\uA8FF\uA926-\uA92D\uA947-\uA951\uA980-\uA982\uA9B3\uA9B6-\uA9B9\uA9BC-\uA9BD\uA9E5\uAA29-\uAA2E\uAA31-\uAA32\uAA35-\uAA36\uAA43\uAA4C\uAA7C\uAAB0\uAAB2-\uAAB4\uAAB7-\uAAB8\uAABE-\uAABF\uAAC1\uAAEC-\uAAED\uAAF6\uABE5\uABE8\uABED\uFB1E\uFE00-\uFE0F\uFE20-\uFE2F\uFEFF\uFFA0\uFFF0-\uFFF8\U000101FD\U000102E0\U00010376-\U0001037A\U00010A01-\U00010A03\U00010A05-\U00010A06\U00010A0C-\U00010A0F\U00010A38-\U00010A3A\U00010A3F\U00010AE5-\U00010AE6\U00010D24-\U00010D27\U00010D69-\U00010D6D\U00010EAB-\U00010EAC\U00010EFA-\U00010EFF\U00010F46-\U00010F50\U00010F82-\U00010F85\U00011001\U00011038-\U00011046\U00011070\U00011073-\U00011074\U0001107F-\U00011081\U000110B3-\U000110B6\U000110B9-\U000110BA\U000110C2\U00011100-\U00011102\U00011127-\U0001112B\U0001112D-\U00011134\U00011173\U00011180-\U00011181\U000111B6-\U000111BE\U000111C9-\U000111CC\U000111CF\U0001122F-\U00011231\U00011234\U00011236-\U00011237\U0001123E\U00011241\U000112DF\U000112E3-\U000112EA\U00011300-\U00011301\U0001133B-\U0001133C\U00011340\U00011366-\U0001136C\U00011370-\U00011374\U000113BB-\U000113C0\U000113CE\U000113D0\U000113D2\U000113E1-\U000113E2\U00011438-\U0001143F\U00011442-\U00011444\U00011446\U0001145E\U000114B3-\U000114B8\U000114BA\U000114BF-\U000114C0\U000114C2-\U000114C3\U000115B2-\U000115B5\U000115BC-\U000115BD\U000115BF-\U000115C0\U000115DC-\U000115DD\U00011633-\U0001163A\U0001163D\U0001163F-\U00011640\U000116AB\U000116AD\U000116B0-\U000116B5\U000116B7\U0001171D\U0001171F\U00011722-\U00011725\U00011727-\U0001172B\U0001182F-\U00011837\U00011839-\U0001183A\U0001193B-\U0001193C\U0001193E\U00011943\U000119D4-\U000119D7\U000119DA-\U000119DB\U000119E0\U00011A01-\U00011A0A\U00011A33-\U00011A38\U00011A3B-\U00011A3E\U00011A47\U00011A51-\U00011A56\U00011A59-\U00011A5B\U00011A8A-\U00011A96\U00011A98-\U00011A99\U00011B60\U00011B62-\U00011B64\U00011B66\U00011C30-\U00011C36\U00011C38-\U00011C3D\U00011C3F\U00011C92-\U00011CA7\U00011CAA-\U00011CB0\U00011CB2-\U00011CB3\U00011CB5-\U00011CB6\U00011D31-\U00011D36\U00011D3A\U00011D3C-\U00011D3D\U00011D3F-\U00011D45\U00011D47\U00011D90-\U00011D91\U00011D95\U00011D97\U00011EF3-\U00011EF4\U00011F00-\U00011F01\U00011F36-\U00011F3A\U00011F40\U00011F42\U00011F5A\U00013440\U00013447-\U00013455\U0001611E-\U00016129\U0001612D-\U0001612F\U00016AF0-\U00016AF4\U00016B30-\U00016B36\U00016F4F\U00016F8F-\U00016F92\U00016FE4\U0001BC9D-\U0001BC9E\U0001BCA0-\U0001BCA3\U0001CF00-\U0001CF2D\U0001CF30-\U0001CF46\U0001D167-\U0001D169\U0001D173-\U0001D182\U0001D185-\U0001D18B\U0001D1AA-\U0001D1AD\U0001D242-\U0001D244\U0001DA00-\U0001DA36\U0001DA3B-\U0001DA6C\U0001DA75\U0001DA84\U0001DA9B-\U0001DA9F\U0001DAA1-\U0001DAAF\U0001E000-\U0001E006\U0001E008-\U0001E018\U0001E01B-\U0001E021\U0001E023-\U0001E024\U0001E026-\U0001E02A\U0001E08F\U0001E130-\U0001E136\U0001E2AE\U0001E2EC-\U0001E2EF\U0001E4EC-\U0001E4EF\U0001E5EE-\U0001E5EF\U0001E6E3\U0001E6E6\U0001E6EE-\U0001E6EF\U0001E6F5\U0001E8D0-\U0001E8D6\U0001E944-\U0001E94A\U000E0000-\U000E0FFF]'::text, ''::text, 'g'::text), 'АВЕЅІЈКМНОРСТХУԜԚΑΒΕΖΗΙΚΜΝΟΡΤΥΧ'::text, 'ABESIJKMHOPCTXYWQABEZHIKMNOPTYX'::text) COLLATE pg_c_utf8)), 'аеорсухѕіјԁһӏԛԝкοικνρυχς'::text, 'aeopcyxsijdhlqwkoikvpuxσ'::text);

--
-- Name: record_delivery(text, text, text, text, text, boolean); Type: FUNCTION; Schema: stream; Owner: -
--

CREATE FUNCTION stream.record_delivery(p_path text, p_outcome text, p_code text DEFAULT NULL::text, p_error text DEFAULT NULL::text, p_ref text DEFAULT NULL::text, p_no_retry boolean DEFAULT false) RETURNS text
    LANGUAGE plpgsql
    AS $$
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

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: schema_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.schema_migrations (
    version integer NOT NULL,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    note text
);

--
-- Name: TABLE schema_migrations; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.schema_migrations IS 'Which migrate-vN.sql have been applied. An install that started from the baseline holds one row per version up to it (note ''baseline''); applied_at is when the row was written, which for back-filled and baseline rows is not when the migration first ran.';

--
-- Name: account_deletions; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.account_deletions (
    matrix_id text NOT NULL,
    requested_at timestamp with time zone DEFAULT now() NOT NULL,
    site_erased_at timestamp with time zone,
    memory_erased_at timestamp with time zone,
    matrix_erased_at timestamp with time zone,
    matrix_error text,
    attempt_started_at timestamp with time zone,
    attempt_ended_at timestamp with time zone,
    attempt_outcome text,
    stall_notified_at timestamp with time zone,
    attempt_id text
);

--
-- Name: accounts; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.accounts (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    matrix_id text NOT NULL,
    type text NOT NULL,
    provider text NOT NULL,
    provider_account_id text NOT NULL,
    refresh_token text,
    access_token text,
    expires_at bigint,
    token_type text,
    scope text,
    linked_at timestamp with time zone DEFAULT now() NOT NULL,
    account_display_name text,
    refresh_failed_at timestamp with time zone
);

--
-- Name: COLUMN accounts.refresh_failed_at; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.accounts.refresh_failed_at IS 'When the platform refused this link''s refresh token (HTTP 400/401). NULL = the link works. Cleared by linking again or by a successful refresh.';

--
-- Name: admin_nicknames; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.admin_nicknames (
    id bigint NOT NULL,
    matrix_id text,
    canonical_id text,
    nickname text NOT NULL,
    set_by text NOT NULL,
    set_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT admin_nicknames_canonical_shape CHECK (((canonical_id IS NULL) OR (canonical_id ~ '^[0-9a-f]{12}$'::text))),
    CONSTRAINT admin_nicknames_length CHECK (((char_length(nickname) >= 1) AND (char_length(nickname) <= 24))),
    CONSTRAINT admin_nicknames_matrix_shape CHECK (((matrix_id IS NULL) OR (matrix_id ~~ '@%:%'::text))),
    CONSTRAINT admin_nicknames_one_key CHECK (((matrix_id IS NULL) <> (canonical_id IS NULL)))
);

--
-- Name: admin_nicknames_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.admin_nicknames_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: admin_nicknames_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.admin_nicknames_id_seq OWNED BY site.admin_nicknames.id;

--
-- Name: ai_slots; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.ai_slots (
    slot_id text NOT NULL,
    package text NOT NULL,
    owner text NOT NULL,
    kind text NOT NULL,
    needs text[] DEFAULT '{}'::text[] NOT NULL,
    label text NOT NULL,
    description text NOT NULL,
    provides_bot text,
    last_reported_at timestamp with time zone NOT NULL
);

--
-- Name: ai_usage; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.ai_usage (
    day date NOT NULL,
    slot_id text NOT NULL,
    connection_id text NOT NULL,
    model text NOT NULL,
    calls integer DEFAULT 0 NOT NULL,
    errors integer DEFAULT 0 NOT NULL,
    unchecked integer DEFAULT 0 NOT NULL,
    tokens_in bigint DEFAULT 0 NOT NULL,
    tokens_out bigint DEFAULT 0 NOT NULL
);

--
-- Name: announcements; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.announcements (
    id bigint NOT NULL,
    kind text NOT NULL,
    stream_id text,
    request_key text,
    room_id text,
    body text,
    ping boolean DEFAULT false NOT NULL,
    status text NOT NULL,
    tries smallint DEFAULT 0 NOT NULL,
    last_error text,
    event_id text,
    next_at timestamp with time zone,
    created_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    done_at timestamp with time zone,
    CONSTRAINT announcements_body_check CHECK (((body IS NULL) OR (char_length(body) <= 4000))),
    CONSTRAINT announcements_check CHECK (((kind = 'golive'::text) = (stream_id IS NOT NULL))),
    CONSTRAINT announcements_kind_check CHECK ((kind = ANY (ARRAY['golive'::text, 'manual'::text, 'test'::text]))),
    CONSTRAINT announcements_request_key_check CHECK (((request_key IS NULL) OR ((char_length(request_key) >= 8) AND (char_length(request_key) <= 64)))),
    CONSTRAINT announcements_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'sent'::text, 'failed'::text, 'skipped'::text, 'dropped'::text])))
);

--
-- Name: TABLE announcements; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.announcements IS 'Posts in the announcements room (v181, web announce/): go-live (one per event), admin announcements (one per request_key), tests. Pending rows are the queue.';

--
-- Name: announcements_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.announcements_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: announcements_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.announcements_id_seq OWNED BY site.announcements.id;

--
-- Name: atproto_oauth_state; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.atproto_oauth_state (
    key text NOT NULL,
    state jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: atproto_sessions; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.atproto_sessions (
    did text NOT NULL,
    session jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: automod_held; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.automod_held (
    id bigint NOT NULL,
    twitch_msg_id text,
    user_id text,
    user_login text,
    user_name text,
    text text NOT NULL,
    category text,
    level integer,
    status text DEFAULT 'pending'::text NOT NULL,
    held_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_by text,
    resolved_at timestamp with time zone,
    source text DEFAULT 'twitch'::text NOT NULL,
    platform text,
    matrix_id text,
    matched_term text,
    site_msg_id bigint,
    confidence numeric(3,2),
    CONSTRAINT automod_held_source_check CHECK ((source = ANY (ARRAY['twitch'::text, 'blocklist'::text, 'account_age'::text, 'link_gate'::text, 'ai'::text]))),
    CONSTRAINT automod_held_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'allowed'::text, 'denied'::text, 'expired'::text, 'external'::text, 'blocked'::text, 'flagged'::text])))
);

--
-- Name: automod_held_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.automod_held_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: automod_held_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.automod_held_id_seq OWNED BY site.automod_held.id;

--
-- Name: badge_slots; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.badge_slots (
    matrix_id text NOT NULL,
    base_slots integer DEFAULT 0 NOT NULL,
    equipped bigint[] DEFAULT '{}'::bigint[] NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: badge_unlocks; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.badge_unlocks (
    matrix_id text NOT NULL,
    badge_id bigint NOT NULL
);

--
-- Name: badges; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.badges (
    id bigint NOT NULL,
    name text NOT NULL,
    image_url text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    is_subscriber boolean DEFAULT false NOT NULL,
    is_mod boolean DEFAULT false NOT NULL,
    unlock_criteria jsonb
);

--
-- Name: badges_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.badges_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: badges_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.badges_id_seq OWNED BY site.badges.id;

--
-- Name: bans; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.bans (
    matrix_id text NOT NULL,
    banned_by text NOT NULL,
    reason text,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: blocklist_overrides; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.blocklist_overrides (
    term text NOT NULL,
    severity smallint NOT NULL,
    set_by text NOT NULL,
    set_at timestamp with time zone DEFAULT now() NOT NULL,
    note text,
    kind text DEFAULT 'word'::text NOT NULL,
    CONSTRAINT blocklist_overrides_kind_check CHECK ((kind = ANY (ARRAY['word'::text, 'host'::text]))),
    CONSTRAINT blocklist_overrides_severity_check CHECK (((severity >= 1) AND (severity <= 3)))
);

--
-- Name: chat_message_platform_copies; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.chat_message_platform_copies (
    site_msg_id bigint NOT NULL,
    platform text NOT NULL,
    platform_msg_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: chat_messages; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.chat_messages (
    id bigint NOT NULL,
    matrix_id text,
    message text NOT NULL,
    is_deleted boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    reply_to_id bigint,
    reply_to_username text,
    reply_to_text text,
    dest_platform text,
    event_kind text,
    event_json jsonb,
    dest_platforms text,
    encrypted_text text,
    emotes jsonb,
    client_msg_id uuid,
    gifs jsonb
);

--
-- Name: COLUMN chat_messages.client_msg_id; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.chat_messages.client_msg_id IS 'the sender''s own id for this line, minted by the browser per composed line; a send carrying a key already stored for the same sender is answered with that row, never posted again';

--
-- Name: chat_messages_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.chat_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: chat_messages_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.chat_messages_id_seq OWNED BY site.chat_messages.id;

--
-- Name: chat_settings; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.chat_settings (
    id integer NOT NULL,
    slow_mode_seconds integer DEFAULT 0 NOT NULL,
    updated_by text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    gif_mode text DEFAULT 'subscribers'::text NOT NULL,
    gif_gap_seconds integer DEFAULT 30 NOT NULL,
    gif_rating text DEFAULT 'pg'::text NOT NULL,
    CONSTRAINT chat_settings_gif_gap_seconds_check CHECK (((gif_gap_seconds >= 0) AND (gif_gap_seconds <= 3600))),
    CONSTRAINT chat_settings_gif_mode_check CHECK ((gif_mode = ANY (ARRAY['off'::text, 'subscribers'::text, 'everyone'::text]))),
    CONSTRAINT chat_settings_gif_rating_check CHECK ((gif_rating = ANY (ARRAY['g'::text, 'pg'::text, 'pg-13'::text, 'r'::text]))),
    CONSTRAINT chat_settings_id_check CHECK ((id = 1)),
    CONSTRAINT chat_settings_slow_mode_seconds_check CHECK ((slow_mode_seconds >= 0))
);

--
-- Name: client_errors; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.client_errors (
    fingerprint text NOT NULL,
    source text NOT NULL,
    message text NOT NULL,
    stack text,
    page_url text,
    user_agent text,
    matrix_id text,
    occurrences integer DEFAULT 1 NOT NULL,
    first_seen timestamp with time zone DEFAULT now() NOT NULL,
    last_seen timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: TABLE client_errors; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.client_errors IS 'Deduped browser-side errors, one row per distinct fingerprint. Written by POST /api/client-error (unauthenticated, IP rate-limited, opportunistically pruned at 30 days). Read it when a user reports something vague: SELECT last_seen, occurrences, source, message FROM site.client_errors ORDER BY last_seen DESC LIMIT 20;';

--
-- Name: coin_earn_stream; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.coin_earn_stream (
    matrix_id text NOT NULL,
    stream_id bigint NOT NULL,
    watch_seconds integer DEFAULT 0 NOT NULL,
    last_beat timestamp with time zone,
    first_awarded boolean DEFAULT false NOT NULL,
    last_award_at timestamp with time zone,
    votes_awarded integer DEFAULT 0 NOT NULL,
    watch_points integer DEFAULT 0 NOT NULL,
    CONSTRAINT coin_earn_stream_votes_awarded_check CHECK ((votes_awarded >= 0)),
    CONSTRAINT coin_earn_stream_watch_points_check CHECK ((watch_points >= 0)),
    CONSTRAINT coin_earn_stream_watch_seconds_check CHECK ((watch_seconds >= 0))
);

--
-- Name: coin_earn_upvotes; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.coin_earn_upvotes (
    recipient text NOT NULL,
    voter text NOT NULL,
    stream_id bigint NOT NULL,
    paid integer DEFAULT 0 NOT NULL,
    CONSTRAINT coin_earn_upvotes_paid_check CHECK ((paid >= 0))
);

--
-- Name: coin_ledger; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.coin_ledger (
    id bigint NOT NULL,
    matrix_id text NOT NULL,
    delta bigint NOT NULL,
    kind text NOT NULL,
    sink text,
    ref text,
    meta jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: coin_ledger_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.coin_ledger_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: coin_ledger_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.coin_ledger_id_seq OWNED BY site.coin_ledger.id;

--
-- Name: coin_wallets; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.coin_wallets (
    matrix_id text NOT NULL,
    balance bigint DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: community_discord_import; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.community_discord_import (
    guild_id text NOT NULL,
    guild_name text NOT NULL,
    imported_at timestamp with time zone DEFAULT now() NOT NULL,
    imported_by text,
    CONSTRAINT community_discord_import_guild_id_check CHECK ((guild_id ~ '^[0-9]{17,20}$'::text))
);

--
-- Name: TABLE community_discord_import; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.community_discord_import IS 'The Discord server the community was imported from (v176), one row per server, and the last import.';

--
-- Name: community_discord_roles; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.community_discord_roles (
    role_id text NOT NULL,
    guild_id text NOT NULL,
    name text NOT NULL,
    rung text NOT NULL,
    source text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT community_discord_roles_guild_id_check CHECK ((guild_id ~ '^[0-9]{17,20}$'::text)),
    CONSTRAINT community_discord_roles_role_id_check CHECK ((role_id ~ '^[0-9]{17,20}$'::text)),
    CONSTRAINT community_discord_roles_rung_check CHECK ((rung = ANY (ARRAY['admin'::text, 'staff'::text, 'mod'::text, 'bot'::text, 'supporter'::text, 'member'::text])))
);

--
-- Name: TABLE community_discord_roles; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.community_discord_roles IS 'Each Discord role''s rung on the ladder as the last import confirmed it (v176); source names a Supporter role''s origin (booster, a linked platform, a bot by name).';

--
-- Name: community_embeds; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.community_embeds (
    id bigint NOT NULL,
    channel_name text NOT NULL,
    platform text NOT NULL,
    channel_url text NOT NULL,
    added_by text,
    is_live boolean DEFAULT false NOT NULL,
    priority integer DEFAULT 99 NOT NULL,
    display_name text,
    youtube_channel_id text,
    stream_title text,
    viewer_count integer,
    twitch_login text,
    ingest_enabled boolean DEFAULT true NOT NULL,
    ingest_twitch boolean DEFAULT true NOT NULL,
    ingest_youtube boolean DEFAULT true NOT NULL
);

--
-- Name: community_embeds_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.community_embeds_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: community_embeds_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.community_embeds_id_seq OWNED BY site.community_embeds.id;

--
-- Name: community_loop_videos; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.community_loop_videos (
    id integer NOT NULL,
    video_id text NOT NULL,
    title text,
    priority integer DEFAULT 0 NOT NULL,
    added_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: community_loop_videos_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.community_loop_videos_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: community_loop_videos_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.community_loop_videos_id_seq OWNED BY site.community_loop_videos.id;

--
-- Name: community_roles; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.community_roles (
    key text NOT NULL,
    label text NOT NULL,
    level integer NOT NULL,
    colour text,
    hoist boolean DEFAULT false NOT NULL,
    order_key text NOT NULL,
    builtin boolean DEFAULT false NOT NULL
);

--
-- Name: TABLE community_roles; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.community_roles IS 'The role ladder (v165): a label per power level. Matrix''s rule holds: a higher level can do everything a lower one can.';

--
-- Name: community_rooms; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.community_rooms (
    id integer NOT NULL,
    space_id integer NOT NULL,
    kind text NOT NULL,
    name text NOT NULL,
    topic text,
    avatar_mxc text,
    order_key text NOT NULL,
    see_rule text DEFAULT 'everyone'::text NOT NULL,
    post_rule text DEFAULT 'everyone'::text NOT NULL,
    retention_days integer,
    encrypted boolean DEFAULT false NOT NULL,
    published boolean DEFAULT true NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    matrix_room_id text,
    discord_channel_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    discord_import_id text,
    see_tier text,
    post_tier text,
    CONSTRAINT community_rooms_kind_check CHECK ((kind = ANY (ARRAY['text'::text, 'announcement'::text, 'forum'::text]))),
    CONSTRAINT community_rooms_post_rule_check CHECK ((post_rule = ANY (ARRAY['everyone'::text, 'supporters'::text, 'staff'::text, 'mods'::text]))),
    CONSTRAINT community_rooms_retention_days_check CHECK (((retention_days >= 1) AND (retention_days <= 3650))),
    CONSTRAINT community_rooms_see_rule_check CHECK ((see_rule = ANY (ARRAY['everyone'::text, 'supporters'::text, 'mods'::text, 'staff'::text, 'invited'::text])))
);

--
-- Name: TABLE community_rooms; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.community_rooms IS 'The community''s channels as the streamer wants them (v165). see_rule/post_rule are the panel''s sentences; the reconciler turns them into join rules and power levels.';

--
-- Name: COLUMN community_rooms.retention_days; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.community_rooms.retention_days IS 'Days messages are kept; NULL = no per-channel limit. The install''s cap bounds it in the web model; 3650 is the hard ceiling.';

--
-- Name: COLUMN community_rooms.discord_import_id; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.community_rooms.discord_import_id IS 'the Discord channel this room was imported from (v176); NULL = not imported. Not a link: discord_channel_id is.';

--
-- Name: COLUMN community_rooms.see_tier; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.community_rooms.see_tier IS 'With see_rule supporters: the lowest tier (an id of billing.tiers) that sees the channel. NULL = every tier carrying the rooms perk.';

--
-- Name: COLUMN community_rooms.post_tier; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.community_rooms.post_tier IS 'With post_rule supporters: the lowest tier (an id of billing.tiers) that posts in the channel. NULL = every tier carrying the rooms perk.';

--
-- Name: community_rooms_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.community_rooms_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: community_rooms_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.community_rooms_id_seq OWNED BY site.community_rooms.id;

--
-- Name: community_runs; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.community_runs (
    id integer NOT NULL,
    mode text NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    ok boolean,
    drift jsonb,
    applied jsonb,
    error text
);

--
-- Name: TABLE community_runs; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.community_runs IS 'One row per reconciler pass (v165): what drifted from the desired state and what was applied.';

--
-- Name: community_runs_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.community_runs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: community_runs_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.community_runs_id_seq OWNED BY site.community_runs.id;

--
-- Name: community_spaces; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.community_spaces (
    id integer NOT NULL,
    parent_id integer,
    kind text NOT NULL,
    name text NOT NULL,
    topic text,
    avatar_mxc text,
    order_key text NOT NULL,
    matrix_room_id text,
    gate_tier text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    banner_mxc text,
    discord_import_id text,
    CONSTRAINT community_spaces_kind_check CHECK ((kind = ANY (ARRAY['hub'::text, 'category'::text, 'gate'::text])))
);

--
-- Name: TABLE community_spaces; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.community_spaces IS 'The community''s spaces as the streamer wants them (v165): the hub, its categories, and hidden tier gate spaces. matrix_room_id NULL = not created in Matrix yet.';

--
-- Name: COLUMN community_spaces.banner_mxc; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.community_spaces.banner_mxc IS 'the space''s banner (an mxc:// address), written on the space as app.blackbranch.banner by the reconciler; NULL = none';

--
-- Name: COLUMN community_spaces.discord_import_id; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.community_spaces.discord_import_id IS 'the Discord category this space was imported from (v176); NULL = not imported. A second import matches on it.';

--
-- Name: community_spaces_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.community_spaces_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: community_spaces_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.community_spaces_id_seq OWNED BY site.community_spaces.id;

--
-- Name: community_unbans; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.community_unbans (
    matrix_id text NOT NULL,
    lifted_at timestamp with time zone DEFAULT now() NOT NULL,
    lifted_by text
);

--
-- Name: TABLE community_unbans; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.community_unbans IS 'Permanent site bans a moderator lifted (v166; a timeout is never recorded): the community reconciler lifts the room bans of the people listed since its last successful apply run. Rows older than 30 days are pruned.';

--
-- Name: device_health; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.device_health (
    session_id uuid NOT NULL,
    seq integer NOT NULL,
    first_at timestamp with time zone DEFAULT now() NOT NULL,
    last_at timestamp with time zone DEFAULT now() NOT NULL,
    build_id text,
    matrix_id text,
    route text NOT NULL,
    device_class text NOT NULL,
    narrow boolean,
    user_agent text,
    device_memory real,
    hw_concurrency smallint,
    effective_type text,
    save_data boolean,
    dpr real,
    open_ms bigint DEFAULT 0 NOT NULL,
    visible_ms bigint DEFAULT 0 NOT NULL,
    loaf_count integer DEFAULT 0 NOT NULL,
    loaf_blocking_ms integer DEFAULT 0 NOT NULL,
    loaf_worst jsonb,
    inp_ms integer,
    inp jsonb,
    cls real,
    req_count integer DEFAULT 0 NOT NULL,
    bytes jsonb DEFAULT '{}'::jsonb NOT NULL,
    socket_reconnects integer DEFAULT 0 NOT NULL,
    player jsonb,
    decode jsonb,
    frames jsonb,
    anim jsonb,
    settings jsonb,
    heap_start_mb real,
    heap_peak_mb real,
    socket_opens integer
);

--
-- Name: COLUMN device_health.socket_opens; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.device_health.socket_opens IS 'chat socket connections that really opened this page session; NULL = the page did not report it (older build)';

--
-- Name: discord_puppets; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.discord_puppets (
    discord_id text NOT NULL,
    puppet_mxid text NOT NULL,
    seen_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT discord_puppets_discord_id_check CHECK ((discord_id ~ '^[0-9]{17,20}$'::text)),
    CONSTRAINT discord_puppets_puppet_mxid_check CHECK ((puppet_mxid ~ '^@[^:[:space:]]{1,255}:[^[:space:]]{1,255}$'::text))
);

--
-- Name: TABLE discord_puppets; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.discord_puppets IS 'The Discord bridge''s Matrix account for a Discord user (OOYE sim, via the door). Who it IS comes only from site.accounts provider discord (or a deleted account''s stream.erased_restrictions row). v189, task 70.';

--
-- Name: donations; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.donations (
    id bigint NOT NULL,
    stripe_session_id text,
    stripe_payment_intent text,
    matrix_id text,
    display_name text,
    message text,
    amount_cents integer NOT NULL,
    currency text DEFAULT 'usd'::text NOT NULL,
    status text DEFAULT 'completed'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    anonymous boolean DEFAULT false NOT NULL,
    refunded_at timestamp with time zone,
    provider text DEFAULT 'stripe'::text NOT NULL,
    external_id text,
    provider_ref text,
    hide_styling boolean DEFAULT false NOT NULL
);

--
-- Name: donations_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

ALTER TABLE site.donations ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME site.donations_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

--
-- Name: federated_pending; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.federated_pending (
    token text NOT NULL,
    matrix_id text NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '00:02:00'::interval) NOT NULL,
    session_id uuid
);

--
-- Name: forum_mirror; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.forum_mirror (
    id smallint DEFAULT 1 NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    discord_guild_id text,
    discord_channel_id text,
    room_row_id integer,
    tag_map jsonb DEFAULT '[]'::jsonb NOT NULL,
    out_cursor text,
    in_cursor bigint DEFAULT 0 NOT NULL,
    paired_at timestamp with time zone,
    paused_at timestamp with time zone,
    paused_by text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by text,
    carry_discord_files boolean DEFAULT true NOT NULL,
    discord_bytes_hour bigint DEFAULT 524288000 NOT NULL,
    discord_bytes_author_hour bigint DEFAULT 52428800 NOT NULL,
    CONSTRAINT forum_mirror_discord_bytes_author_hour_check CHECK ((discord_bytes_author_hour >= 0)),
    CONSTRAINT forum_mirror_discord_bytes_hour_check CHECK ((discord_bytes_hour >= 0)),
    CONSTRAINT forum_mirror_discord_channel_id_check CHECK ((discord_channel_id ~ '^[0-9]{17,20}$'::text)),
    CONSTRAINT forum_mirror_discord_guild_id_check CHECK ((discord_guild_id ~ '^[0-9]{17,20}$'::text)),
    CONSTRAINT forum_mirror_id_check CHECK ((id = 1)),
    CONSTRAINT forum_mirror_in_cursor_check CHECK ((in_cursor >= 0)),
    CONSTRAINT forum_mirror_tag_map_check CHECK ((jsonb_typeof(tag_map) = 'array'::text))
);

--
-- Name: TABLE forum_mirror; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.forum_mirror IS 'v188: the forum mirror''s one pairing (a site forum ↔ a Discord forum channel), its switch (off by default) and read positions.';

--
-- Name: forum_mirror_faces; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.forum_mirror_faces (
    matrix_id text NOT NULL,
    face_key text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT forum_mirror_faces_face_key_check CHECK ((face_key ~ '^[A-Za-z0-9_-]{32}$'::text))
);

--
-- Name: TABLE forum_mirror_faces; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.forum_mirror_faces IS 'v188: the random key Discord fetches a mirrored site author''s picture by.';

--
-- Name: forum_mirror_items; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.forum_mirror_items (
    id bigint NOT NULL,
    kind text NOT NULL,
    origin text NOT NULL,
    post_id bigint,
    matrix_room_id text NOT NULL,
    matrix_event_id text NOT NULL,
    discord_thread_id text NOT NULL,
    discord_message_id text NOT NULL,
    discord_webhook_id text,
    content jsonb,
    removed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT forum_mirror_items_check CHECK (((kind = 'post'::text) = (post_id IS NULL))),
    CONSTRAINT forum_mirror_items_check1 CHECK (((kind = 'comment'::text) OR (discord_message_id = discord_thread_id))),
    CONSTRAINT forum_mirror_items_discord_message_id_check CHECK ((discord_message_id ~ '^[0-9]{17,20}$'::text)),
    CONSTRAINT forum_mirror_items_discord_thread_id_check CHECK ((discord_thread_id ~ '^[0-9]{17,20}$'::text)),
    CONSTRAINT forum_mirror_items_discord_webhook_id_check CHECK ((discord_webhook_id ~ '^[0-9]{17,20}$'::text)),
    CONSTRAINT forum_mirror_items_kind_check CHECK ((kind = ANY (ARRAY['post'::text, 'comment'::text]))),
    CONSTRAINT forum_mirror_items_origin_check CHECK ((origin = ANY (ARRAY['site'::text, 'discord'::text])))
);

--
-- Name: TABLE forum_mirror_items; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.forum_mirror_items IS 'v188: one row per mirrored post or comment (site event ↔ Discord message) with the side it came from; an echo is never sent back.';

--
-- Name: forum_mirror_items_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.forum_mirror_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: forum_mirror_items_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.forum_mirror_items_id_seq OWNED BY site.forum_mirror_items.id;

--
-- Name: forum_mirror_jobs; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.forum_mirror_jobs (
    id bigint NOT NULL,
    direction text NOT NULL,
    op text NOT NULL,
    source_key text NOT NULL,
    payload jsonb NOT NULL,
    state text DEFAULT 'waiting'::text NOT NULL,
    reason text,
    tries integer DEFAULT 0 NOT NULL,
    next_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    done_at timestamp with time zone,
    CONSTRAINT forum_mirror_jobs_direction_check CHECK ((direction = ANY (ARRAY['out'::text, 'in'::text]))),
    CONSTRAINT forum_mirror_jobs_op_check CHECK ((op = ANY (ARRAY['post'::text, 'comment'::text, 'edit'::text, 'delete'::text, 'retitle'::text, 'react'::text, 'unreact'::text]))),
    CONSTRAINT forum_mirror_jobs_reason_check CHECK ((char_length(reason) <= 300)),
    CONSTRAINT forum_mirror_jobs_source_key_check CHECK (((char_length(source_key) >= 1) AND (char_length(source_key) <= 300))),
    CONSTRAINT forum_mirror_jobs_state_check CHECK ((state = ANY (ARRAY['waiting'::text, 'done'::text, 'skipped'::text, 'filtered'::text, 'banned'::text, 'limited'::text, 'refused'::text, 'failed'::text, 'unsure'::text]))),
    CONSTRAINT forum_mirror_jobs_tries_check CHECK ((tries >= 0))
);

--
-- Name: TABLE forum_mirror_jobs; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.forum_mirror_jobs IS 'v188: one row per source event to mirror, its state and the fixed reason it was not mirrored; kept 30 days.';

--
-- Name: forum_mirror_jobs_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.forum_mirror_jobs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: forum_mirror_jobs_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.forum_mirror_jobs_id_seq OWNED BY site.forum_mirror_jobs.id;

--
-- Name: forum_mirror_media; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.forum_mirror_media (
    mxc text NOT NULL,
    item_id bigint,
    matrix_event_id text,
    source_key text NOT NULL,
    discord_user_id text,
    bytes bigint DEFAULT 0 NOT NULL,
    state text DEFAULT 'kept'::text NOT NULL,
    reason text,
    tries integer DEFAULT 0 NOT NULL,
    next_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    purged_at timestamp with time zone,
    CONSTRAINT forum_mirror_media_bytes_check CHECK ((bytes >= 0)),
    CONSTRAINT forum_mirror_media_discord_user_id_check CHECK ((discord_user_id ~ '^[0-9]{17,20}$'::text)),
    CONSTRAINT forum_mirror_media_mxc_check CHECK ((mxc ~ '^mxc://[^/[:space:]]+/[A-Za-z0-9_-]+$'::text)),
    CONSTRAINT forum_mirror_media_reason_check CHECK ((char_length(reason) <= 300)),
    CONSTRAINT forum_mirror_media_source_key_check CHECK (((length(source_key) >= 1) AND (length(source_key) <= 300))),
    CONSTRAINT forum_mirror_media_state_check CHECK ((state = ANY (ARRAY['kept'::text, 'purge'::text, 'purged'::text, 'byhand'::text]))),
    CONSTRAINT forum_mirror_media_tries_check CHECK ((tries >= 0))
);

--
-- Name: forum_mirror_parts; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.forum_mirror_parts (
    id bigint NOT NULL,
    item_id bigint NOT NULL,
    ordinal integer NOT NULL,
    matrix_event_id text NOT NULL,
    removed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT forum_mirror_parts_ordinal_check CHECK ((ordinal >= 1))
);

--
-- Name: forum_mirror_parts_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.forum_mirror_parts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: forum_mirror_parts_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.forum_mirror_parts_id_seq OWNED BY site.forum_mirror_parts.id;

--
-- Name: forum_mirror_reactions; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.forum_mirror_reactions (
    id bigint NOT NULL,
    item_id bigint NOT NULL,
    direction text NOT NULL,
    emoji_key text NOT NULL,
    site_event_id text,
    sender_matrix_id text,
    written_as text,
    discord_user_id text,
    removed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT forum_mirror_reactions_check CHECK (((direction = 'in'::text) OR (discord_user_id IS NULL))),
    CONSTRAINT forum_mirror_reactions_check1 CHECK (((direction = 'out'::text) OR (discord_user_id IS NOT NULL))),
    CONSTRAINT forum_mirror_reactions_direction_check CHECK ((direction = ANY (ARRAY['out'::text, 'in'::text]))),
    CONSTRAINT forum_mirror_reactions_discord_user_id_check CHECK ((discord_user_id ~ '^[0-9]{17,20}$'::text)),
    CONSTRAINT forum_mirror_reactions_emoji_key_check CHECK (((length(emoji_key) >= 1) AND (length(emoji_key) <= 300)))
);

--
-- Name: forum_mirror_reactions_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.forum_mirror_reactions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: forum_mirror_reactions_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.forum_mirror_reactions_id_seq OWNED BY site.forum_mirror_reactions.id;

--
-- Name: forum_pins; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.forum_pins (
    room_id text NOT NULL,
    event_id text NOT NULL,
    pinned_by text NOT NULL,
    pinned_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: forum_votes; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.forum_votes (
    room_id text NOT NULL,
    event_id text NOT NULL,
    voter_matrix_id text NOT NULL,
    author_matrix_id text NOT NULL,
    vote smallint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT forum_votes_vote_check CHECK ((vote = ANY (ARRAY['-1'::integer, 1])))
);

--
-- Name: gift_pending; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.gift_pending (
    id bigint NOT NULL,
    stripe_session_id text NOT NULL,
    gifter_matrix_id text,
    months integer NOT NULL,
    claimed_by text,
    claimed_at timestamp with time zone,
    claim_expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    anonymous boolean DEFAULT false NOT NULL,
    reversed_by text
);

--
-- Name: COLUMN gift_pending.reversed_by; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.gift_pending.reversed_by IS 'the gift_reversals.ref that withdrew this unclaimed slot; a withdrawn slot cannot be claimed';

--
-- Name: gift_pending_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

ALTER TABLE site.gift_pending ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME site.gift_pending_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

--
-- Name: gift_reversals; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.gift_reversals (
    ref text NOT NULL,
    stripe_session_id text NOT NULL,
    reason text NOT NULL,
    amount_cents integer,
    purchase_cents integer,
    purchase_slots integer,
    slot_cents integer,
    remainder_cents integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    restored_at timestamp with time zone,
    CONSTRAINT gift_reversals_reason_check CHECK ((reason = ANY (ARRAY['refund'::text, 'dispute'::text])))
);

--
-- Name: gift_subscriptions; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.gift_subscriptions (
    id bigint NOT NULL,
    stripe_session_id text NOT NULL,
    gifter_matrix_id text,
    recipient_matrix_id text NOT NULL,
    tier text DEFAULT 'supporter'::text NOT NULL,
    months integer NOT NULL,
    kind text DEFAULT 'direct'::text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    anonymous boolean DEFAULT false NOT NULL,
    follows_subscription boolean DEFAULT false NOT NULL,
    reversed_by text,
    expires_before_reversal timestamp with time zone,
    reversed_at timestamp with time zone,
    follows_before_reversal boolean,
    starts_at timestamp with time zone NOT NULL
);

--
-- Name: COLUMN gift_subscriptions.follows_subscription; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.gift_subscriptions.follows_subscription IS 'true = granted behind a paid subscription: re-dated to begin when the paid term ends (giftQueue.ts)';

--
-- Name: COLUMN gift_subscriptions.reversed_by; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.gift_subscriptions.reversed_by IS 'the gift_reversals.ref that ended this gift; NULL = not ended by a refund or dispute';

--
-- Name: COLUMN gift_subscriptions.starts_at; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.gift_subscriptions.starts_at IS 'when the gift begins; written by the grant, the renewal mover and a restored reversal, never derived from expires_at (month arithmetic clamps). Rows from before v172 were backfilled and may be a day early at month ends';

--
-- Name: gift_subscriptions_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

ALTER TABLE site.gift_subscriptions ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME site.gift_subscriptions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

--
-- Name: house_looks; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.house_looks (
    slot smallint NOT NULL,
    name text,
    settings jsonb NOT NULL,
    updated_by text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT house_looks_slot_check CHECK (((slot >= 1) AND (slot <= 4)))
);

--
-- Name: instance_config; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.instance_config (
    key text NOT NULL,
    value jsonb NOT NULL,
    updated_by text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: instance_content; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.instance_content (
    key text NOT NULL,
    body text NOT NULL,
    updated_by text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: instance_history; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.instance_history (
    id bigint NOT NULL,
    key text NOT NULL,
    tier text NOT NULL,
    action text NOT NULL,
    old_value jsonb,
    new_value jsonb,
    last4 text,
    updated_by text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: instance_history_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.instance_history_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: instance_history_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.instance_history_id_seq OWNED BY site.instance_history.id;

--
-- Name: instance_secret_tests; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.instance_secret_tests (
    key text NOT NULL,
    package text NOT NULL,
    tested_at timestamp with time zone DEFAULT now() NOT NULL,
    ok boolean NOT NULL,
    detail text,
    source text,
    last4 text
);

--
-- Name: instance_secrets; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.instance_secrets (
    key text NOT NULL,
    ciphertext text NOT NULL,
    last4 text NOT NULL,
    updated_by text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: ledger_credits; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.ledger_credits (
    spend_id text NOT NULL,
    kind text NOT NULL,
    payload jsonb,
    amount_cents integer NOT NULL,
    currency text NOT NULL,
    paid_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT (now() + '00:10:00'::interval) NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    last_outcome text,
    delivered_at timestamp with time zone,
    refused_at timestamp with time zone,
    settled_at timestamp with time zone,
    settled_by text,
    CONSTRAINT ledger_credits_kind_check CHECK ((kind = ANY (ARRAY['donation'::text, 'gift'::text, 'sub'::text]))),
    CONSTRAINT ledger_credits_payload_check CHECK (((payload IS NOT NULL) OR (delivered_at IS NOT NULL) OR (settled_at IS NOT NULL))),
    CONSTRAINT ledger_credits_settled_check CHECK (((settled_at IS NULL) OR ((refused_at IS NOT NULL) AND (settled_by IS NOT NULL)))),
    CONSTRAINT ledger_credits_spend_id_check CHECK (((length(spend_id) >= 1) AND (length(spend_id) <= 200)))
);

--
-- Name: TABLE ledger_credits; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.ledger_credits IS 'v193: one row per recorded payment''s support-ledger credit (the /chat/event spendId). Owed until delivered_at; web ledgerCredits.ts writes and sweeps it. Rows from before v193 do not exist (treated as delivered).';

--
-- Name: COLUMN ledger_credits.settled_at; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.ledger_credits.settled_at IS 'v194: an admin marked this refused credit settled by hand (dealt with outside the site). Not a delivery; never sent again. delivered_at beside it: a send already in flight landed after.';

--
-- Name: COLUMN ledger_credits.settled_by; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.ledger_credits.settled_by IS 'v194: the account id of the admin who marked it settled by hand.';

--
-- Name: lockdown; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.lockdown (
    id integer NOT NULL,
    signups_disabled boolean DEFAULT false NOT NULL,
    reason text,
    updated_by text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    crosspost_disabled boolean DEFAULT false NOT NULL,
    min_account_age_days integer DEFAULT 0 NOT NULL,
    link_gate text DEFAULT 'off'::text NOT NULL,
    ingest_paused text[] DEFAULT '{}'::text[] NOT NULL,
    sub_only boolean DEFAULT false NOT NULL,
    expires_at timestamp with time zone,
    until_stream text,
    signups_disabled_at timestamp with time zone,
    CONSTRAINT lockdown_id_check CHECK ((id = 1)),
    CONSTRAINT lockdown_link_gate_check CHECK ((link_gate = ANY (ARRAY['off'::text, 'flag'::text, 'hold'::text])))
);

--
-- Name: sessions; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.sessions (
    stream_id text NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    ended_at timestamp with time zone,
    avg_message_words double precision,
    yt_video_id text,
    signal_started_at timestamp with time zone,
    signal_ended_at timestamp with time zone,
    signal_from text,
    CONSTRAINT sessions_signal_from_check CHECK ((signal_from = ANY (ARRAY['encoder'::text, 'platform'::text])))
);

--
-- Name: lockdown_now; Type: VIEW; Schema: site; Owner: -
--

CREATE VIEW site.lockdown_now AS
 SELECT l.id,
    (l.signups_disabled AND (NOT x.expired)) AS signups_disabled,
    (l.crosspost_disabled AND (NOT x.expired)) AS crosspost_disabled,
        CASE
            WHEN x.expired THEN 0
            ELSE l.min_account_age_days
        END AS min_account_age_days,
        CASE
            WHEN x.expired THEN '{}'::text[]
            ELSE l.ingest_paused
        END AS ingest_paused,
    (l.sub_only AND (NOT x.expired)) AS sub_only,
    l.expires_at,
    x.expired,
    l.link_gate,
    l.reason,
    l.updated_by,
    l.updated_at,
    l.until_stream
   FROM (site.lockdown l
     CROSS JOIN LATERAL ( SELECT (((l.expires_at IS NOT NULL) AND (l.expires_at <= now())) OR ((l.until_stream IS NOT NULL) AND (NOT (EXISTS ( SELECT 1
                   FROM stream.sessions s
                  WHERE ((s.stream_id = l.until_stream) AND (s.ended_at IS NULL))))))) AS expired) x);

--
-- Name: memory_opt_outs; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.memory_opt_outs (
    matrix_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: message_votes; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.message_votes (
    platform text NOT NULL,
    message_id bigint NOT NULL,
    voter_matrix_id text NOT NULL,
    vote smallint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT message_votes_vote_check CHECK ((vote = ANY (ARRAY['-1'::integer, 1])))
);

--
-- Name: mod_log; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.mod_log (
    id bigint NOT NULL,
    action text NOT NULL,
    target_id text NOT NULL,
    performed_by text NOT NULL,
    duration_minutes integer,
    expires_at timestamp with time zone,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    batch_id uuid
);

--
-- Name: mod_log_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.mod_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: mod_log_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.mod_log_id_seq OWNED BY site.mod_log.id;

--
-- Name: oauth_clients; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.oauth_clients (
    registration_endpoint text NOT NULL,
    redirect_uri text NOT NULL,
    client_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: TABLE oauth_clients; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.oauth_clients IS 'The public OAuth client this site registered (RFC 7591) at an outside account server, keyed by the registration endpoint it was registered at and the redirect URI (v168). Reused by every sign-in to that server.';

--
-- Name: payment_events; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.payment_events (
    id bigint NOT NULL,
    provider text DEFAULT 'stripe'::text NOT NULL,
    event_id text NOT NULL,
    event_type text NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    session_id text,
    payment_intent_id text,
    charge_id text,
    subscription_id text,
    matrix_id text,
    kind text,
    amount_cents integer,
    currency text,
    outcome text NOT NULL,
    reason_code text,
    decline_code text,
    reason_text text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: payment_events_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

ALTER TABLE site.payment_events ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME site.payment_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

--
-- Name: payment_reversals; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.payment_reversals (
    ref text NOT NULL,
    payment_key text,
    payment_id text,
    cents bigint,
    reason text,
    status text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT payment_reversals_cents_check CHECK ((cents > 0)),
    CONSTRAINT payment_reversals_opened_has_payment CHECK (((status = 'cancelled'::text) OR ((payment_key IS NOT NULL) AND (payment_id IS NOT NULL) AND (cents IS NOT NULL) AND (reason IS NOT NULL)))),
    CONSTRAINT payment_reversals_payment_key_check CHECK ((payment_key = ANY (ARRAY['payment_intent'::text, 'capture_id'::text]))),
    CONSTRAINT payment_reversals_reason_check CHECK ((reason = ANY (ARRAY['refund'::text, 'dispute'::text]))),
    CONSTRAINT payment_reversals_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'applied'::text, 'cancelled'::text])))
);

--
-- Name: paypal_coin_orders; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.paypal_coin_orders (
    external_id text NOT NULL,
    matrix_id text NOT NULL,
    amount_cents integer NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    capture_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    CONSTRAINT paypal_coin_orders_amount_cents_check CHECK ((amount_cents > 0)),
    CONSTRAINT paypal_coin_orders_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'completed'::text])))
);

--
-- Name: pinned_messages; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.pinned_messages (
    id bigint NOT NULL,
    platform text NOT NULL,
    message_id bigint NOT NULL,
    username text NOT NULL,
    message text NOT NULL,
    emotes jsonb,
    auto boolean DEFAULT false NOT NULL,
    pinned_by text,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    unpinned_at timestamp with time zone,
    ended_by text,
    CONSTRAINT pinned_messages_ended_by_check CHECK (((ended_by IS NULL) OR ((ended_by = ANY (ARRAY['replaced'::text, 'expired'::text, 'takedown'::text])) AND (NOT active))))
);

--
-- Name: COLUMN pinned_messages.ended_by; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.pinned_messages.ended_by IS 'How the pin ended: replaced | expired | takedown; NULL while active (and on pins that ended before v186). Home''s Highlights shows only active, replaced and expired pins.';

--
-- Name: pinned_messages_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.pinned_messages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: pinned_messages_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.pinned_messages_id_seq OWNED BY site.pinned_messages.id;

--
-- Name: platform_account_age; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.platform_account_age (
    platform text NOT NULL,
    platform_id text NOT NULL,
    account_created_at timestamp with time zone,
    checked_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: COLUMN platform_account_age.account_created_at; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.platform_account_age.account_created_at IS 'NULL = unknown (platform exposes no date, or returned one predating the platform itself). Never store an epoch date as real.';

--
-- Name: platform_links; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.platform_links (
    matrix_id text NOT NULL,
    platform text NOT NULL,
    platform_id text NOT NULL,
    canonical_id text NOT NULL
);

--
-- Name: platform_mod_actions; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.platform_mod_actions (
    id bigint NOT NULL,
    action text NOT NULL,
    platform text NOT NULL,
    performed_by text NOT NULL,
    target_id text,
    target_platform_id text,
    broadcaster_id text,
    message_id text,
    duration_seconds integer,
    ok boolean NOT NULL,
    status integer,
    detail text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    acted_via text,
    platform_ref text,
    batch_id uuid
);

--
-- Name: platform_mod_actions_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.platform_mod_actions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: platform_mod_actions_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.platform_mod_actions_id_seq OWNED BY site.platform_mod_actions.id;

--
-- Name: platform_mod_events; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.platform_mod_events (
    id bigint NOT NULL,
    platform text NOT NULL,
    kind text NOT NULL,
    platform_user_id text,
    canonical_id text NOT NULL,
    username text,
    duration_seconds integer,
    expires_at timestamp with time zone,
    by_platform_user_id text,
    by_name text,
    platform_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    mod_log_id bigint NOT NULL,
    dismissed_by text,
    dismissed_at timestamp with time zone,
    answered_at timestamp with time zone,
    CONSTRAINT platform_mod_events_check CHECK (((dismissed_by IS NULL) = (dismissed_at IS NULL))),
    CONSTRAINT platform_mod_events_duration_seconds_check CHECK (((duration_seconds IS NULL) OR (duration_seconds > 0))),
    CONSTRAINT platform_mod_events_kind_check CHECK ((kind = ANY (ARRAY['ban'::text, 'timeout'::text, 'unban'::text, 'removed'::text]))),
    CONSTRAINT platform_mod_events_platform_check CHECK ((platform = ANY (ARRAY['twitch'::text, 'kick'::text, 'youtube'::text])))
);

--
-- Name: platform_mod_events_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.platform_mod_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: platform_mod_events_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.platform_mod_events_id_seq OWNED BY site.platform_mod_events.id;

--
-- Name: platform_purge_calls; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.platform_purge_calls (
    id bigint NOT NULL,
    platform text NOT NULL,
    batch_id uuid NOT NULL,
    message_id text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT platform_purge_calls_platform_check CHECK ((platform = ANY (ARRAY['kick'::text, 'youtube'::text])))
);

--
-- Name: platform_purge_calls_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.platform_purge_calls_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: platform_purge_calls_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.platform_purge_calls_id_seq OWNED BY site.platform_purge_calls.id;

--
-- Name: platform_purge_items; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.platform_purge_items (
    batch_id uuid NOT NULL,
    platform text NOT NULL,
    message_id text NOT NULL,
    target_id text NOT NULL,
    state text DEFAULT 'pending'::text NOT NULL,
    tries smallint DEFAULT 0 NOT NULL,
    attempted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT platform_purge_items_platform_check CHECK ((platform = ANY (ARRAY['kick'::text, 'youtube'::text]))),
    CONSTRAINT platform_purge_items_state_check CHECK ((state = ANY (ARRAY['pending'::text, 'sending'::text, 'deleted'::text, 'gone'::text, 'failed'::text, 'stuck'::text])))
);

--
-- Name: player_source_snapshots; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.player_source_snapshots (
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    streamplace integer DEFAULT 0 NOT NULL,
    youtube integer DEFAULT 0 NOT NULL,
    twitch integer DEFAULT 0 NOT NULL,
    community integer DEFAULT 0 NOT NULL,
    radio integer DEFAULT 0 NOT NULL,
    folded integer DEFAULT 0 NOT NULL,
    native integer DEFAULT 0 NOT NULL,
    kick integer DEFAULT 0 NOT NULL
);

--
-- Name: prelink_marks; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.prelink_marks (
    matrix_id text NOT NULL,
    platform text NOT NULL,
    platform_id text NOT NULL,
    kind text NOT NULL,
    marked_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: presence; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.presence (
    matrix_id text NOT NULL,
    last_beat timestamp with time zone,
    last_visible timestamp with time zone,
    last_community timestamp with time zone,
    page text DEFAULT 'other'::text NOT NULL,
    status text DEFAULT 'online'::text NOT NULL,
    status_text text DEFAULT ''::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT presence_status_chk CHECK ((status = ANY (ARRAY['online'::text, 'idle'::text, 'dnd'::text, 'invisible'::text])))
);

--
-- Name: provider_tokens; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.provider_tokens (
    provider text NOT NULL,
    access_token text,
    refresh_token text,
    expires_at timestamp with time zone,
    seed_hash text,
    refreshed_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    renewing_until timestamp with time zone,
    account_id text,
    account_name text,
    connected_at timestamp with time zone,
    refused_at timestamp with time zone,
    CONSTRAINT provider_tokens_provider_check CHECK ((provider = ANY (ARRAY['patreon'::text, 'twitch-bot'::text])))
);

--
-- Name: TABLE provider_tokens; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.provider_tokens IS 'A service''s token pair the site keeps renewed, one row per service, encrypted (web tokenCrypto.ts). patreon: the campaign''s members are read with it (web/app/lib/patreonApi.ts writes it). twitch-bot: the bot''s own Twitch account, which reads and writes chat (web/app/lib/twitchBot.ts writes it).';

--
-- Name: push_address_deliveries; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.push_address_deliveries (
    event_id bigint NOT NULL,
    address_id bigint NOT NULL,
    status text NOT NULL,
    tries smallint DEFAULT 0 NOT NULL,
    next_at timestamp with time zone,
    last_error text,
    done_at timestamp with time zone,
    held_until timestamp with time zone,
    CONSTRAINT push_address_deliveries_check CHECK (((status = 'held'::text) = (held_until IS NOT NULL))),
    CONSTRAINT push_address_deliveries_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'sent'::text, 'failed'::text, 'expired'::text, 'held'::text])))
);

--
-- Name: TABLE push_address_deliveries; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.push_address_deliveries IS 'v184: the send queue for people''s own push addresses (same lease as site.push_deliveries).';

--
-- Name: push_addresses; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.push_addresses (
    id bigint NOT NULL,
    matrix_id text NOT NULL,
    url text NOT NULL,
    token text,
    state text DEFAULT 'unconfirmed'::text NOT NULL,
    code_hash text,
    code_expires_at timestamp with time zone,
    code_tries smallint DEFAULT 0 NOT NULL,
    kinds text[] DEFAULT '{}'::text[] NOT NULL,
    matrix_pushkey text,
    matrix_pushkey_hash text,
    pusher_device text,
    pusher_session uuid,
    fails smallint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    confirmed_at timestamp with time zone,
    last_test_at timestamp with time zone,
    last_success_at timestamp with time zone,
    last_failure_at timestamp with time zone,
    last_error text,
    CONSTRAINT push_addresses_code_hash_check CHECK (((code_hash IS NULL) OR (char_length(code_hash) = 43))),
    CONSTRAINT push_addresses_kinds_check CHECK ((kinds <@ ARRAY['golive'::text, 'announcement'::text, 'dm'::text, 'mention'::text, 'report'::text])),
    CONSTRAINT push_addresses_pushkey_check CHECK ((((matrix_pushkey IS NULL) = (matrix_pushkey_hash IS NULL)) AND ((matrix_pushkey_hash IS NULL) OR (char_length(matrix_pushkey_hash) = 43)))),
    CONSTRAINT push_addresses_state_check CHECK ((state = ANY (ARRAY['unconfirmed'::text, 'on'::text, 'stopped'::text]))),
    CONSTRAINT push_addresses_url_check CHECK (((char_length(url) >= 12) AND (char_length(url) <= 300)))
);

--
-- Name: TABLE push_addresses; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.push_addresses IS 'v184: a person''s own push address (an ntfy topic), used only after the code from a test was typed back; token encrypted, never sent out.';

--
-- Name: push_addresses_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.push_addresses_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: push_addresses_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.push_addresses_id_seq OWNED BY site.push_addresses.id;

--
-- Name: push_deliveries; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.push_deliveries (
    event_id bigint NOT NULL,
    subscription_id bigint NOT NULL,
    status text NOT NULL,
    tries smallint DEFAULT 0 NOT NULL,
    next_at timestamp with time zone,
    last_error text,
    done_at timestamp with time zone,
    held_until timestamp with time zone,
    CONSTRAINT push_deliveries_held_check CHECK (((status = 'held'::text) = (held_until IS NOT NULL))),
    CONSTRAINT push_deliveries_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'sent'::text, 'failed'::text, 'expired'::text, 'held'::text])))
);

--
-- Name: TABLE push_deliveries; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.push_deliveries IS 'The notification send queue (v182): one row per event and device; pending rows are claimed under a lease.';

--
-- Name: COLUMN push_deliveries.held_until; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.push_deliveries.held_until IS 'v184: a delivery held for quiet hours (status held) waits for the summary at this instant.';

--
-- Name: push_events; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.push_events (
    id bigint NOT NULL,
    kind text NOT NULL,
    stream_id text,
    announcement_id bigint,
    payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    report_id bigint,
    source_key text,
    room_id text,
    CONSTRAINT push_events_kind_check CHECK ((kind = ANY (ARRAY['golive'::text, 'announcement'::text, 'dm'::text, 'mention'::text, 'report'::text, 'summary'::text]))),
    CONSTRAINT push_events_source_check CHECK ((((kind = 'golive'::text) = (stream_id IS NOT NULL)) AND ((kind = 'announcement'::text) = (announcement_id IS NOT NULL)) AND ((kind = 'report'::text) = (report_id IS NOT NULL)) AND ((kind = ANY (ARRAY['dm'::text, 'mention'::text, 'summary'::text])) = (source_key IS NOT NULL)) AND ((kind = ANY (ARRAY['dm'::text, 'mention'::text])) = (room_id IS NOT NULL)) AND ((source_key IS NULL) OR (char_length(source_key) <= 300)) AND ((room_id IS NULL) OR (char_length(room_id) <= 255))))
);

--
-- Name: TABLE push_events; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.push_events IS 'What is sent as a notification (v182): one per go-live event, one per admin announcement; the payload is fixed when it is taken.';

--
-- Name: push_events_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.push_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: push_events_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.push_events_id_seq OWNED BY site.push_events.id;

--
-- Name: push_person; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.push_person (
    matrix_id text NOT NULL,
    quiet_zone text,
    quiet_start smallint,
    quiet_end smallint,
    tests_day date,
    tests_n smallint DEFAULT 0 NOT NULL,
    viewing_rooms text[],
    viewing_until timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT push_person_quiet_check CHECK ((((quiet_zone IS NULL) = (quiet_start IS NULL)) AND ((quiet_start IS NULL) = (quiet_end IS NULL)) AND ((quiet_start IS NULL) OR (quiet_start <> quiet_end)))),
    CONSTRAINT push_person_quiet_end_check CHECK (((quiet_end IS NULL) OR ((quiet_end >= 0) AND (quiet_end <= 1439)))),
    CONSTRAINT push_person_quiet_start_check CHECK (((quiet_start IS NULL) OR ((quiet_start >= 0) AND (quiet_start <= 1439)))),
    CONSTRAINT push_person_quiet_zone_check CHECK (((quiet_zone IS NULL) OR ((char_length(quiet_zone) >= 1) AND (char_length(quiet_zone) <= 64)))),
    CONSTRAINT push_person_viewing_rooms_check CHECK (((viewing_rooms IS NULL) OR (cardinality(viewing_rooms) <= 8)))
);

--
-- Name: TABLE push_person; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.push_person IS 'v184: a person''s own notification settings (quiet hours, their zone), the day''s test sends to their own addresses, the rooms on screen.';

--
-- Name: push_subscriptions; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.push_subscriptions (
    id bigint NOT NULL,
    matrix_id text NOT NULL,
    session_id uuid NOT NULL,
    endpoint text NOT NULL,
    p256dh text NOT NULL,
    auth text NOT NULL,
    server_key text NOT NULL,
    kinds text[] DEFAULT '{golive,announcement}'::text[] NOT NULL,
    label text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_success_at timestamp with time zone,
    last_failure_at timestamp with time zone,
    last_error text,
    matrix_pushkey text,
    matrix_pushkey_hash text,
    pusher_device text,
    viewing_rooms text[],
    viewing_until timestamp with time zone,
    CONSTRAINT push_subscriptions_auth_check CHECK (((char_length(auth) >= 16) AND (char_length(auth) <= 32))),
    CONSTRAINT push_subscriptions_endpoint_check CHECK (((char_length(endpoint) >= 12) AND (char_length(endpoint) <= 1000))),
    CONSTRAINT push_subscriptions_kinds_check CHECK ((kinds <@ ARRAY['golive'::text, 'announcement'::text, 'dm'::text, 'mention'::text, 'report'::text])),
    CONSTRAINT push_subscriptions_label_check CHECK (((label IS NULL) OR (char_length(label) <= 80))),
    CONSTRAINT push_subscriptions_p256dh_check CHECK (((char_length(p256dh) >= 80) AND (char_length(p256dh) <= 100))),
    CONSTRAINT push_subscriptions_pushkey_check CHECK ((((matrix_pushkey IS NULL) = (matrix_pushkey_hash IS NULL)) AND ((matrix_pushkey_hash IS NULL) OR (char_length(matrix_pushkey_hash) = 43)) AND ((viewing_rooms IS NULL) OR (cardinality(viewing_rooms) <= 8)))),
    CONSTRAINT push_subscriptions_server_key_check CHECK (((char_length(server_key) >= 80) AND (char_length(server_key) <= 100)))
);

--
-- Name: TABLE push_subscriptions; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.push_subscriptions IS 'Devices a signed-in person turned notifications on for (v182, web push/). Ends with the sign-in it was made in (session_id cascade).';

--
-- Name: COLUMN push_subscriptions.matrix_pushkey; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.push_subscriptions.matrix_pushkey IS 'v183: the Matrix pusher''s pushkey, encrypted like the Matrix tokens; NULL = no pusher (no dm/mention kind).';

--
-- Name: COLUMN push_subscriptions.matrix_pushkey_hash; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.push_subscriptions.matrix_pushkey_hash IS 'v183: sha256 (base64url) of the pushkey — how the push gateway finds the device; unknown = rejected.';

--
-- Name: push_subscriptions_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.push_subscriptions_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: push_subscriptions_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.push_subscriptions_id_seq OWNED BY site.push_subscriptions.id;

--
-- Name: reports; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.reports (
    id bigint NOT NULL,
    reported_id text,
    reporter_id text NOT NULL,
    reason text,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    reported_canonical_id text,
    message_platform text,
    message_id text,
    resolved_by text,
    resolved_at timestamp with time zone,
    CONSTRAINT reports_target_check CHECK (((reported_id IS NOT NULL) OR (reported_canonical_id IS NOT NULL)))
);

--
-- Name: reports_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.reports_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: reports_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.reports_id_seq OWNED BY site.reports.id;

--
-- Name: rss_feeds; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.rss_feeds (
    id integer NOT NULL,
    title text NOT NULL,
    url text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    last_polled_at timestamp with time zone,
    poll_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: rss_feeds_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.rss_feeds_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: rss_feeds_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.rss_feeds_id_seq OWNED BY site.rss_feeds.id;

--
-- Name: rss_items; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.rss_items (
    id bigint NOT NULL,
    feed_id integer NOT NULL,
    guid text NOT NULL,
    title text NOT NULL,
    link text,
    summary text,
    image_url text,
    published_at timestamp with time zone,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: rss_items_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.rss_items_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: rss_items_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.rss_items_id_seq OWNED BY site.rss_items.id;

--
-- Name: setting_presets; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.setting_presets (
    matrix_id text NOT NULL,
    slot smallint NOT NULL,
    name text,
    settings jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT setting_presets_slot_check CHECK (((slot >= 1) AND (slot <= 4)))
);

--
-- Name: signup_answers; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.signup_answers (
    matrix_id text NOT NULL,
    key text NOT NULL,
    value text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: sticker_boosts; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.sticker_boosts (
    id bigint NOT NULL,
    original_message_id bigint NOT NULL,
    booster_matrix_id text NOT NULL,
    coins integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT sticker_boosts_coins_check CHECK ((coins > 0))
);

--
-- Name: sticker_boosts_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.sticker_boosts_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: sticker_boosts_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.sticker_boosts_id_seq OWNED BY site.sticker_boosts.id;

--
-- Name: store_price_state; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.store_price_state (
    id integer NOT NULL,
    e_value numeric(8,3) NOT NULL,
    computed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT store_price_state_e_value_check CHECK ((e_value > (0)::numeric)),
    CONSTRAINT store_price_state_id_check CHECK ((id = 1))
);

--
-- Name: store_prices; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.store_prices (
    item_key text NOT NULL,
    base_streams numeric(8,3) NOT NULL,
    price bigint NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT store_prices_base_streams_check CHECK ((base_streams > (0)::numeric)),
    CONSTRAINT store_prices_price_check CHECK ((price > 0))
);

--
-- Name: stream_title_sets; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.stream_title_sets (
    id bigint NOT NULL,
    platform text NOT NULL,
    title text NOT NULL,
    matrix_id text NOT NULL,
    set_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT stream_title_sets_platform_check CHECK ((platform = ANY (ARRAY['twitch'::text, 'youtube'::text, 'kick'::text, 'streamplace'::text]))),
    CONSTRAINT stream_title_sets_title_check CHECK (((char_length(title) >= 1) AND (char_length(title) <= 1000)))
);

--
-- Name: TABLE stream_title_sets; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.stream_title_sets IS 'v185: a title the site sent to a platform (Stream info) and the admin it was sent for; an own-account go-live post carries a title only when its newest row is that admin''s.';

--
-- Name: stream_title_sets_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.stream_title_sets_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: stream_title_sets_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.stream_title_sets_id_seq OWNED BY site.stream_title_sets.id;

--
-- Name: stripe_customers; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.stripe_customers (
    stripe_customer_id text NOT NULL,
    matrix_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: style_prices; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.style_prices (
    style_id text NOT NULL,
    price integer NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT style_prices_price_check CHECK ((price > 0))
);

--
-- Name: subscription_accounts; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.subscription_accounts (
    provider text NOT NULL,
    provider_user_id text NOT NULL,
    matrix_id text NOT NULL,
    linked_at timestamp with time zone DEFAULT now() NOT NULL,
    linked_via text NOT NULL,
    unlinking_at timestamp with time zone,
    CONSTRAINT subscription_accounts_linked_via_check CHECK ((linked_via = ANY (ARRAY['oauth'::text, 'code'::text, 'owner-approved'::text]))),
    CONSTRAINT subscription_accounts_provider_check CHECK ((provider = ANY (ARRAY['stripe'::text, 'paypal'::text, 'patreon'::text, 'kofi'::text, 'twitch'::text, 'kick'::text])))
);

--
-- Name: subscription_claims; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.subscription_claims (
    id bigint NOT NULL,
    matrix_id text NOT NULL,
    kind text NOT NULL,
    code_hash text,
    email_hmac text,
    typed_email text,
    status text DEFAULT 'open'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    CONSTRAINT subscription_claims_kind_check CHECK ((kind = ANY (ARRAY['code'::text, 'email'::text]))),
    CONSTRAINT subscription_claims_shape CHECK ((((kind = 'code'::text) AND (code_hash IS NOT NULL) AND (email_hmac IS NULL) AND (typed_email IS NULL)) OR ((kind = 'email'::text) AND (code_hash IS NULL) AND (email_hmac IS NOT NULL)))),
    CONSTRAINT subscription_claims_status_check CHECK ((status = ANY (ARRAY['open'::text, 'matched'::text, 'approved'::text, 'refused'::text, 'expired'::text])))
);

--
-- Name: subscription_claims_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

ALTER TABLE site.subscription_claims ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME site.subscription_claims_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

--
-- Name: subscription_events; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.subscription_events (
    provider text NOT NULL,
    event_id text NOT NULL,
    event_type text NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    occurred_at timestamp with time zone,
    external_id text,
    body jsonb,
    applied_at timestamp with time zone,
    outcome text,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone,
    CONSTRAINT subscription_events_outcome_check CHECK (((outcome IS NULL) OR (outcome = ANY (ARRAY['applied'::text, 'stale'::text, 'unclaimed'::text, 'ignored'::text])) OR (outcome ~~ 'failed:%'::text))),
    CONSTRAINT subscription_events_provider_check CHECK ((provider = ANY (ARRAY['stripe'::text, 'paypal'::text, 'patreon'::text, 'kofi'::text, 'twitch'::text, 'kick'::text])))
);

--
-- Name: subscription_intents; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.subscription_intents (
    id text NOT NULL,
    matrix_id text NOT NULL,
    provider text NOT NULL,
    tier text NOT NULL,
    plan_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '30 days'::interval) NOT NULL,
    external_id text,
    price_cents integer,
    currency text,
    CONSTRAINT subscription_intents_currency_check CHECK (((currency IS NULL) OR (currency ~ '^[a-z]{3}$'::text))),
    CONSTRAINT subscription_intents_id_check CHECK ((id ~ '^si_[0-9A-Za-z]{22}$'::text)),
    CONSTRAINT subscription_intents_price_cents_check CHECK (((price_cents IS NULL) OR (price_cents > 0))),
    CONSTRAINT subscription_intents_provider_check CHECK ((provider = ANY (ARRAY['stripe'::text, 'paypal'::text])))
);

--
-- Name: COLUMN subscription_intents.price_cents; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.subscription_intents.price_cents IS 'The plan''s monthly price when this subscribe started, in the currency''s minor units: the floor a payment of the subscription must meet to be credited. NULL on intents written before v164.';

--
-- Name: subscription_payments; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.subscription_payments (
    provider text NOT NULL,
    payment_id text NOT NULL,
    record_id bigint NOT NULL,
    amount_cents integer NOT NULL,
    currency text NOT NULL,
    net_cents integer,
    paid_at timestamp with time zone NOT NULL,
    spend_id text,
    credit text,
    refunded_at timestamp with time zone,
    reversed_at timestamp with time zone,
    CONSTRAINT subscription_payments_credit_check CHECK (((credit IS NULL) OR (credit = ANY (ARRAY['pending'::text, 'landed'::text, 'refused'::text])))),
    CONSTRAINT subscription_payments_provider_check CHECK ((provider = ANY (ARRAY['stripe'::text, 'paypal'::text, 'patreon'::text, 'kofi'::text, 'twitch'::text, 'kick'::text])))
);

--
-- Name: subscription_records; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.subscription_records (
    id bigint NOT NULL,
    provider text NOT NULL,
    external_id text NOT NULL,
    matrix_id text,
    account_ref text,
    tier text,
    status text NOT NULL,
    provider_status text NOT NULL,
    renews boolean DEFAULT true NOT NULL,
    period_end timestamp with time zone,
    access_until timestamp with time zone,
    source_event_at timestamp with time zone NOT NULL,
    last_checked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT subscription_records_provider_check CHECK ((provider = ANY (ARRAY['stripe'::text, 'paypal'::text, 'patreon'::text, 'kofi'::text, 'twitch'::text, 'kick'::text, 'youtube'::text]))),
    CONSTRAINT subscription_records_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'active'::text, 'past_due'::text, 'paused'::text, 'ended'::text])))
);

--
-- Name: TABLE subscription_records; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON TABLE site.subscription_records IS 'One row per subscription per service (subscription sources, v161). Written only by web subscriptions/state.ts (writeTransition); a viewer is a Supporter while any entitling row is theirs.';

--
-- Name: COLUMN subscription_records.status; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.subscription_records.status IS 'Normalised: pending | active | past_due | paused | ended. active and past_due entitle. provider_status keeps the service''s own word.';

--
-- Name: COLUMN subscription_records.access_until; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.subscription_records.access_until IS 'NULL = status alone decides (Stripe). Else access stops at this time, with no job and no write.';

--
-- Name: COLUMN subscription_records.source_event_at; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.subscription_records.source_event_at IS 'The ordering stamp of the last write; an observation strictly older than it is dropped as stale.';

--
-- Name: subscription_records_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

ALTER TABLE site.subscription_records ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME site.subscription_records_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

--
-- Name: subscriptions; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.subscriptions (
    matrix_id text NOT NULL,
    stripe_customer_id text,
    stripe_sub_id text,
    tier text,
    status text,
    current_period_end timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    stripe_event_at timestamp with time zone,
    cancel_at_period_end boolean DEFAULT false NOT NULL
);

--
-- Name: COLUMN subscriptions.stripe_event_at; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.subscriptions.stripe_event_at IS 'Stripe Event.created of the event that last wrote this row. Used by the billing webhook to drop out-of-order deliveries so a stale event cannot resurrect a canceled subscription. NULL = written before migrate-v73.';

--
-- Name: support_tickets; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.support_tickets (
    id bigint NOT NULL,
    matrix_id text NOT NULL,
    kind text NOT NULL,
    body text NOT NULL,
    transcript jsonb,
    status text DEFAULT 'open'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone,
    resolved_by text,
    CONSTRAINT support_tickets_kind_check CHECK ((kind = ANY (ARRAY['bug'::text, 'other'::text]))),
    CONSTRAINT support_tickets_status_check CHECK ((status = ANY (ARRAY['open'::text, 'resolved'::text])))
);

--
-- Name: support_tickets_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.support_tickets_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: support_tickets_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.support_tickets_id_seq OWNED BY site.support_tickets.id;

--
-- Name: user_behavior; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.user_behavior (
    matrix_id text NOT NULL,
    hidden jsonb DEFAULT '[]'::jsonb NOT NULL,
    words jsonb DEFAULT '[]'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: user_emotes; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.user_emotes (
    matrix_id text NOT NULL,
    emotes jsonb NOT NULL,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: user_marks; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.user_marks (
    id bigint NOT NULL,
    canonical_id text,
    matrix_id text,
    platform text,
    platform_user text,
    reason text NOT NULL,
    source text NOT NULL,
    evidence bigint[] DEFAULT '{}'::bigint[] NOT NULL,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    cleared_by text,
    cleared_at timestamp with time zone,
    clear_note text,
    CONSTRAINT user_marks_check CHECK (((canonical_id IS NOT NULL) OR (matrix_id IS NOT NULL)))
);

--
-- Name: user_marks_id_seq; Type: SEQUENCE; Schema: site; Owner: -
--

CREATE SEQUENCE site.user_marks_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: user_marks_id_seq; Type: SEQUENCE OWNED BY; Schema: site; Owner: -
--

ALTER SEQUENCE site.user_marks_id_seq OWNED BY site.user_marks.id;

--
-- Name: user_nudges; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.user_nudges (
    matrix_id text NOT NULL,
    kind text NOT NULL,
    dismissed_at timestamp with time zone DEFAULT now() NOT NULL,
    count integer DEFAULT 1 NOT NULL,
    never boolean DEFAULT false NOT NULL
);

--
-- Name: user_sessions; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.user_sessions (
    session_id uuid DEFAULT gen_random_uuid() NOT NULL,
    matrix_id text NOT NULL,
    mx_device_id text NOT NULL,
    mx_access_token text,
    mx_refresh_token text,
    mx_token_expires bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen timestamp with time zone DEFAULT now() NOT NULL,
    signed_in_at timestamp with time zone DEFAULT now(),
    oidc_token_endpoint text,
    oidc_client_id text,
    oidc_revocation_endpoint text
);

--
-- Name: COLUMN user_sessions.oidc_client_id; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.user_sessions.oidc_client_id IS 'The outside server''s client this session''s tokens were issued to (v168); NULL = an own-server session, or one from before v168 (site.users.oidc_* then).';

--
-- Name: user_settings; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.user_settings (
    matrix_id text NOT NULL,
    settings jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    device_class text DEFAULT 'desktop'::text NOT NULL,
    CONSTRAINT user_settings_device_class_check CHECK ((device_class = ANY (ARRAY['desktop'::text, 'mobile'::text])))
);

--
-- Name: user_slow_mode; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.user_slow_mode (
    matrix_id text NOT NULL,
    seconds integer NOT NULL,
    expires_at timestamp with time zone,
    set_by text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT user_slow_mode_seconds_check CHECK ((seconds > 0))
);

--
-- Name: user_style_unlocks; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.user_style_unlocks (
    matrix_id text NOT NULL,
    style_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: users; Type: TABLE; Schema: site; Owner: -
--

CREATE TABLE site.users (
    matrix_id text NOT NULL,
    display_name text,
    email text,
    avatar_url text,
    is_admin boolean DEFAULT false NOT NULL,
    is_mod boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    username_color character varying(7),
    mx_refresh_token text,
    mx_access_token text,
    mx_token_expires bigint,
    homeserver text,
    oidc_token_endpoint text,
    oidc_client_id text,
    mx_device_id text,
    display_name_changed_at timestamp with time zone,
    profile_synced_at timestamp with time zone,
    username_style jsonb,
    banner_mxc text,
    is_bot boolean DEFAULT false NOT NULL,
    bio text,
    deleted_at timestamp with time zone,
    show_links boolean DEFAULT false NOT NULL,
    is_staff boolean DEFAULT false NOT NULL,
    tip_hide_styling boolean DEFAULT false NOT NULL
);

--
-- Name: COLUMN users.mx_refresh_token; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.users.mx_refresh_token IS 'Superseded by site.user_sessions (v24); emptied by v169; to be dropped.';

--
-- Name: COLUMN users.mx_access_token; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.users.mx_access_token IS 'Superseded by site.user_sessions (v24); emptied by v169; to be dropped.';

--
-- Name: COLUMN users.mx_token_expires; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.users.mx_token_expires IS 'Superseded by site.user_sessions (v24); emptied by v169; to be dropped.';

--
-- Name: COLUMN users.mx_device_id; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.users.mx_device_id IS 'Superseded by site.user_sessions (v24); emptied by v169; to be dropped.';

--
-- Name: COLUMN users.is_staff; Type: COMMENT; Schema: site; Owner: -
--

COMMENT ON COLUMN site.users.is_staff IS 'The Staff role (v165, spec §4.2): moderate and edit channels, not roles, access, retention or encryption.';

--
-- Name: bot_impressions; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.bot_impressions (
    user_id text NOT NULL,
    impression text NOT NULL,
    interactions integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    today text,
    yesterday text,
    today_date date
);

--
-- Name: bot_memory; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.bot_memory (
    id bigint NOT NULL,
    kind text NOT NULL,
    slot text,
    body text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT bot_memory_kind_check CHECK ((kind = ANY (ARRAY['dynamic'::text, 'lore'::text])))
);

--
-- Name: bot_memory_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.bot_memory_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: bot_memory_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.bot_memory_id_seq OWNED BY stream.bot_memory.id;

--
-- Name: bot_responses; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.bot_responses (
    id bigint NOT NULL,
    trigger_kind text NOT NULL,
    trigger_ref text,
    target text,
    user_name text,
    prompt_excerpt text,
    response_text text NOT NULL,
    model text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone
);

--
-- Name: bot_responses_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.bot_responses_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: bot_responses_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.bot_responses_id_seq OWNED BY stream.bot_responses.id;

--
-- Name: bot_trace; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.bot_trace (
    id bigint NOT NULL,
    ts timestamp with time zone DEFAULT now() NOT NULL,
    mode text,
    gear text,
    surface text,
    username text,
    trigger_text text,
    think_used boolean DEFAULT false NOT NULL,
    budget_hit boolean DEFAULT false NOT NULL,
    tool_calls jsonb,
    notes_preview text,
    reply text,
    drop_reason text,
    think_ms integer,
    speak_ms integer,
    total_ms integer,
    tokens_in integer,
    tokens_out integer,
    web_searches integer,
    model text,
    mood text,
    dispatched boolean DEFAULT false NOT NULL,
    snapped boolean DEFAULT false NOT NULL,
    snap_leak_retry boolean DEFAULT false NOT NULL,
    rut_hits jsonb,
    rut_retry_used boolean,
    drift jsonb,
    prompts_hash text,
    said_lines integer,
    picture boolean
);

--
-- Name: COLUMN bot_trace.rut_hits; Type: COMMENT; Schema: stream; Owner: -
--

COMMENT ON COLUMN stream.bot_trace.rut_hits IS 'P-B phrase governor: the overused 3/4-grams detected in this reply, or [] when clean. NULL = pre-v106.';

--
-- Name: COLUMN bot_trace.rut_retry_used; Type: COMMENT; Schema: stream; Owner: -
--

COMMENT ON COLUMN stream.bot_trace.rut_retry_used IS 'P-B phrase governor: true when the single best-of-two resample was spent on this reply.';

--
-- Name: COLUMN bot_trace.drift; Type: COMMENT; Schema: stream; Owner: -
--

COMMENT ON COLUMN stream.bot_trace.drift IS 'P-C endogenous affect: {weather, lull, simmer, late} as they stood for this generation.';

--
-- Name: bot_trace_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.bot_trace_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: bot_trace_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.bot_trace_id_seq OWNED BY stream.bot_trace.id;

--
-- Name: chat_log; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.chat_log (
    id bigint NOT NULL,
    user_id text NOT NULL,
    platform text NOT NULL,
    username text NOT NULL,
    message text NOT NULL,
    stream_id text,
    is_bot boolean DEFAULT false NOT NULL,
    is_mod boolean DEFAULT false NOT NULL,
    is_vip boolean DEFAULT false NOT NULL,
    is_member boolean DEFAULT false NOT NULL,
    karma double precision,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    tier text,
    reply_to_id bigint,
    reply_to_username text,
    reply_to_text text,
    emotes jsonb,
    platform_msg_id text,
    username_color text,
    is_deleted boolean DEFAULT false NOT NULL,
    clean_word_count smallint,
    intelligence double precision,
    gifs jsonb
);

--
-- Name: chat_log_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.chat_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: chat_log_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.chat_log_id_seq OWNED BY stream.chat_log.id;

--
-- Name: delivery_counts; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.delivery_counts (
    path text NOT NULL,
    bucket timestamp with time zone NOT NULL,
    ok integer DEFAULT 0 NOT NULL,
    refused integer DEFAULT 0 NOT NULL,
    unexplained integer DEFAULT 0 NOT NULL
);

--
-- Name: delivery_failures; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.delivery_failures (
    id bigint NOT NULL,
    path text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    class text NOT NULL,
    code text,
    error text,
    ref text,
    CONSTRAINT delivery_failures_class_check CHECK ((class = ANY (ARRAY['refused'::text, 'unexplained'::text])))
);

--
-- Name: delivery_failures_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.delivery_failures_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: delivery_failures_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.delivery_failures_id_seq OWNED BY stream.delivery_failures.id;

--
-- Name: delivery_paths; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.delivery_paths (
    path text NOT NULL,
    last_ok_at timestamp with time zone,
    last_fail_at timestamp with time zone,
    failing_since timestamp with time zone,
    fail_streak integer DEFAULT 0 NOT NULL,
    last_code text,
    last_error text,
    alarmed_since timestamp with time zone,
    pending_alarm text,
    CONSTRAINT delivery_paths_path_check CHECK ((path ~ '^[a-z][a-z0-9-]{0,30}/[a-z0-9][a-z0-9._-]{0,47}$'::text)),
    CONSTRAINT delivery_paths_pending_alarm_check CHECK ((pending_alarm = ANY (ARRAY['fail'::text, 'recover'::text])))
);

--
-- Name: erased_restrictions; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.erased_restrictions (
    platform text NOT NULL,
    platform_id text NOT NULL,
    matrix_id text NOT NULL,
    reason text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone,
    CONSTRAINT erased_restrictions_reason_check CHECK ((reason = ANY (ARRAY['ban'::text, 'case'::text])))
);

--
-- Name: go_live_events; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.go_live_events (
    stream_id text NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: TABLE go_live_events; Type: COMMENT; Schema: stream; Owner: -
--

COMMENT ON TABLE stream.go_live_events IS 'One row per stream that went live (v181, stream-api go-live.js); a session opening within an hour of the last one''s end has none.';

--
-- Name: links; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.links (
    platform text NOT NULL,
    platform_id text NOT NULL,
    canonical text NOT NULL
);

--
-- Name: live_lines; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.live_lines (
    id bigint NOT NULL,
    stream_id text NOT NULL,
    source text NOT NULL,
    label text,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    text text NOT NULL,
    CONSTRAINT live_lines_source_check CHECK ((source ~ '^[a-z0-9_-]{1,16}$'::text))
);

--
-- Name: live_lines_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.live_lines_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: live_lines_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.live_lines_id_seq OWNED BY stream.live_lines.id;

--
-- Name: memory_opt_out_platform_ids; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.memory_opt_out_platform_ids (
    platform text NOT NULL,
    platform_id text NOT NULL
);

--
-- Name: message_embeddings; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.message_embeddings (
    id bigint NOT NULL,
    source text NOT NULL,
    source_id bigint NOT NULL,
    username text,
    message text NOT NULL,
    embedding public.vector(1536) NOT NULL,
    model text DEFAULT 'text-embedding-3-small'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    target_name text
);

--
-- Name: message_embeddings_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.message_embeddings_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: message_embeddings_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.message_embeddings_id_seq OWNED BY stream.message_embeddings.id;

--
-- Name: nameidx; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.nameidx (
    name_lower text NOT NULL,
    canonical text NOT NULL
);

--
-- Name: patreon_pledges; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.patreon_pledges (
    member_id text NOT NULL,
    pledge_start timestamp with time zone NOT NULL,
    first_event text NOT NULL,
    first_charge_status text,
    seen_at timestamp with time zone DEFAULT now() NOT NULL,
    credited_at timestamp with time zone,
    credited_charge_date timestamp with time zone,
    reversed_at timestamp with time zone,
    credited_cents integer,
    credited_event_id text,
    CONSTRAINT patreon_pledges_credit_complete CHECK ((((credited_at IS NULL) = (credited_charge_date IS NULL)) AND ((credited_at IS NULL) = (credited_cents IS NULL)) AND ((credited_at IS NULL) = (credited_event_id IS NULL)) AND ((credited_cents IS NULL) OR (credited_cents > 0))))
);

--
-- Name: TABLE patreon_pledges; Type: COMMENT; Schema: stream; Owner: -
--

COMMENT ON TABLE stream.patreon_pledges IS 'Patreon pledge chains seen starting (member id + pledge_relationship_start): the evidence a later Paid charge is a new pledge, and which charge was credited. stream-api patreon-pledges.js is the only writer.';

--
-- Name: platform_credentials; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.platform_credentials (
    platform text NOT NULL,
    client_id text,
    client_secret text,
    refresh_token text,
    access_token text,
    expires_at timestamp with time zone,
    account text,
    origin text,
    embed_domain text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: poll_votes; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.poll_votes (
    poll_id bigint NOT NULL,
    voter_key text NOT NULL,
    option_n integer NOT NULL,
    platform text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: polls; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.polls (
    id bigint NOT NULL,
    stream_id text,
    question text NOT NULL,
    options jsonb NOT NULL,
    created_by text,
    created_by_name text,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    ended_at timestamp with time zone,
    status text DEFAULT 'active'::text NOT NULL,
    card_id bigint
);

--
-- Name: polls_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.polls_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: polls_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.polls_id_seq OWNED BY stream.polls.id;

--
-- Name: reader_gaps; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.reader_gaps (
    id bigint NOT NULL,
    platform text NOT NULL,
    from_at timestamp with time zone NOT NULL,
    to_at timestamp with time zone NOT NULL,
    why text,
    CONSTRAINT reader_gaps_order_check CHECK ((to_at >= from_at)),
    CONSTRAINT reader_gaps_platform_check CHECK ((platform ~ '^[a-z0-9][a-z0-9._-]{0,47}$'::text))
);

--
-- Name: reader_gaps_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.reader_gaps_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: reader_gaps_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.reader_gaps_id_seq OWNED BY stream.reader_gaps.id;

--
-- Name: recording_pieces; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.recording_pieces (
    id bigint NOT NULL,
    stream_id text NOT NULL,
    platform text NOT NULL,
    recording_id text NOT NULL,
    first_frame_at timestamp with time zone,
    length_s double precision,
    present boolean DEFAULT true NOT NULL,
    checked_at timestamp with time zone DEFAULT now() NOT NULL,
    reported_start_at timestamp with time zone,
    reported_end_at timestamp with time zone,
    unsure boolean DEFAULT false NOT NULL,
    first_frame_by text,
    first_frame_margin_s real,
    hearing_tries smallint DEFAULT 0 NOT NULL,
    CONSTRAINT recording_pieces_first_frame_by_check CHECK (((first_frame_by IS NULL) OR (first_frame_by = 'sound'::text))),
    CONSTRAINT recording_pieces_first_frame_measured_check CHECK (((first_frame_at IS NULL) = (first_frame_by IS NULL))),
    CONSTRAINT recording_pieces_platform_check CHECK ((platform = ANY (ARRAY['peertube'::text, 'youtube'::text, 'twitch'::text])))
);

--
-- Name: recording_pieces_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.recording_pieces_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: recording_pieces_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.recording_pieces_id_seq OWNED BY stream.recording_pieces.id;

--
-- Name: sound_prints; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.sound_prints (
    stream_id text NOT NULL,
    rate smallint NOT NULL,
    starts double precision[] NOT NULL,
    counts integer[] NOT NULL,
    packed bytea NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL
);

--
-- Name: stream_chapters; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.stream_chapters (
    id bigint NOT NULL,
    stream_id text NOT NULL,
    at timestamp with time zone NOT NULL,
    title text NOT NULL
);

--
-- Name: stream_chapters_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.stream_chapters_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: stream_chapters_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.stream_chapters_id_seq OWNED BY stream.stream_chapters.id;

--
-- Name: stream_check_runs; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.stream_check_runs (
    stream_id text NOT NULL,
    ran_at timestamp with time zone NOT NULL,
    final boolean NOT NULL,
    window_end timestamp with time zone,
    results jsonb NOT NULL,
    pushed text[] DEFAULT '{}'::text[] NOT NULL
);

--
-- Name: subtitle_tracks; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.subtitle_tracks (
    piece_id bigint NOT NULL,
    language text NOT NULL,
    first_frame_at timestamp with time zone NOT NULL,
    length_s double precision,
    written_at timestamp with time zone DEFAULT now() NOT NULL,
    failed_tries smallint DEFAULT 0 NOT NULL
);

--
-- Name: support_events; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.support_events (
    id bigint NOT NULL,
    user_id text NOT NULL,
    platform text NOT NULL,
    username text NOT NULL,
    amount_usd numeric(10,2) NOT NULL,
    event_type text,
    stream_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    tier text,
    months integer,
    event_id text,
    reverses_id bigint,
    admitted_usd numeric(10,2),
    CONSTRAINT support_events_admitted_usd_range CHECK (((admitted_usd IS NULL) OR ((admitted_usd >= (0)::numeric) AND (admitted_usd <= amount_usd)))),
    CONSTRAINT support_events_reversal_shape CHECK (((reverses_id IS NULL) OR ((event_type = ANY (ARRAY['reversal'::text, 'reversal-restore'::text])) AND (stream_id IS NULL))))
);

--
-- Name: COLUMN support_events.admitted_usd; Type: COMMENT; Schema: stream; Owner: -
--

COMMENT ON COLUMN stream.support_events.admitted_usd IS 'Amount of this credit the per-stream support bar and the timer admitted: its net after any refunds already recorded before it landed. NULL = the whole amount_usd.';

--
-- Name: support_events_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.support_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: support_events_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.support_events_id_seq OWNED BY stream.support_events.id;

--
-- Name: support_reversal_holds; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.support_reversal_holds (
    event_id text NOT NULL,
    ref text NOT NULL,
    reason text,
    share numeric,
    status text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT support_reversal_holds_opened_has_reason CHECK (((status = 'cancelled'::text) OR (reason IS NOT NULL))),
    CONSTRAINT support_reversal_holds_reason_check CHECK ((reason = ANY (ARRAY['refund'::text, 'dispute'::text]))),
    CONSTRAINT support_reversal_holds_share_check CHECK (((share > (0)::numeric) AND (share <= (1)::numeric))),
    CONSTRAINT support_reversal_holds_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'applied'::text, 'cancelled'::text])))
);

--
-- Name: timer_state; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.timer_state (
    id smallint DEFAULT 1 NOT NULL,
    running boolean DEFAULT false NOT NULL,
    remaining_sec numeric DEFAULT 10800 NOT NULL,
    cap_enabled boolean DEFAULT true NOT NULL,
    cap_sec integer DEFAULT 28800 NOT NULL,
    usd_per_hour numeric DEFAULT 40 NOT NULL,
    fill_usd numeric DEFAULT 200 NOT NULL,
    base_sec integer DEFAULT 10800 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    lock_at_zero boolean DEFAULT false NOT NULL,
    low_pulse_enabled boolean DEFAULT true NOT NULL,
    low_threshold_sec integer DEFAULT 300 NOT NULL,
    low_ramp_rate numeric DEFAULT 1.6 NOT NULL,
    low_glow_max numeric DEFAULT 0.55 NOT NULL,
    night_active boolean DEFAULT false NOT NULL,
    night_duration_sec integer DEFAULT 0 NOT NULL,
    night_elapsed_sec integer DEFAULT 0 NOT NULL,
    night_seed_sec integer DEFAULT 7200 NOT NULL,
    night_price_cents integer DEFAULT 0 NOT NULL,
    night_blocks jsonb,
    night_overflow_cents integer DEFAULT 0 NOT NULL,
    night_started_at timestamp with time zone,
    paused_by text,
    running_since timestamp with time zone,
    CONSTRAINT timer_state_id_check CHECK ((id = 1)),
    CONSTRAINT timer_state_paused_by_check CHECK (((paused_by IS NULL) OR (paused_by = ANY (ARRAY['hand'::text, 'liveness'::text, 'scene'::text]))))
);

--
-- Name: COLUMN timer_state.lock_at_zero; Type: COMMENT; Schema: stream; Owner: -
--

COMMENT ON COLUMN stream.timer_state.lock_at_zero IS 'LEGACY (v111): retired by Fund the Night — kept for pre-v111 rollback only.';

--
-- Name: COLUMN timer_state.paused_by; Type: COMMENT; Schema: stream; Owner: -
--

COMMENT ON COLUMN stream.timer_state.paused_by IS 'v195: who holds the clock paused (hand | liveness | scene); NULL while it runs.';

--
-- Name: COLUMN timer_state.running_since; Type: COMMENT; Schema: stream; Owner: -
--

COMMENT ON COLUMN stream.timer_state.running_since IS 'v195: when the current running stretch began; NULL while paused. Bounds the liveness refund.';

--
-- Name: transcript_lines; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.transcript_lines (
    id bigint NOT NULL,
    stream_id text NOT NULL,
    language text NOT NULL,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone NOT NULL,
    speaker text,
    text text NOT NULL,
    word_starts integer[],
    reading_text text,
    reading_starts integer[],
    CONSTRAINT transcript_lines_speaker_check CHECK (((char_length(speaker) >= 1) AND (char_length(speaker) <= 40)))
);

--
-- Name: transcript_lines_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.transcript_lines_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: transcript_lines_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.transcript_lines_id_seq OWNED BY stream.transcript_lines.id;

--
-- Name: transcripts; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.transcripts (
    stream_id text NOT NULL,
    language text NOT NULL,
    posted_at timestamp with time zone DEFAULT now() NOT NULL,
    after_state text,
    after_spent_usd numeric DEFAULT 0 NOT NULL,
    made_from text,
    CONSTRAINT transcripts_after_state_check CHECK (((after_state IS NULL) OR (after_state = ANY (ARRAY['reading'::text, 'translating'::text, 'done'::text]))))
);

--
-- Name: COLUMN transcripts.made_from; Type: COMMENT; Schema: stream; Owner: -
--

COMMENT ON COLUMN stream.transcripts.made_from IS 'NULL: posted by the transcriber. Else the language this transcript was translated from by the after-stream pass (never written to YouTube; replaced when that language is posted again).';

--
-- Name: unpriced_support; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.unpriced_support (
    id bigint NOT NULL,
    event_id text,
    platform text NOT NULL,
    event_type text,
    user_id text,
    username text NOT NULL,
    amount_native numeric NOT NULL,
    currency text NOT NULL,
    raw text,
    message text,
    stream_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    reconciled_at timestamp with time zone,
    reconciled_amount_usd numeric(10,2),
    reason text DEFAULT 'unpriced'::text NOT NULL,
    CONSTRAINT unpriced_support_reason_check CHECK ((reason = ANY (ARRAY['unpriced'::text, 'ledger_failed'::text]))),
    CONSTRAINT unpriced_support_status_check CHECK ((status = ANY (ARRAY['open'::text, 'reconciled'::text, 'dismissed'::text])))
);

--
-- Name: unpriced_support_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.unpriced_support_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: unpriced_support_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.unpriced_support_id_seq OWNED BY stream.unpriced_support.id;

--
-- Name: user_stats; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.user_stats (
    user_id text NOT NULL,
    name text DEFAULT ''::text NOT NULL,
    activity bigint DEFAULT 0 NOT NULL,
    streams bigint DEFAULT 0 NOT NULL,
    karma double precision DEFAULT 0.5 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_member boolean DEFAULT false NOT NULL,
    sub_tier text,
    avg_message_words double precision,
    intelligence double precision,
    std_karma double precision,
    extreme_pct integer,
    intelligence_pct integer,
    karma_pct integer,
    intelligence_tier text,
    regularity_tier text,
    temperament_label text,
    word_count_tier text
);

--
-- Name: users; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.users (
    id text NOT NULL,
    name text DEFAULT ''::text NOT NULL,
    first_seen timestamp with time zone DEFAULT now() NOT NULL,
    last_seen timestamp with time zone DEFAULT now() NOT NULL,
    nickname text,
    pronouns text,
    timezone text,
    avatar_url text,
    pronouns_source text,
    alejo_checked_at timestamp with time zone,
    CONSTRAINT users_pronouns_source_check CHECK ((pronouns_source = ANY (ARRAY['self'::text, 'mod'::text, 'alejo'::text])))
);

--
-- Name: viewer_snapshots; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.viewer_snapshots (
    id bigint NOT NULL,
    stream_id text,
    twitch integer,
    youtube integer,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    kick integer,
    streamplace integer,
    total integer GENERATED ALWAYS AS ((((COALESCE(twitch, 0) + COALESCE(youtube, 0)) + COALESCE(kick, 0)) + COALESCE(streamplace, 0))) STORED
);

--
-- Name: viewer_snapshots_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.viewer_snapshots_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: viewer_snapshots_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.viewer_snapshots_id_seq OWNED BY stream.viewer_snapshots.id;

--
-- Name: webhook_deliveries; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.webhook_deliveries (
    id uuid NOT NULL,
    endpoint_id bigint NOT NULL,
    event text NOT NULL,
    body text NOT NULL,
    status text NOT NULL,
    tries smallint DEFAULT 0 NOT NULL,
    last_code smallint,
    last_error text,
    next_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    done_at timestamp with time zone,
    CONSTRAINT webhook_deliveries_body_check CHECK ((octet_length(body) <= 16384)),
    CONSTRAINT webhook_deliveries_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'delivered'::text, 'failed'::text, 'dropped'::text])))
);

--
-- Name: TABLE webhook_deliveries; Type: COMMENT; Schema: stream; Owner: -
--

COMMENT ON TABLE stream.webhook_deliveries IS 'Webhook deliveries (v177): pending rows are the queue (a restart resumes them), finished rows the log (newest 50 per endpoint kept).';

--
-- Name: webhook_endpoints; Type: TABLE; Schema: stream; Owner: -
--

CREATE TABLE stream.webhook_endpoints (
    id bigint NOT NULL,
    name text NOT NULL,
    url text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    events text[] DEFAULT '{}'::text[] NOT NULL,
    secret_ct text NOT NULL,
    failing_since timestamp with time zone,
    created_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT webhook_endpoints_name_check CHECK (((char_length(name) >= 1) AND (char_length(name) <= 40))),
    CONSTRAINT webhook_endpoints_secret_ct_check CHECK ((secret_ct ~~ 'v1:%'::text)),
    CONSTRAINT webhook_endpoints_url_check CHECK (((char_length(url) <= 500) AND (url ~~ 'https://%'::text)))
);

--
-- Name: TABLE webhook_endpoints; Type: COMMENT; Schema: stream; Owner: -
--

COMMENT ON TABLE stream.webhook_endpoints IS 'Webhook output endpoints (v177, ADR 0147). secret_ct: the random signing secret, encrypted under INSTANCE_MASTER_KEY (AAD webhook-endpoint:<id>).';

--
-- Name: webhook_endpoints_id_seq; Type: SEQUENCE; Schema: stream; Owner: -
--

CREATE SEQUENCE stream.webhook_endpoints_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: webhook_endpoints_id_seq; Type: SEQUENCE OWNED BY; Schema: stream; Owner: -
--

ALTER SEQUENCE stream.webhook_endpoints_id_seq OWNED BY stream.webhook_endpoints.id;

--
-- Name: admin_nicknames id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.admin_nicknames ALTER COLUMN id SET DEFAULT nextval('site.admin_nicknames_id_seq'::regclass);

--
-- Name: announcements id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.announcements ALTER COLUMN id SET DEFAULT nextval('site.announcements_id_seq'::regclass);

--
-- Name: automod_held id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.automod_held ALTER COLUMN id SET DEFAULT nextval('site.automod_held_id_seq'::regclass);

--
-- Name: badges id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.badges ALTER COLUMN id SET DEFAULT nextval('site.badges_id_seq'::regclass);

--
-- Name: chat_messages id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.chat_messages ALTER COLUMN id SET DEFAULT nextval('site.chat_messages_id_seq'::regclass);

--
-- Name: coin_ledger id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.coin_ledger ALTER COLUMN id SET DEFAULT nextval('site.coin_ledger_id_seq'::regclass);

--
-- Name: community_embeds id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_embeds ALTER COLUMN id SET DEFAULT nextval('site.community_embeds_id_seq'::regclass);

--
-- Name: community_loop_videos id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_loop_videos ALTER COLUMN id SET DEFAULT nextval('site.community_loop_videos_id_seq'::regclass);

--
-- Name: community_rooms id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_rooms ALTER COLUMN id SET DEFAULT nextval('site.community_rooms_id_seq'::regclass);

--
-- Name: community_runs id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_runs ALTER COLUMN id SET DEFAULT nextval('site.community_runs_id_seq'::regclass);

--
-- Name: community_spaces id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_spaces ALTER COLUMN id SET DEFAULT nextval('site.community_spaces_id_seq'::regclass);

--
-- Name: forum_mirror_items id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_items ALTER COLUMN id SET DEFAULT nextval('site.forum_mirror_items_id_seq'::regclass);

--
-- Name: forum_mirror_jobs id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_jobs ALTER COLUMN id SET DEFAULT nextval('site.forum_mirror_jobs_id_seq'::regclass);

--
-- Name: forum_mirror_parts id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_parts ALTER COLUMN id SET DEFAULT nextval('site.forum_mirror_parts_id_seq'::regclass);

--
-- Name: forum_mirror_reactions id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_reactions ALTER COLUMN id SET DEFAULT nextval('site.forum_mirror_reactions_id_seq'::regclass);

--
-- Name: instance_history id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.instance_history ALTER COLUMN id SET DEFAULT nextval('site.instance_history_id_seq'::regclass);

--
-- Name: mod_log id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.mod_log ALTER COLUMN id SET DEFAULT nextval('site.mod_log_id_seq'::regclass);

--
-- Name: pinned_messages id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.pinned_messages ALTER COLUMN id SET DEFAULT nextval('site.pinned_messages_id_seq'::regclass);

--
-- Name: platform_mod_actions id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.platform_mod_actions ALTER COLUMN id SET DEFAULT nextval('site.platform_mod_actions_id_seq'::regclass);

--
-- Name: platform_mod_events id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.platform_mod_events ALTER COLUMN id SET DEFAULT nextval('site.platform_mod_events_id_seq'::regclass);

--
-- Name: platform_purge_calls id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.platform_purge_calls ALTER COLUMN id SET DEFAULT nextval('site.platform_purge_calls_id_seq'::regclass);

--
-- Name: push_addresses id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_addresses ALTER COLUMN id SET DEFAULT nextval('site.push_addresses_id_seq'::regclass);

--
-- Name: push_events id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_events ALTER COLUMN id SET DEFAULT nextval('site.push_events_id_seq'::regclass);

--
-- Name: push_subscriptions id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_subscriptions ALTER COLUMN id SET DEFAULT nextval('site.push_subscriptions_id_seq'::regclass);

--
-- Name: reports id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.reports ALTER COLUMN id SET DEFAULT nextval('site.reports_id_seq'::regclass);

--
-- Name: rss_feeds id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.rss_feeds ALTER COLUMN id SET DEFAULT nextval('site.rss_feeds_id_seq'::regclass);

--
-- Name: rss_items id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.rss_items ALTER COLUMN id SET DEFAULT nextval('site.rss_items_id_seq'::regclass);

--
-- Name: sticker_boosts id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.sticker_boosts ALTER COLUMN id SET DEFAULT nextval('site.sticker_boosts_id_seq'::regclass);

--
-- Name: stream_title_sets id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.stream_title_sets ALTER COLUMN id SET DEFAULT nextval('site.stream_title_sets_id_seq'::regclass);

--
-- Name: support_tickets id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.support_tickets ALTER COLUMN id SET DEFAULT nextval('site.support_tickets_id_seq'::regclass);

--
-- Name: user_marks id; Type: DEFAULT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.user_marks ALTER COLUMN id SET DEFAULT nextval('site.user_marks_id_seq'::regclass);

--
-- Name: bot_memory id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.bot_memory ALTER COLUMN id SET DEFAULT nextval('stream.bot_memory_id_seq'::regclass);

--
-- Name: bot_responses id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.bot_responses ALTER COLUMN id SET DEFAULT nextval('stream.bot_responses_id_seq'::regclass);

--
-- Name: bot_trace id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.bot_trace ALTER COLUMN id SET DEFAULT nextval('stream.bot_trace_id_seq'::regclass);

--
-- Name: chat_log id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.chat_log ALTER COLUMN id SET DEFAULT nextval('stream.chat_log_id_seq'::regclass);

--
-- Name: delivery_failures id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.delivery_failures ALTER COLUMN id SET DEFAULT nextval('stream.delivery_failures_id_seq'::regclass);

--
-- Name: live_lines id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.live_lines ALTER COLUMN id SET DEFAULT nextval('stream.live_lines_id_seq'::regclass);

--
-- Name: message_embeddings id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.message_embeddings ALTER COLUMN id SET DEFAULT nextval('stream.message_embeddings_id_seq'::regclass);

--
-- Name: polls id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.polls ALTER COLUMN id SET DEFAULT nextval('stream.polls_id_seq'::regclass);

--
-- Name: reader_gaps id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.reader_gaps ALTER COLUMN id SET DEFAULT nextval('stream.reader_gaps_id_seq'::regclass);

--
-- Name: recording_pieces id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.recording_pieces ALTER COLUMN id SET DEFAULT nextval('stream.recording_pieces_id_seq'::regclass);

--
-- Name: stream_chapters id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.stream_chapters ALTER COLUMN id SET DEFAULT nextval('stream.stream_chapters_id_seq'::regclass);

--
-- Name: support_events id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.support_events ALTER COLUMN id SET DEFAULT nextval('stream.support_events_id_seq'::regclass);

--
-- Name: transcript_lines id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.transcript_lines ALTER COLUMN id SET DEFAULT nextval('stream.transcript_lines_id_seq'::regclass);

--
-- Name: unpriced_support id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.unpriced_support ALTER COLUMN id SET DEFAULT nextval('stream.unpriced_support_id_seq'::regclass);

--
-- Name: viewer_snapshots id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.viewer_snapshots ALTER COLUMN id SET DEFAULT nextval('stream.viewer_snapshots_id_seq'::regclass);

--
-- Name: webhook_endpoints id; Type: DEFAULT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.webhook_endpoints ALTER COLUMN id SET DEFAULT nextval('stream.webhook_endpoints_id_seq'::regclass);

--
-- Name: schema_migrations schema_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.schema_migrations
    ADD CONSTRAINT schema_migrations_pkey PRIMARY KEY (version);

--
-- Name: account_deletions account_deletions_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.account_deletions
    ADD CONSTRAINT account_deletions_pkey PRIMARY KEY (matrix_id);

--
-- Name: accounts accounts_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.accounts
    ADD CONSTRAINT accounts_pkey PRIMARY KEY (id);

--
-- Name: accounts accounts_provider_provider_account_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.accounts
    ADD CONSTRAINT accounts_provider_provider_account_id_key UNIQUE (provider, provider_account_id);

--
-- Name: admin_nicknames admin_nicknames_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.admin_nicknames
    ADD CONSTRAINT admin_nicknames_pkey PRIMARY KEY (id);

--
-- Name: ai_slots ai_slots_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.ai_slots
    ADD CONSTRAINT ai_slots_pkey PRIMARY KEY (slot_id);

--
-- Name: ai_usage ai_usage_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.ai_usage
    ADD CONSTRAINT ai_usage_pkey PRIMARY KEY (day, slot_id, connection_id, model);

--
-- Name: announcements announcements_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.announcements
    ADD CONSTRAINT announcements_pkey PRIMARY KEY (id);

--
-- Name: announcements announcements_request_key_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.announcements
    ADD CONSTRAINT announcements_request_key_key UNIQUE (request_key);

--
-- Name: announcements announcements_stream_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.announcements
    ADD CONSTRAINT announcements_stream_id_key UNIQUE (stream_id);

--
-- Name: atproto_oauth_state atproto_oauth_state_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.atproto_oauth_state
    ADD CONSTRAINT atproto_oauth_state_pkey PRIMARY KEY (key);

--
-- Name: atproto_sessions atproto_sessions_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.atproto_sessions
    ADD CONSTRAINT atproto_sessions_pkey PRIMARY KEY (did);

--
-- Name: automod_held automod_held_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.automod_held
    ADD CONSTRAINT automod_held_pkey PRIMARY KEY (id);

--
-- Name: automod_held automod_held_twitch_msg_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.automod_held
    ADD CONSTRAINT automod_held_twitch_msg_id_key UNIQUE (twitch_msg_id);

--
-- Name: badge_slots badge_slots_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.badge_slots
    ADD CONSTRAINT badge_slots_pkey PRIMARY KEY (matrix_id);

--
-- Name: badge_unlocks badge_unlocks_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.badge_unlocks
    ADD CONSTRAINT badge_unlocks_pkey PRIMARY KEY (matrix_id, badge_id);

--
-- Name: badges badges_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.badges
    ADD CONSTRAINT badges_pkey PRIMARY KEY (id);

--
-- Name: bans bans_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.bans
    ADD CONSTRAINT bans_pkey PRIMARY KEY (matrix_id);

--
-- Name: blocklist_overrides blocklist_overrides_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.blocklist_overrides
    ADD CONSTRAINT blocklist_overrides_pkey PRIMARY KEY (kind, term);

--
-- Name: chat_message_platform_copies chat_message_platform_copies_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.chat_message_platform_copies
    ADD CONSTRAINT chat_message_platform_copies_pkey PRIMARY KEY (site_msg_id, platform);

--
-- Name: chat_messages chat_messages_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.chat_messages
    ADD CONSTRAINT chat_messages_pkey PRIMARY KEY (id);

--
-- Name: chat_settings chat_settings_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.chat_settings
    ADD CONSTRAINT chat_settings_pkey PRIMARY KEY (id);

--
-- Name: client_errors client_errors_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.client_errors
    ADD CONSTRAINT client_errors_pkey PRIMARY KEY (fingerprint);

--
-- Name: coin_earn_stream coin_earn_stream_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.coin_earn_stream
    ADD CONSTRAINT coin_earn_stream_pkey PRIMARY KEY (matrix_id, stream_id);

--
-- Name: coin_earn_upvotes coin_earn_upvotes_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.coin_earn_upvotes
    ADD CONSTRAINT coin_earn_upvotes_pkey PRIMARY KEY (recipient, voter, stream_id);

--
-- Name: coin_ledger coin_ledger_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.coin_ledger
    ADD CONSTRAINT coin_ledger_pkey PRIMARY KEY (id);

--
-- Name: coin_wallets coin_wallets_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.coin_wallets
    ADD CONSTRAINT coin_wallets_pkey PRIMARY KEY (matrix_id);

--
-- Name: community_discord_import community_discord_import_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_discord_import
    ADD CONSTRAINT community_discord_import_pkey PRIMARY KEY (guild_id);

--
-- Name: community_discord_roles community_discord_roles_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_discord_roles
    ADD CONSTRAINT community_discord_roles_pkey PRIMARY KEY (role_id);

--
-- Name: community_embeds community_embeds_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_embeds
    ADD CONSTRAINT community_embeds_pkey PRIMARY KEY (id);

--
-- Name: community_loop_videos community_loop_videos_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_loop_videos
    ADD CONSTRAINT community_loop_videos_pkey PRIMARY KEY (id);

--
-- Name: community_roles community_roles_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_roles
    ADD CONSTRAINT community_roles_pkey PRIMARY KEY (key);

--
-- Name: community_rooms community_rooms_discord_channel_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_rooms
    ADD CONSTRAINT community_rooms_discord_channel_id_key UNIQUE (discord_channel_id);

--
-- Name: community_rooms community_rooms_discord_import_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_rooms
    ADD CONSTRAINT community_rooms_discord_import_id_key UNIQUE (discord_import_id);

--
-- Name: community_rooms community_rooms_matrix_room_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_rooms
    ADD CONSTRAINT community_rooms_matrix_room_id_key UNIQUE (matrix_room_id);

--
-- Name: community_rooms community_rooms_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_rooms
    ADD CONSTRAINT community_rooms_pkey PRIMARY KEY (id);

--
-- Name: community_runs community_runs_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_runs
    ADD CONSTRAINT community_runs_pkey PRIMARY KEY (id);

--
-- Name: community_spaces community_spaces_discord_import_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_spaces
    ADD CONSTRAINT community_spaces_discord_import_id_key UNIQUE (discord_import_id);

--
-- Name: community_spaces community_spaces_matrix_room_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_spaces
    ADD CONSTRAINT community_spaces_matrix_room_id_key UNIQUE (matrix_room_id);

--
-- Name: community_spaces community_spaces_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_spaces
    ADD CONSTRAINT community_spaces_pkey PRIMARY KEY (id);

--
-- Name: device_health device_health_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.device_health
    ADD CONSTRAINT device_health_pkey PRIMARY KEY (session_id);

--
-- Name: discord_puppets discord_puppets_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.discord_puppets
    ADD CONSTRAINT discord_puppets_pkey PRIMARY KEY (discord_id);

--
-- Name: discord_puppets discord_puppets_puppet_mxid_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.discord_puppets
    ADD CONSTRAINT discord_puppets_puppet_mxid_key UNIQUE (puppet_mxid);

--
-- Name: donations donations_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.donations
    ADD CONSTRAINT donations_pkey PRIMARY KEY (id);

--
-- Name: donations donations_provider_external_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.donations
    ADD CONSTRAINT donations_provider_external_key UNIQUE (provider, external_id);

--
-- Name: donations donations_stripe_session_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.donations
    ADD CONSTRAINT donations_stripe_session_id_key UNIQUE (stripe_session_id);

--
-- Name: federated_pending federated_pending_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.federated_pending
    ADD CONSTRAINT federated_pending_pkey PRIMARY KEY (token);

--
-- Name: forum_mirror_faces forum_mirror_faces_face_key_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_faces
    ADD CONSTRAINT forum_mirror_faces_face_key_key UNIQUE (face_key);

--
-- Name: forum_mirror_faces forum_mirror_faces_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_faces
    ADD CONSTRAINT forum_mirror_faces_pkey PRIMARY KEY (matrix_id);

--
-- Name: forum_mirror_items forum_mirror_items_discord_message_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_items
    ADD CONSTRAINT forum_mirror_items_discord_message_id_key UNIQUE (discord_message_id);

--
-- Name: forum_mirror_items forum_mirror_items_matrix_event_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_items
    ADD CONSTRAINT forum_mirror_items_matrix_event_id_key UNIQUE (matrix_event_id);

--
-- Name: forum_mirror_items forum_mirror_items_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_items
    ADD CONSTRAINT forum_mirror_items_pkey PRIMARY KEY (id);

--
-- Name: forum_mirror_jobs forum_mirror_jobs_direction_source_key_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_jobs
    ADD CONSTRAINT forum_mirror_jobs_direction_source_key_key UNIQUE (direction, source_key);

--
-- Name: forum_mirror_jobs forum_mirror_jobs_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_jobs
    ADD CONSTRAINT forum_mirror_jobs_pkey PRIMARY KEY (id);

--
-- Name: forum_mirror_media forum_mirror_media_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_media
    ADD CONSTRAINT forum_mirror_media_pkey PRIMARY KEY (mxc);

--
-- Name: forum_mirror_parts forum_mirror_parts_item_id_ordinal_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_parts
    ADD CONSTRAINT forum_mirror_parts_item_id_ordinal_key UNIQUE (item_id, ordinal);

--
-- Name: forum_mirror_parts forum_mirror_parts_matrix_event_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_parts
    ADD CONSTRAINT forum_mirror_parts_matrix_event_id_key UNIQUE (matrix_event_id);

--
-- Name: forum_mirror_parts forum_mirror_parts_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_parts
    ADD CONSTRAINT forum_mirror_parts_pkey PRIMARY KEY (id);

--
-- Name: forum_mirror forum_mirror_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror
    ADD CONSTRAINT forum_mirror_pkey PRIMARY KEY (id);

--
-- Name: forum_mirror_reactions forum_mirror_reactions_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_reactions
    ADD CONSTRAINT forum_mirror_reactions_pkey PRIMARY KEY (id);

--
-- Name: forum_mirror_reactions forum_mirror_reactions_site_event_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_reactions
    ADD CONSTRAINT forum_mirror_reactions_site_event_id_key UNIQUE (site_event_id);

--
-- Name: forum_pins forum_pins_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_pins
    ADD CONSTRAINT forum_pins_pkey PRIMARY KEY (room_id, event_id);

--
-- Name: forum_votes forum_votes_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_votes
    ADD CONSTRAINT forum_votes_pkey PRIMARY KEY (room_id, event_id, voter_matrix_id);

--
-- Name: gift_pending gift_pending_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.gift_pending
    ADD CONSTRAINT gift_pending_pkey PRIMARY KEY (id);

--
-- Name: gift_reversals gift_reversals_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.gift_reversals
    ADD CONSTRAINT gift_reversals_pkey PRIMARY KEY (ref);

--
-- Name: gift_subscriptions gift_subscriptions_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.gift_subscriptions
    ADD CONSTRAINT gift_subscriptions_pkey PRIMARY KEY (id);

--
-- Name: gift_subscriptions gift_subscriptions_stripe_session_id_recipient_matrix_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.gift_subscriptions
    ADD CONSTRAINT gift_subscriptions_stripe_session_id_recipient_matrix_id_key UNIQUE (stripe_session_id, recipient_matrix_id);

--
-- Name: house_looks house_looks_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.house_looks
    ADD CONSTRAINT house_looks_pkey PRIMARY KEY (slot);

--
-- Name: instance_config instance_config_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.instance_config
    ADD CONSTRAINT instance_config_pkey PRIMARY KEY (key);

--
-- Name: instance_content instance_content_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.instance_content
    ADD CONSTRAINT instance_content_pkey PRIMARY KEY (key);

--
-- Name: instance_history instance_history_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.instance_history
    ADD CONSTRAINT instance_history_pkey PRIMARY KEY (id);

--
-- Name: instance_secret_tests instance_secret_tests_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.instance_secret_tests
    ADD CONSTRAINT instance_secret_tests_pkey PRIMARY KEY (key, package);

--
-- Name: instance_secrets instance_secrets_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.instance_secrets
    ADD CONSTRAINT instance_secrets_pkey PRIMARY KEY (key);

--
-- Name: ledger_credits ledger_credits_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.ledger_credits
    ADD CONSTRAINT ledger_credits_pkey PRIMARY KEY (spend_id);

--
-- Name: lockdown lockdown_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.lockdown
    ADD CONSTRAINT lockdown_pkey PRIMARY KEY (id);

--
-- Name: memory_opt_outs memory_opt_outs_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.memory_opt_outs
    ADD CONSTRAINT memory_opt_outs_pkey PRIMARY KEY (matrix_id);

--
-- Name: message_votes message_votes_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.message_votes
    ADD CONSTRAINT message_votes_pkey PRIMARY KEY (platform, message_id, voter_matrix_id);

--
-- Name: mod_log mod_log_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.mod_log
    ADD CONSTRAINT mod_log_pkey PRIMARY KEY (id);

--
-- Name: oauth_clients oauth_clients_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.oauth_clients
    ADD CONSTRAINT oauth_clients_pkey PRIMARY KEY (registration_endpoint, redirect_uri);

--
-- Name: payment_events payment_events_event_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.payment_events
    ADD CONSTRAINT payment_events_event_id_key UNIQUE (event_id);

--
-- Name: payment_events payment_events_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.payment_events
    ADD CONSTRAINT payment_events_pkey PRIMARY KEY (id);

--
-- Name: payment_reversals payment_reversals_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.payment_reversals
    ADD CONSTRAINT payment_reversals_pkey PRIMARY KEY (ref);

--
-- Name: paypal_coin_orders paypal_coin_orders_capture_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.paypal_coin_orders
    ADD CONSTRAINT paypal_coin_orders_capture_id_key UNIQUE (capture_id);

--
-- Name: paypal_coin_orders paypal_coin_orders_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.paypal_coin_orders
    ADD CONSTRAINT paypal_coin_orders_pkey PRIMARY KEY (external_id);

--
-- Name: pinned_messages pinned_messages_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.pinned_messages
    ADD CONSTRAINT pinned_messages_pkey PRIMARY KEY (id);

--
-- Name: platform_account_age platform_account_age_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.platform_account_age
    ADD CONSTRAINT platform_account_age_pkey PRIMARY KEY (platform, platform_id);

--
-- Name: platform_links platform_links_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.platform_links
    ADD CONSTRAINT platform_links_pkey PRIMARY KEY (matrix_id, platform);

--
-- Name: platform_mod_actions platform_mod_actions_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.platform_mod_actions
    ADD CONSTRAINT platform_mod_actions_pkey PRIMARY KEY (id);

--
-- Name: platform_mod_events platform_mod_events_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.platform_mod_events
    ADD CONSTRAINT platform_mod_events_pkey PRIMARY KEY (id);

--
-- Name: platform_purge_calls platform_purge_calls_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.platform_purge_calls
    ADD CONSTRAINT platform_purge_calls_pkey PRIMARY KEY (id);

--
-- Name: platform_purge_items platform_purge_items_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.platform_purge_items
    ADD CONSTRAINT platform_purge_items_pkey PRIMARY KEY (batch_id, platform, message_id);

--
-- Name: prelink_marks prelink_marks_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.prelink_marks
    ADD CONSTRAINT prelink_marks_pkey PRIMARY KEY (matrix_id, platform, platform_id);

--
-- Name: presence presence_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.presence
    ADD CONSTRAINT presence_pkey PRIMARY KEY (matrix_id);

--
-- Name: provider_tokens provider_tokens_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.provider_tokens
    ADD CONSTRAINT provider_tokens_pkey PRIMARY KEY (provider);

--
-- Name: push_address_deliveries push_address_deliveries_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_address_deliveries
    ADD CONSTRAINT push_address_deliveries_pkey PRIMARY KEY (event_id, address_id);

--
-- Name: push_addresses push_addresses_matrix_id_url_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_addresses
    ADD CONSTRAINT push_addresses_matrix_id_url_key UNIQUE (matrix_id, url);

--
-- Name: push_addresses push_addresses_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_addresses
    ADD CONSTRAINT push_addresses_pkey PRIMARY KEY (id);

--
-- Name: push_deliveries push_deliveries_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_deliveries
    ADD CONSTRAINT push_deliveries_pkey PRIMARY KEY (event_id, subscription_id);

--
-- Name: push_events push_events_announcement_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_events
    ADD CONSTRAINT push_events_announcement_id_key UNIQUE (announcement_id);

--
-- Name: push_events push_events_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_events
    ADD CONSTRAINT push_events_pkey PRIMARY KEY (id);

--
-- Name: push_events push_events_stream_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_events
    ADD CONSTRAINT push_events_stream_id_key UNIQUE (stream_id);

--
-- Name: push_person push_person_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_person
    ADD CONSTRAINT push_person_pkey PRIMARY KEY (matrix_id);

--
-- Name: push_subscriptions push_subscriptions_endpoint_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_subscriptions
    ADD CONSTRAINT push_subscriptions_endpoint_key UNIQUE (endpoint);

--
-- Name: push_subscriptions push_subscriptions_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_subscriptions
    ADD CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id);

--
-- Name: reports reports_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.reports
    ADD CONSTRAINT reports_pkey PRIMARY KEY (id);

--
-- Name: rss_feeds rss_feeds_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.rss_feeds
    ADD CONSTRAINT rss_feeds_pkey PRIMARY KEY (id);

--
-- Name: rss_feeds rss_feeds_url_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.rss_feeds
    ADD CONSTRAINT rss_feeds_url_key UNIQUE (url);

--
-- Name: rss_items rss_items_feed_id_guid_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.rss_items
    ADD CONSTRAINT rss_items_feed_id_guid_key UNIQUE (feed_id, guid);

--
-- Name: rss_items rss_items_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.rss_items
    ADD CONSTRAINT rss_items_pkey PRIMARY KEY (id);

--
-- Name: setting_presets setting_presets_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.setting_presets
    ADD CONSTRAINT setting_presets_pkey PRIMARY KEY (matrix_id, slot);

--
-- Name: signup_answers signup_answers_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.signup_answers
    ADD CONSTRAINT signup_answers_pkey PRIMARY KEY (matrix_id, key);

--
-- Name: sticker_boosts sticker_boosts_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.sticker_boosts
    ADD CONSTRAINT sticker_boosts_pkey PRIMARY KEY (id);

--
-- Name: store_price_state store_price_state_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.store_price_state
    ADD CONSTRAINT store_price_state_pkey PRIMARY KEY (id);

--
-- Name: store_prices store_prices_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.store_prices
    ADD CONSTRAINT store_prices_pkey PRIMARY KEY (item_key);

--
-- Name: stream_title_sets stream_title_sets_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.stream_title_sets
    ADD CONSTRAINT stream_title_sets_pkey PRIMARY KEY (id);

--
-- Name: stripe_customers stripe_customers_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.stripe_customers
    ADD CONSTRAINT stripe_customers_pkey PRIMARY KEY (stripe_customer_id);

--
-- Name: style_prices style_prices_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.style_prices
    ADD CONSTRAINT style_prices_pkey PRIMARY KEY (style_id);

--
-- Name: subscription_accounts subscription_accounts_one_per_service; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscription_accounts
    ADD CONSTRAINT subscription_accounts_one_per_service UNIQUE (provider, matrix_id);

--
-- Name: subscription_accounts subscription_accounts_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscription_accounts
    ADD CONSTRAINT subscription_accounts_pkey PRIMARY KEY (provider, provider_user_id);

--
-- Name: subscription_claims subscription_claims_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscription_claims
    ADD CONSTRAINT subscription_claims_pkey PRIMARY KEY (id);

--
-- Name: subscription_events subscription_events_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscription_events
    ADD CONSTRAINT subscription_events_pkey PRIMARY KEY (provider, event_id);

--
-- Name: subscription_intents subscription_intents_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscription_intents
    ADD CONSTRAINT subscription_intents_pkey PRIMARY KEY (id);

--
-- Name: subscription_payments subscription_payments_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscription_payments
    ADD CONSTRAINT subscription_payments_pkey PRIMARY KEY (provider, payment_id);

--
-- Name: subscription_records subscription_records_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscription_records
    ADD CONSTRAINT subscription_records_pkey PRIMARY KEY (id);

--
-- Name: subscription_records subscription_records_provider_external_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscription_records
    ADD CONSTRAINT subscription_records_provider_external_key UNIQUE (provider, external_id);

--
-- Name: subscriptions subscriptions_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscriptions
    ADD CONSTRAINT subscriptions_pkey PRIMARY KEY (matrix_id);

--
-- Name: support_tickets support_tickets_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.support_tickets
    ADD CONSTRAINT support_tickets_pkey PRIMARY KEY (id);

--
-- Name: user_behavior user_behavior_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.user_behavior
    ADD CONSTRAINT user_behavior_pkey PRIMARY KEY (matrix_id);

--
-- Name: user_emotes user_emotes_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.user_emotes
    ADD CONSTRAINT user_emotes_pkey PRIMARY KEY (matrix_id);

--
-- Name: user_marks user_marks_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.user_marks
    ADD CONSTRAINT user_marks_pkey PRIMARY KEY (id);

--
-- Name: user_nudges user_nudges_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.user_nudges
    ADD CONSTRAINT user_nudges_pkey PRIMARY KEY (matrix_id, kind);

--
-- Name: user_sessions user_sessions_matrix_id_mx_device_id_key; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.user_sessions
    ADD CONSTRAINT user_sessions_matrix_id_mx_device_id_key UNIQUE (matrix_id, mx_device_id);

--
-- Name: user_sessions user_sessions_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.user_sessions
    ADD CONSTRAINT user_sessions_pkey PRIMARY KEY (session_id);

--
-- Name: user_settings user_settings_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.user_settings
    ADD CONSTRAINT user_settings_pkey PRIMARY KEY (matrix_id, device_class);

--
-- Name: user_slow_mode user_slow_mode_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.user_slow_mode
    ADD CONSTRAINT user_slow_mode_pkey PRIMARY KEY (matrix_id);

--
-- Name: user_style_unlocks user_style_unlocks_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.user_style_unlocks
    ADD CONSTRAINT user_style_unlocks_pkey PRIMARY KEY (matrix_id, style_id);

--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (matrix_id);

--
-- Name: bot_impressions bot_impressions_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.bot_impressions
    ADD CONSTRAINT bot_impressions_pkey PRIMARY KEY (user_id);

--
-- Name: bot_memory bot_memory_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.bot_memory
    ADD CONSTRAINT bot_memory_pkey PRIMARY KEY (id);

--
-- Name: bot_responses bot_responses_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.bot_responses
    ADD CONSTRAINT bot_responses_pkey PRIMARY KEY (id);

--
-- Name: bot_trace bot_trace_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.bot_trace
    ADD CONSTRAINT bot_trace_pkey PRIMARY KEY (id);

--
-- Name: chat_log chat_log_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.chat_log
    ADD CONSTRAINT chat_log_pkey PRIMARY KEY (id);

--
-- Name: delivery_counts delivery_counts_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.delivery_counts
    ADD CONSTRAINT delivery_counts_pkey PRIMARY KEY (path, bucket);

--
-- Name: delivery_failures delivery_failures_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.delivery_failures
    ADD CONSTRAINT delivery_failures_pkey PRIMARY KEY (id);

--
-- Name: delivery_paths delivery_paths_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.delivery_paths
    ADD CONSTRAINT delivery_paths_pkey PRIMARY KEY (path);

--
-- Name: erased_restrictions erased_restrictions_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.erased_restrictions
    ADD CONSTRAINT erased_restrictions_pkey PRIMARY KEY (platform, platform_id);

--
-- Name: go_live_events go_live_events_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.go_live_events
    ADD CONSTRAINT go_live_events_pkey PRIMARY KEY (stream_id);

--
-- Name: links links_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.links
    ADD CONSTRAINT links_pkey PRIMARY KEY (platform, platform_id);

--
-- Name: live_lines live_lines_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.live_lines
    ADD CONSTRAINT live_lines_pkey PRIMARY KEY (id);

--
-- Name: memory_opt_out_platform_ids memory_opt_out_platform_ids_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.memory_opt_out_platform_ids
    ADD CONSTRAINT memory_opt_out_platform_ids_pkey PRIMARY KEY (platform, platform_id);

--
-- Name: message_embeddings message_embeddings_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.message_embeddings
    ADD CONSTRAINT message_embeddings_pkey PRIMARY KEY (id);

--
-- Name: message_embeddings message_embeddings_source_source_id_key; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.message_embeddings
    ADD CONSTRAINT message_embeddings_source_source_id_key UNIQUE (source, source_id);

--
-- Name: nameidx nameidx_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.nameidx
    ADD CONSTRAINT nameidx_pkey PRIMARY KEY (name_lower);

--
-- Name: patreon_pledges patreon_pledges_one_credit_per_charge; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.patreon_pledges
    ADD CONSTRAINT patreon_pledges_one_credit_per_charge UNIQUE (member_id, credited_charge_date);

--
-- Name: patreon_pledges patreon_pledges_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.patreon_pledges
    ADD CONSTRAINT patreon_pledges_pkey PRIMARY KEY (member_id, pledge_start);

--
-- Name: platform_credentials platform_credentials_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.platform_credentials
    ADD CONSTRAINT platform_credentials_pkey PRIMARY KEY (platform);

--
-- Name: poll_votes poll_votes_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.poll_votes
    ADD CONSTRAINT poll_votes_pkey PRIMARY KEY (poll_id, voter_key);

--
-- Name: polls polls_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.polls
    ADD CONSTRAINT polls_pkey PRIMARY KEY (id);

--
-- Name: reader_gaps reader_gaps_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.reader_gaps
    ADD CONSTRAINT reader_gaps_pkey PRIMARY KEY (id);

--
-- Name: recording_pieces recording_pieces_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.recording_pieces
    ADD CONSTRAINT recording_pieces_pkey PRIMARY KEY (id);

--
-- Name: recording_pieces recording_pieces_platform_recording_key; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.recording_pieces
    ADD CONSTRAINT recording_pieces_platform_recording_key UNIQUE (platform, recording_id);

--
-- Name: sessions sessions_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (stream_id);

--
-- Name: sound_prints sound_prints_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.sound_prints
    ADD CONSTRAINT sound_prints_pkey PRIMARY KEY (stream_id);

--
-- Name: stream_chapters stream_chapters_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.stream_chapters
    ADD CONSTRAINT stream_chapters_pkey PRIMARY KEY (id);

--
-- Name: stream_chapters stream_chapters_stream_at_key; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.stream_chapters
    ADD CONSTRAINT stream_chapters_stream_at_key UNIQUE (stream_id, at);

--
-- Name: stream_check_runs stream_check_runs_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.stream_check_runs
    ADD CONSTRAINT stream_check_runs_pkey PRIMARY KEY (stream_id);

--
-- Name: subtitle_tracks subtitle_tracks_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.subtitle_tracks
    ADD CONSTRAINT subtitle_tracks_pkey PRIMARY KEY (piece_id, language);

--
-- Name: support_events support_events_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.support_events
    ADD CONSTRAINT support_events_pkey PRIMARY KEY (id);

--
-- Name: support_reversal_holds support_reversal_holds_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.support_reversal_holds
    ADD CONSTRAINT support_reversal_holds_pkey PRIMARY KEY (event_id, ref);

--
-- Name: timer_state timer_state_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.timer_state
    ADD CONSTRAINT timer_state_pkey PRIMARY KEY (id);

--
-- Name: transcript_lines transcript_lines_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.transcript_lines
    ADD CONSTRAINT transcript_lines_pkey PRIMARY KEY (id);

--
-- Name: transcripts transcripts_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.transcripts
    ADD CONSTRAINT transcripts_pkey PRIMARY KEY (stream_id, language);

--
-- Name: unpriced_support unpriced_support_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.unpriced_support
    ADD CONSTRAINT unpriced_support_pkey PRIMARY KEY (id);

--
-- Name: user_stats user_stats_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.user_stats
    ADD CONSTRAINT user_stats_pkey PRIMARY KEY (user_id);

--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

--
-- Name: viewer_snapshots viewer_snapshots_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.viewer_snapshots
    ADD CONSTRAINT viewer_snapshots_pkey PRIMARY KEY (id);

--
-- Name: webhook_deliveries webhook_deliveries_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.webhook_deliveries
    ADD CONSTRAINT webhook_deliveries_pkey PRIMARY KEY (id);

--
-- Name: webhook_endpoints webhook_endpoints_pkey; Type: CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.webhook_endpoints
    ADD CONSTRAINT webhook_endpoints_pkey PRIMARY KEY (id);

--
-- Name: accounts_matrix_id_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX accounts_matrix_id_idx ON site.accounts USING btree (matrix_id);

--
-- Name: admin_nicknames_canonical_key; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX admin_nicknames_canonical_key ON site.admin_nicknames USING btree (canonical_id) WHERE (canonical_id IS NOT NULL);

--
-- Name: admin_nicknames_matrix_key; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX admin_nicknames_matrix_key ON site.admin_nicknames USING btree (matrix_id) WHERE (matrix_id IS NOT NULL);

--
-- Name: announcements_created_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX announcements_created_idx ON site.announcements USING btree (created_at DESC);

--
-- Name: announcements_due_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX announcements_due_idx ON site.announcements USING btree (next_at) WHERE (status = 'pending'::text);

--
-- Name: automod_held_actionable_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX automod_held_actionable_idx ON site.automod_held USING btree (held_at DESC) WHERE (status = ANY (ARRAY['pending'::text, 'blocked'::text]));

--
-- Name: automod_held_pending_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX automod_held_pending_idx ON site.automod_held USING btree (held_at DESC) WHERE (status = 'pending'::text);

--
-- Name: badge_unlocks_matrix_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX badge_unlocks_matrix_idx ON site.badge_unlocks USING btree (matrix_id);

--
-- Name: badges_one_mod; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX badges_one_mod ON site.badges USING btree (is_mod) WHERE is_mod;

--
-- Name: badges_one_subscriber; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX badges_one_subscriber ON site.badges USING btree (is_subscriber) WHERE is_subscriber;

--
-- Name: chat_messages_client_msg_id; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX chat_messages_client_msg_id ON site.chat_messages USING btree (matrix_id, client_msg_id) WHERE (client_msg_id IS NOT NULL);

--
-- Name: client_errors_last_seen_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX client_errors_last_seen_idx ON site.client_errors USING btree (last_seen DESC);

--
-- Name: client_errors_occurrences_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX client_errors_occurrences_idx ON site.client_errors USING btree (occurrences DESC);

--
-- Name: coin_ledger_kind_ref; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX coin_ledger_kind_ref ON site.coin_ledger USING btree (kind, ref) WHERE (ref IS NOT NULL);

--
-- Name: coin_ledger_matrix_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX coin_ledger_matrix_idx ON site.coin_ledger USING btree (matrix_id, id DESC);

--
-- Name: community_loop_videos_priority_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX community_loop_videos_priority_idx ON site.community_loop_videos USING btree (priority);

--
-- Name: community_loop_videos_video_id_key; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX community_loop_videos_video_id_key ON site.community_loop_videos USING btree (video_id);

--
-- Name: community_rooms_space_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX community_rooms_space_idx ON site.community_rooms USING btree (space_id);

--
-- Name: community_spaces_parent_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX community_spaces_parent_idx ON site.community_spaces USING btree (parent_id) WHERE (parent_id IS NOT NULL);

--
-- Name: community_unbans_lifted_at_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX community_unbans_lifted_at_idx ON site.community_unbans USING btree (lifted_at);

--
-- Name: device_health_last_at_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX device_health_last_at_idx ON site.device_health USING btree (last_at DESC);

--
-- Name: donations_created_at_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX donations_created_at_idx ON site.donations USING btree (created_at DESC);

--
-- Name: donations_matrix_id_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX donations_matrix_id_idx ON site.donations USING btree (matrix_id);

--
-- Name: donations_provider_status_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX donations_provider_status_idx ON site.donations USING btree (provider, status);

--
-- Name: federated_pending_expires; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX federated_pending_expires ON site.federated_pending USING btree (expires_at);

--
-- Name: forum_mirror_items_on_discord_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_mirror_items_on_discord_idx ON site.forum_mirror_items USING btree (id) WHERE ((origin = 'site'::text) AND ((removed_at IS NULL) OR (content ? 'left'::text)));

--
-- Name: forum_mirror_items_post_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_mirror_items_post_idx ON site.forum_mirror_items USING btree (post_id);

--
-- Name: forum_mirror_jobs_created_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_mirror_jobs_created_idx ON site.forum_mirror_jobs USING btree (created_at);

--
-- Name: forum_mirror_jobs_may_have_landed_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_mirror_jobs_may_have_landed_idx ON site.forum_mirror_jobs USING btree (id) WHERE ((direction = 'out'::text) AND (op = ANY (ARRAY['post'::text, 'comment'::text, 'delete'::text])) AND (state <> 'done'::text) AND (state <> 'refused'::text) AND ((state = ANY (ARRAY['unsure'::text, 'failed'::text])) OR (tries > 0)));

--
-- Name: forum_mirror_jobs_waiting_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_mirror_jobs_waiting_idx ON site.forum_mirror_jobs USING btree (next_at, id) WHERE (state = 'waiting'::text);

--
-- Name: forum_mirror_media_hour_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_mirror_media_hour_idx ON site.forum_mirror_media USING btree (created_at);

--
-- Name: forum_mirror_media_item_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_mirror_media_item_idx ON site.forum_mirror_media USING btree (item_id) WHERE (item_id IS NOT NULL);

--
-- Name: forum_mirror_media_key_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_mirror_media_key_idx ON site.forum_mirror_media USING btree (source_key);

--
-- Name: forum_mirror_media_purge_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_mirror_media_purge_idx ON site.forum_mirror_media USING btree (next_at) WHERE (state = 'purge'::text);

--
-- Name: forum_mirror_reactions_in_once; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX forum_mirror_reactions_in_once ON site.forum_mirror_reactions USING btree (item_id, discord_user_id, emoji_key) WHERE ((direction = 'in'::text) AND (removed_at IS NULL));

--
-- Name: forum_mirror_reactions_item_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_mirror_reactions_item_idx ON site.forum_mirror_reactions USING btree (item_id, direction, emoji_key) WHERE (removed_at IS NULL);

--
-- Name: forum_mirror_reactions_sender_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_mirror_reactions_sender_idx ON site.forum_mirror_reactions USING btree (sender_matrix_id) WHERE (sender_matrix_id IS NOT NULL);

--
-- Name: forum_pins_room_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_pins_room_idx ON site.forum_pins USING btree (room_id);

--
-- Name: forum_votes_author_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_votes_author_idx ON site.forum_votes USING btree (author_matrix_id);

--
-- Name: forum_votes_event_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX forum_votes_event_idx ON site.forum_votes USING btree (room_id, event_id);

--
-- Name: gift_pending_unclaimed_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX gift_pending_unclaimed_idx ON site.gift_pending USING btree (created_at) WHERE (claimed_by IS NULL);

--
-- Name: gift_reversals_session_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX gift_reversals_session_idx ON site.gift_reversals USING btree (stripe_session_id);

--
-- Name: gift_subs_expires_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX gift_subs_expires_idx ON site.gift_subscriptions USING btree (expires_at);

--
-- Name: gift_subs_recipient_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX gift_subs_recipient_idx ON site.gift_subscriptions USING btree (recipient_matrix_id, expires_at DESC);

--
-- Name: idx_chat_messages_created_at; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX idx_chat_messages_created_at ON site.chat_messages USING btree (created_at DESC);

--
-- Name: idx_chat_messages_message_trgm; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX idx_chat_messages_message_trgm ON site.chat_messages USING gin (message public.gin_trgm_ops);

--
-- Name: idx_rss_items_summary_trgm; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX idx_rss_items_summary_trgm ON site.rss_items USING gin (summary public.gin_trgm_ops);

--
-- Name: idx_rss_items_title_trgm; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX idx_rss_items_title_trgm ON site.rss_items USING gin (title public.gin_trgm_ops);

--
-- Name: instance_history_key_time; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX instance_history_key_time ON site.instance_history USING btree (key, updated_at DESC);

--
-- Name: ledger_credits_owed; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX ledger_credits_owed ON site.ledger_credits USING btree (next_attempt_at) WHERE ((delivered_at IS NULL) AND (refused_at IS NULL));

--
-- Name: message_votes_msg_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX message_votes_msg_idx ON site.message_votes USING btree (platform, message_id);

--
-- Name: mod_log_created_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX mod_log_created_idx ON site.mod_log USING btree (created_at DESC);

--
-- Name: mod_log_target_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX mod_log_target_idx ON site.mod_log USING btree (target_id, created_at DESC);

--
-- Name: one_open_mark; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX one_open_mark ON site.user_marks USING btree (COALESCE(canonical_id, matrix_id)) WHERE (cleared_at IS NULL);

--
-- Name: payment_events_occurred_at_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX payment_events_occurred_at_idx ON site.payment_events USING btree (occurred_at DESC);

--
-- Name: payment_events_session_id_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX payment_events_session_id_idx ON site.payment_events USING btree (session_id);

--
-- Name: payment_reversals_pending; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX payment_reversals_pending ON site.payment_reversals USING btree (payment_key, payment_id) WHERE (status = 'pending'::text);

--
-- Name: pinned_messages_msg_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX pinned_messages_msg_idx ON site.pinned_messages USING btree (platform, message_id);

--
-- Name: pinned_messages_one_active; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX pinned_messages_one_active ON site.pinned_messages USING btree (active) WHERE active;

--
-- Name: platform_account_age_checked_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX platform_account_age_checked_idx ON site.platform_account_age USING btree (checked_at);

--
-- Name: platform_links_platform_id_uq; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX platform_links_platform_id_uq ON site.platform_links USING btree (platform, platform_id);

--
-- Name: platform_mod_actions_batch_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX platform_mod_actions_batch_idx ON site.platform_mod_actions USING btree (batch_id) WHERE (batch_id IS NOT NULL);

--
-- Name: platform_mod_actions_created_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX platform_mod_actions_created_idx ON site.platform_mod_actions USING btree (created_at DESC);

--
-- Name: platform_mod_actions_target_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX platform_mod_actions_target_idx ON site.platform_mod_actions USING btree (target_id, created_at DESC);

--
-- Name: platform_mod_events_account_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX platform_mod_events_account_idx ON site.platform_mod_events USING btree (platform, platform_user_id, id DESC);

--
-- Name: platform_mod_events_canonical_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX platform_mod_events_canonical_idx ON site.platform_mod_events USING btree (canonical_id, id DESC);

--
-- Name: platform_mod_events_open_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX platform_mod_events_open_idx ON site.platform_mod_events USING btree (id DESC) WHERE ((dismissed_at IS NULL) AND (answered_at IS NULL) AND (kind = ANY (ARRAY['ban'::text, 'removed'::text])));

--
-- Name: platform_purge_calls_at_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX platform_purge_calls_at_idx ON site.platform_purge_calls USING btree (platform, at);

--
-- Name: platform_purge_items_created_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX platform_purge_items_created_idx ON site.platform_purge_items USING btree (created_at);

--
-- Name: player_source_snapshots_recorded_at_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX player_source_snapshots_recorded_at_idx ON site.player_source_snapshots USING btree (recorded_at);

--
-- Name: presence_last_beat_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX presence_last_beat_idx ON site.presence USING btree (last_beat DESC);

--
-- Name: push_address_deliveries_address_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX push_address_deliveries_address_idx ON site.push_address_deliveries USING btree (address_id);

--
-- Name: push_address_deliveries_due_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX push_address_deliveries_due_idx ON site.push_address_deliveries USING btree (next_at) WHERE (status = 'pending'::text);

--
-- Name: push_address_deliveries_held_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX push_address_deliveries_held_idx ON site.push_address_deliveries USING btree (held_until) WHERE (status = 'held'::text);

--
-- Name: push_addresses_pushkey_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX push_addresses_pushkey_idx ON site.push_addresses USING btree (matrix_pushkey_hash) WHERE (matrix_pushkey_hash IS NOT NULL);

--
-- Name: push_deliveries_due_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX push_deliveries_due_idx ON site.push_deliveries USING btree (next_at) WHERE (status = 'pending'::text);

--
-- Name: push_deliveries_held_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX push_deliveries_held_idx ON site.push_deliveries USING btree (held_until) WHERE (status = 'held'::text);

--
-- Name: push_deliveries_subscription_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX push_deliveries_subscription_idx ON site.push_deliveries USING btree (subscription_id);

--
-- Name: push_events_created_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX push_events_created_idx ON site.push_events USING btree (created_at);

--
-- Name: push_events_report_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX push_events_report_idx ON site.push_events USING btree (report_id);

--
-- Name: push_events_source_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX push_events_source_idx ON site.push_events USING btree (source_key);

--
-- Name: push_subscriptions_matrix_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX push_subscriptions_matrix_idx ON site.push_subscriptions USING btree (matrix_id);

--
-- Name: push_subscriptions_pushkey_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE UNIQUE INDEX push_subscriptions_pushkey_idx ON site.push_subscriptions USING btree (matrix_pushkey_hash) WHERE (matrix_pushkey_hash IS NOT NULL);

--
-- Name: push_subscriptions_session_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX push_subscriptions_session_idx ON site.push_subscriptions USING btree (session_id);

--
-- Name: reports_pending_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX reports_pending_idx ON site.reports USING btree (created_at DESC) WHERE (status = 'pending'::text);

--
-- Name: rss_items_published_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX rss_items_published_idx ON site.rss_items USING btree (published_at DESC NULLS LAST);

--
-- Name: sticker_boosts_message_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX sticker_boosts_message_idx ON site.sticker_boosts USING btree (original_message_id);

--
-- Name: stream_title_sets_matrix_id_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX stream_title_sets_matrix_id_idx ON site.stream_title_sets USING btree (matrix_id);

--
-- Name: stream_title_sets_platform_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX stream_title_sets_platform_idx ON site.stream_title_sets USING btree (platform, set_at DESC, id DESC);

--
-- Name: stripe_customers_viewer; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX stripe_customers_viewer ON site.stripe_customers USING btree (matrix_id);

--
-- Name: subscription_claims_matrix_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX subscription_claims_matrix_idx ON site.subscription_claims USING btree (matrix_id);

--
-- Name: subscription_events_body_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX subscription_events_body_idx ON site.subscription_events USING btree (received_at) WHERE (body IS NOT NULL);

--
-- Name: subscription_events_inbox_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX subscription_events_inbox_idx ON site.subscription_events USING btree (received_at) WHERE (applied_at IS NULL);

--
-- Name: subscription_events_record_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX subscription_events_record_idx ON site.subscription_events USING btree (provider, external_id) WHERE (external_id IS NOT NULL);

--
-- Name: subscription_intents_matrix_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX subscription_intents_matrix_idx ON site.subscription_intents USING btree (matrix_id);

--
-- Name: subscription_payments_record_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX subscription_payments_record_idx ON site.subscription_payments USING btree (record_id);

--
-- Name: subscription_records_access_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX subscription_records_access_idx ON site.subscription_records USING btree (provider, access_until) WHERE (status = ANY (ARRAY['active'::text, 'past_due'::text]));

--
-- Name: subscription_records_matrix_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX subscription_records_matrix_idx ON site.subscription_records USING btree (matrix_id) WHERE (matrix_id IS NOT NULL);

--
-- Name: subscriptions_stripe_customer_id_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX subscriptions_stripe_customer_id_idx ON site.subscriptions USING btree (stripe_customer_id);

--
-- Name: support_tickets_status_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX support_tickets_status_idx ON site.support_tickets USING btree (status, created_at DESC);

--
-- Name: user_sessions_matrix_id_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX user_sessions_matrix_id_idx ON site.user_sessions USING btree (matrix_id);

--
-- Name: user_slow_mode_active_idx; Type: INDEX; Schema: site; Owner: -
--

CREATE INDEX user_slow_mode_active_idx ON site.user_slow_mode USING btree (expires_at);

--
-- Name: bot_memory_kind_created; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX bot_memory_kind_created ON stream.bot_memory USING btree (kind, created_at DESC);

--
-- Name: bot_memory_lore_slot; Type: INDEX; Schema: stream; Owner: -
--

CREATE UNIQUE INDEX bot_memory_lore_slot ON stream.bot_memory USING btree (slot) WHERE (kind = 'lore'::text);

--
-- Name: bot_trace_ts_idx; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX bot_trace_ts_idx ON stream.bot_trace USING btree (ts DESC);

--
-- Name: chat_log_user_time; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX chat_log_user_time ON stream.chat_log USING btree (user_id, created_at DESC);

--
-- Name: idx_bot_responses_created_at; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_bot_responses_created_at ON stream.bot_responses USING btree (created_at DESC);

--
-- Name: idx_chat_log_created_at; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_chat_log_created_at ON stream.chat_log USING btree (created_at DESC);

--
-- Name: idx_chat_log_handle_platform; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_chat_log_handle_platform ON stream.chat_log USING btree (lower(username), lower(platform), created_at DESC);

--
-- Name: idx_chat_log_message_trgm; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_chat_log_message_trgm ON stream.chat_log USING gin (message public.gin_trgm_ops);

--
-- Name: idx_chat_log_name_fold; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_chat_log_name_fold ON stream.chat_log USING btree (stream.name_fold(username), created_at DESC);

--
-- Name: idx_chat_log_platform_msg; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_chat_log_platform_msg ON stream.chat_log USING btree (platform, platform_msg_id) WHERE (platform_msg_id IS NOT NULL);

--
-- Name: idx_chat_log_stream_id; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_chat_log_stream_id ON stream.chat_log USING btree (stream_id);

--
-- Name: idx_chat_log_user_id; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_chat_log_user_id ON stream.chat_log USING btree (user_id);

--
-- Name: idx_delivery_failures_path; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_delivery_failures_path ON stream.delivery_failures USING btree (path, id);

--
-- Name: idx_live_lines_stream; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_live_lines_stream ON stream.live_lines USING btree (stream_id, ends_at);

--
-- Name: idx_message_embeddings_created_at; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_message_embeddings_created_at ON stream.message_embeddings USING btree (created_at);

--
-- Name: idx_message_embeddings_username_lower; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_message_embeddings_username_lower ON stream.message_embeddings USING btree (lower(username));

--
-- Name: idx_reader_gaps_to; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_reader_gaps_to ON stream.reader_gaps USING btree (to_at);

--
-- Name: idx_recording_pieces_stream; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_recording_pieces_stream ON stream.recording_pieces USING btree (stream_id);

--
-- Name: idx_support_events_user_id; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_support_events_user_id ON stream.support_events USING btree (user_id);

--
-- Name: idx_transcript_lines_stream; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX idx_transcript_lines_stream ON stream.transcript_lines USING btree (stream_id, language, starts_at);

--
-- Name: message_embeddings_hnsw; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX message_embeddings_hnsw ON stream.message_embeddings USING hnsw (embedding public.vector_cosine_ops) WITH (m='16', ef_construction='64');

--
-- Name: polls_active_idx; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX polls_active_idx ON stream.polls USING btree (status) WHERE (status = 'active'::text);

--
-- Name: support_events_event_id_key; Type: INDEX; Schema: stream; Owner: -
--

CREATE UNIQUE INDEX support_events_event_id_key ON stream.support_events USING btree (event_id) WHERE (event_id IS NOT NULL);

--
-- Name: support_events_reverses_id; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX support_events_reverses_id ON stream.support_events USING btree (reverses_id) WHERE (reverses_id IS NOT NULL);

--
-- Name: unpriced_support_event_id; Type: INDEX; Schema: stream; Owner: -
--

CREATE UNIQUE INDEX unpriced_support_event_id ON stream.unpriced_support USING btree (event_id) WHERE (event_id IS NOT NULL);

--
-- Name: viewer_snapshots_recorded_at_idx; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX viewer_snapshots_recorded_at_idx ON stream.viewer_snapshots USING btree (recorded_at);

--
-- Name: viewer_snapshots_stream_id_idx; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX viewer_snapshots_stream_id_idx ON stream.viewer_snapshots USING btree (stream_id);

--
-- Name: webhook_deliveries_due_idx; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX webhook_deliveries_due_idx ON stream.webhook_deliveries USING btree (next_at) WHERE (status = 'pending'::text);

--
-- Name: webhook_deliveries_endpoint_idx; Type: INDEX; Schema: stream; Owner: -
--

CREATE INDEX webhook_deliveries_endpoint_idx ON stream.webhook_deliveries USING btree (endpoint_id, created_at DESC);

--
-- Name: accounts accounts_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.accounts
    ADD CONSTRAINT accounts_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: announcements announcements_stream_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.announcements
    ADD CONSTRAINT announcements_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES stream.go_live_events(stream_id) ON DELETE CASCADE;

--
-- Name: automod_held automod_held_site_msg_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.automod_held
    ADD CONSTRAINT automod_held_site_msg_id_fkey FOREIGN KEY (site_msg_id) REFERENCES site.chat_messages(id) ON DELETE SET NULL;

--
-- Name: badge_unlocks badge_unlocks_badge_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.badge_unlocks
    ADD CONSTRAINT badge_unlocks_badge_id_fkey FOREIGN KEY (badge_id) REFERENCES site.badges(id) ON DELETE CASCADE;

--
-- Name: bans bans_banned_by_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.bans
    ADD CONSTRAINT bans_banned_by_fkey FOREIGN KEY (banned_by) REFERENCES site.users(matrix_id);

--
-- Name: bans bans_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.bans
    ADD CONSTRAINT bans_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: chat_message_platform_copies chat_message_platform_copies_site_msg_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.chat_message_platform_copies
    ADD CONSTRAINT chat_message_platform_copies_site_msg_id_fkey FOREIGN KEY (site_msg_id) REFERENCES site.chat_messages(id) ON DELETE CASCADE;

--
-- Name: chat_messages chat_messages_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.chat_messages
    ADD CONSTRAINT chat_messages_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: chat_messages chat_messages_reply_to_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.chat_messages
    ADD CONSTRAINT chat_messages_reply_to_id_fkey FOREIGN KEY (reply_to_id) REFERENCES site.chat_messages(id);

--
-- Name: coin_earn_stream coin_earn_stream_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.coin_earn_stream
    ADD CONSTRAINT coin_earn_stream_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: coin_earn_upvotes coin_earn_upvotes_recipient_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.coin_earn_upvotes
    ADD CONSTRAINT coin_earn_upvotes_recipient_fkey FOREIGN KEY (recipient) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: community_embeds community_embeds_added_by_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_embeds
    ADD CONSTRAINT community_embeds_added_by_fkey FOREIGN KEY (added_by) REFERENCES site.users(matrix_id) ON DELETE SET NULL;

--
-- Name: community_rooms community_rooms_space_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_rooms
    ADD CONSTRAINT community_rooms_space_id_fkey FOREIGN KEY (space_id) REFERENCES site.community_spaces(id);

--
-- Name: community_spaces community_spaces_parent_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.community_spaces
    ADD CONSTRAINT community_spaces_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES site.community_spaces(id);

--
-- Name: donations donations_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.donations
    ADD CONSTRAINT donations_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE SET NULL;

--
-- Name: forum_mirror_faces forum_mirror_faces_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_faces
    ADD CONSTRAINT forum_mirror_faces_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: forum_mirror_items forum_mirror_items_post_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_items
    ADD CONSTRAINT forum_mirror_items_post_id_fkey FOREIGN KEY (post_id) REFERENCES site.forum_mirror_items(id) ON DELETE CASCADE;

--
-- Name: forum_mirror_media forum_mirror_media_item_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_media
    ADD CONSTRAINT forum_mirror_media_item_id_fkey FOREIGN KEY (item_id) REFERENCES site.forum_mirror_items(id) ON DELETE SET NULL;

--
-- Name: forum_mirror_parts forum_mirror_parts_item_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_parts
    ADD CONSTRAINT forum_mirror_parts_item_id_fkey FOREIGN KEY (item_id) REFERENCES site.forum_mirror_items(id) ON DELETE CASCADE;

--
-- Name: forum_mirror_reactions forum_mirror_reactions_item_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror_reactions
    ADD CONSTRAINT forum_mirror_reactions_item_id_fkey FOREIGN KEY (item_id) REFERENCES site.forum_mirror_items(id) ON DELETE CASCADE;

--
-- Name: forum_mirror forum_mirror_room_row_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_mirror
    ADD CONSTRAINT forum_mirror_room_row_id_fkey FOREIGN KEY (room_row_id) REFERENCES site.community_rooms(id) ON DELETE SET NULL;

--
-- Name: forum_pins forum_pins_pinned_by_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_pins
    ADD CONSTRAINT forum_pins_pinned_by_fkey FOREIGN KEY (pinned_by) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: forum_votes forum_votes_voter_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.forum_votes
    ADD CONSTRAINT forum_votes_voter_matrix_id_fkey FOREIGN KEY (voter_matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: gift_pending gift_pending_claimed_by_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.gift_pending
    ADD CONSTRAINT gift_pending_claimed_by_fkey FOREIGN KEY (claimed_by) REFERENCES site.users(matrix_id) ON DELETE SET NULL;

--
-- Name: gift_pending gift_pending_gifter_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.gift_pending
    ADD CONSTRAINT gift_pending_gifter_matrix_id_fkey FOREIGN KEY (gifter_matrix_id) REFERENCES site.users(matrix_id) ON DELETE SET NULL;

--
-- Name: gift_subscriptions gift_subscriptions_gifter_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.gift_subscriptions
    ADD CONSTRAINT gift_subscriptions_gifter_matrix_id_fkey FOREIGN KEY (gifter_matrix_id) REFERENCES site.users(matrix_id) ON DELETE SET NULL;

--
-- Name: gift_subscriptions gift_subscriptions_recipient_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.gift_subscriptions
    ADD CONSTRAINT gift_subscriptions_recipient_matrix_id_fkey FOREIGN KEY (recipient_matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: memory_opt_outs memory_opt_outs_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.memory_opt_outs
    ADD CONSTRAINT memory_opt_outs_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: message_votes message_votes_voter_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.message_votes
    ADD CONSTRAINT message_votes_voter_matrix_id_fkey FOREIGN KEY (voter_matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: payment_events payment_events_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.payment_events
    ADD CONSTRAINT payment_events_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE SET NULL;

--
-- Name: platform_links platform_links_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.platform_links
    ADD CONSTRAINT platform_links_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: prelink_marks prelink_marks_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.prelink_marks
    ADD CONSTRAINT prelink_marks_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: presence presence_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.presence
    ADD CONSTRAINT presence_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: push_address_deliveries push_address_deliveries_address_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_address_deliveries
    ADD CONSTRAINT push_address_deliveries_address_id_fkey FOREIGN KEY (address_id) REFERENCES site.push_addresses(id) ON DELETE CASCADE;

--
-- Name: push_address_deliveries push_address_deliveries_event_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_address_deliveries
    ADD CONSTRAINT push_address_deliveries_event_id_fkey FOREIGN KEY (event_id) REFERENCES site.push_events(id) ON DELETE CASCADE;

--
-- Name: push_addresses push_addresses_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_addresses
    ADD CONSTRAINT push_addresses_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: push_addresses push_addresses_pusher_session_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_addresses
    ADD CONSTRAINT push_addresses_pusher_session_fkey FOREIGN KEY (pusher_session) REFERENCES site.user_sessions(session_id) ON UPDATE CASCADE ON DELETE SET NULL;

--
-- Name: push_deliveries push_deliveries_event_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_deliveries
    ADD CONSTRAINT push_deliveries_event_id_fkey FOREIGN KEY (event_id) REFERENCES site.push_events(id) ON DELETE CASCADE;

--
-- Name: push_deliveries push_deliveries_subscription_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_deliveries
    ADD CONSTRAINT push_deliveries_subscription_id_fkey FOREIGN KEY (subscription_id) REFERENCES site.push_subscriptions(id) ON DELETE CASCADE;

--
-- Name: push_events push_events_announcement_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_events
    ADD CONSTRAINT push_events_announcement_id_fkey FOREIGN KEY (announcement_id) REFERENCES site.announcements(id) ON DELETE CASCADE;

--
-- Name: push_events push_events_report_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_events
    ADD CONSTRAINT push_events_report_id_fkey FOREIGN KEY (report_id) REFERENCES site.reports(id) ON DELETE CASCADE;

--
-- Name: push_events push_events_stream_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_events
    ADD CONSTRAINT push_events_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES stream.go_live_events(stream_id) ON DELETE CASCADE;

--
-- Name: push_person push_person_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_person
    ADD CONSTRAINT push_person_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: push_subscriptions push_subscriptions_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_subscriptions
    ADD CONSTRAINT push_subscriptions_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: push_subscriptions push_subscriptions_session_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.push_subscriptions
    ADD CONSTRAINT push_subscriptions_session_id_fkey FOREIGN KEY (session_id) REFERENCES site.user_sessions(session_id) ON UPDATE CASCADE ON DELETE CASCADE;

--
-- Name: reports reports_reported_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.reports
    ADD CONSTRAINT reports_reported_id_fkey FOREIGN KEY (reported_id) REFERENCES site.users(matrix_id);

--
-- Name: reports reports_reporter_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.reports
    ADD CONSTRAINT reports_reporter_id_fkey FOREIGN KEY (reporter_id) REFERENCES site.users(matrix_id);

--
-- Name: rss_items rss_items_feed_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.rss_items
    ADD CONSTRAINT rss_items_feed_id_fkey FOREIGN KEY (feed_id) REFERENCES site.rss_feeds(id) ON DELETE CASCADE;

--
-- Name: signup_answers signup_answers_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.signup_answers
    ADD CONSTRAINT signup_answers_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: sticker_boosts sticker_boosts_booster_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.sticker_boosts
    ADD CONSTRAINT sticker_boosts_booster_matrix_id_fkey FOREIGN KEY (booster_matrix_id) REFERENCES site.users(matrix_id);

--
-- Name: sticker_boosts sticker_boosts_original_message_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.sticker_boosts
    ADD CONSTRAINT sticker_boosts_original_message_id_fkey FOREIGN KEY (original_message_id) REFERENCES site.chat_messages(id) ON DELETE CASCADE;

--
-- Name: stream_title_sets stream_title_sets_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.stream_title_sets
    ADD CONSTRAINT stream_title_sets_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: subscription_accounts subscription_accounts_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscription_accounts
    ADD CONSTRAINT subscription_accounts_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: subscription_claims subscription_claims_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscription_claims
    ADD CONSTRAINT subscription_claims_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: subscription_intents subscription_intents_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscription_intents
    ADD CONSTRAINT subscription_intents_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: subscription_payments subscription_payments_record_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscription_payments
    ADD CONSTRAINT subscription_payments_record_id_fkey FOREIGN KEY (record_id) REFERENCES site.subscription_records(id) ON DELETE CASCADE;

--
-- Name: subscription_records subscription_records_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscription_records
    ADD CONSTRAINT subscription_records_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: subscriptions subscriptions_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.subscriptions
    ADD CONSTRAINT subscriptions_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: support_tickets support_tickets_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.support_tickets
    ADD CONSTRAINT support_tickets_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: user_nudges user_nudges_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.user_nudges
    ADD CONSTRAINT user_nudges_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: user_sessions user_sessions_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.user_sessions
    ADD CONSTRAINT user_sessions_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: user_settings user_settings_matrix_id_fkey; Type: FK CONSTRAINT; Schema: site; Owner: -
--

ALTER TABLE ONLY site.user_settings
    ADD CONSTRAINT user_settings_matrix_id_fkey FOREIGN KEY (matrix_id) REFERENCES site.users(matrix_id) ON DELETE CASCADE;

--
-- Name: bot_impressions bot_impressions_user_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.bot_impressions
    ADD CONSTRAINT bot_impressions_user_id_fkey FOREIGN KEY (user_id) REFERENCES stream.users(id) ON DELETE CASCADE;

--
-- Name: chat_log chat_log_stream_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.chat_log
    ADD CONSTRAINT chat_log_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES stream.sessions(stream_id);

--
-- Name: chat_log chat_log_user_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.chat_log
    ADD CONSTRAINT chat_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES stream.users(id);

--
-- Name: delivery_counts delivery_counts_path_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.delivery_counts
    ADD CONSTRAINT delivery_counts_path_fkey FOREIGN KEY (path) REFERENCES stream.delivery_paths(path) ON DELETE CASCADE;

--
-- Name: delivery_failures delivery_failures_path_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.delivery_failures
    ADD CONSTRAINT delivery_failures_path_fkey FOREIGN KEY (path) REFERENCES stream.delivery_paths(path) ON DELETE CASCADE;

--
-- Name: go_live_events go_live_events_stream_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.go_live_events
    ADD CONSTRAINT go_live_events_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES stream.sessions(stream_id) ON DELETE CASCADE;

--
-- Name: links links_canonical_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.links
    ADD CONSTRAINT links_canonical_fkey FOREIGN KEY (canonical) REFERENCES stream.users(id);

--
-- Name: live_lines live_lines_stream_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.live_lines
    ADD CONSTRAINT live_lines_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES stream.sessions(stream_id) ON DELETE CASCADE;

--
-- Name: nameidx nameidx_canonical_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.nameidx
    ADD CONSTRAINT nameidx_canonical_fkey FOREIGN KEY (canonical) REFERENCES stream.users(id);

--
-- Name: poll_votes poll_votes_poll_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.poll_votes
    ADD CONSTRAINT poll_votes_poll_id_fkey FOREIGN KEY (poll_id) REFERENCES stream.polls(id) ON DELETE CASCADE;

--
-- Name: recording_pieces recording_pieces_stream_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.recording_pieces
    ADD CONSTRAINT recording_pieces_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES stream.sessions(stream_id) ON DELETE CASCADE;

--
-- Name: sound_prints sound_prints_stream_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.sound_prints
    ADD CONSTRAINT sound_prints_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES stream.sessions(stream_id) ON DELETE CASCADE;

--
-- Name: stream_chapters stream_chapters_stream_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.stream_chapters
    ADD CONSTRAINT stream_chapters_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES stream.sessions(stream_id) ON DELETE CASCADE;

--
-- Name: stream_check_runs stream_check_runs_stream_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.stream_check_runs
    ADD CONSTRAINT stream_check_runs_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES stream.sessions(stream_id) ON DELETE CASCADE;

--
-- Name: subtitle_tracks subtitle_tracks_piece_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.subtitle_tracks
    ADD CONSTRAINT subtitle_tracks_piece_id_fkey FOREIGN KEY (piece_id) REFERENCES stream.recording_pieces(id) ON DELETE CASCADE;

--
-- Name: support_events support_events_reverses_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.support_events
    ADD CONSTRAINT support_events_reverses_id_fkey FOREIGN KEY (reverses_id) REFERENCES stream.support_events(id);

--
-- Name: support_events support_events_stream_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.support_events
    ADD CONSTRAINT support_events_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES stream.sessions(stream_id);

--
-- Name: support_events support_events_user_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.support_events
    ADD CONSTRAINT support_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES stream.users(id);

--
-- Name: transcript_lines transcript_lines_transcript_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.transcript_lines
    ADD CONSTRAINT transcript_lines_transcript_fkey FOREIGN KEY (stream_id, language) REFERENCES stream.transcripts(stream_id, language) ON DELETE CASCADE;

--
-- Name: transcripts transcripts_stream_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.transcripts
    ADD CONSTRAINT transcripts_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES stream.sessions(stream_id) ON DELETE CASCADE;

--
-- Name: user_stats user_stats_user_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.user_stats
    ADD CONSTRAINT user_stats_user_id_fkey FOREIGN KEY (user_id) REFERENCES stream.users(id);

--
-- Name: viewer_snapshots viewer_snapshots_stream_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.viewer_snapshots
    ADD CONSTRAINT viewer_snapshots_stream_id_fkey FOREIGN KEY (stream_id) REFERENCES stream.sessions(stream_id);

--
-- Name: webhook_deliveries webhook_deliveries_endpoint_id_fkey; Type: FK CONSTRAINT; Schema: stream; Owner: -
--

ALTER TABLE ONLY stream.webhook_deliveries
    ADD CONSTRAINT webhook_deliveries_endpoint_id_fkey FOREIGN KEY (endpoint_id) REFERENCES stream.webhook_endpoints(id) ON DELETE CASCADE;

--
-- PostgreSQL database dump complete
--

--
-- schema_migrations: every version the chain had applied, marked as arriving with the baseline.
--

-- baseline:versions
INSERT INTO public.schema_migrations (version, note) VALUES
  (2, 'baseline'),
  (3, 'baseline'),
  (4, 'baseline'),
  (5, 'baseline'),
  (6, 'baseline'),
  (7, 'baseline'),
  (8, 'baseline'),
  (9, 'baseline'),
  (10, 'baseline'),
  (11, 'baseline'),
  (12, 'baseline'),
  (13, 'baseline'),
  (14, 'baseline'),
  (15, 'baseline'),
  (16, 'baseline'),
  (17, 'baseline'),
  (18, 'baseline'),
  (19, 'baseline'),
  (20, 'baseline'),
  (21, 'baseline'),
  (22, 'baseline'),
  (23, 'baseline'),
  (24, 'baseline'),
  (25, 'baseline'),
  (26, 'baseline'),
  (27, 'baseline'),
  (28, 'baseline'),
  (29, 'baseline'),
  (30, 'baseline'),
  (31, 'baseline'),
  (32, 'baseline'),
  (33, 'baseline'),
  (34, 'baseline'),
  (35, 'baseline'),
  (36, 'baseline'),
  (37, 'baseline'),
  (38, 'baseline'),
  (39, 'baseline'),
  (40, 'baseline'),
  (41, 'baseline'),
  (42, 'baseline'),
  (43, 'baseline'),
  (44, 'baseline'),
  (45, 'baseline'),
  (46, 'baseline'),
  (47, 'baseline'),
  (48, 'baseline'),
  (49, 'baseline'),
  (50, 'baseline'),
  (51, 'baseline'),
  (52, 'baseline'),
  (53, 'baseline'),
  (54, 'baseline'),
  (55, 'baseline'),
  (56, 'baseline'),
  (57, 'baseline'),
  (58, 'baseline'),
  (59, 'baseline'),
  (60, 'baseline'),
  (61, 'baseline'),
  (62, 'baseline'),
  (63, 'baseline'),
  (64, 'baseline'),
  (65, 'baseline'),
  (66, 'baseline'),
  (67, 'baseline'),
  (68, 'baseline'),
  (69, 'baseline'),
  (70, 'baseline'),
  (71, 'baseline'),
  (72, 'baseline'),
  (73, 'baseline'),
  (74, 'baseline'),
  (75, 'baseline'),
  (76, 'baseline'),
  (77, 'baseline'),
  (78, 'baseline'),
  (79, 'baseline'),
  (80, 'baseline'),
  (81, 'baseline'),
  (82, 'baseline'),
  (83, 'baseline'),
  (84, 'baseline'),
  (85, 'baseline'),
  (86, 'baseline'),
  (87, 'baseline'),
  (88, 'baseline'),
  (89, 'baseline'),
  (90, 'baseline'),
  (91, 'baseline'),
  (92, 'baseline'),
  (93, 'baseline'),
  (94, 'baseline'),
  (95, 'baseline'),
  (96, 'baseline'),
  (97, 'baseline'),
  (98, 'baseline'),
  (99, 'baseline'),
  (100, 'baseline'),
  (101, 'baseline'),
  (102, 'baseline'),
  (103, 'baseline'),
  (104, 'baseline'),
  (105, 'baseline'),
  (106, 'baseline'),
  (107, 'baseline'),
  (108, 'baseline'),
  (109, 'baseline'),
  (110, 'baseline'),
  (111, 'baseline'),
  (112, 'baseline'),
  (113, 'baseline'),
  (114, 'baseline'),
  (115, 'baseline'),
  (116, 'baseline'),
  (117, 'baseline'),
  (118, 'baseline'),
  (119, 'baseline'),
  (120, 'baseline'),
  (121, 'baseline'),
  (122, 'baseline'),
  (123, 'baseline'),
  (124, 'baseline'),
  (125, 'baseline'),
  (126, 'baseline'),
  (127, 'baseline'),
  (128, 'baseline'),
  (129, 'baseline'),
  (130, 'baseline'),
  (131, 'baseline'),
  (132, 'baseline'),
  (133, 'baseline'),
  (134, 'baseline'),
  (135, 'baseline'),
  (136, 'baseline'),
  (137, 'baseline'),
  (138, 'baseline'),
  (139, 'baseline'),
  (140, 'baseline'),
  (141, 'baseline'),
  (142, 'baseline'),
  (143, 'baseline'),
  (144, 'baseline'),
  (145, 'baseline'),
  (146, 'baseline'),
  (147, 'baseline'),
  (148, 'baseline'),
  (149, 'baseline'),
  (150, 'baseline'),
  (151, 'baseline'),
  (152, 'baseline'),
  (153, 'baseline'),
  (154, 'baseline'),
  (155, 'baseline'),
  (156, 'baseline'),
  (157, 'baseline'),
  (158, 'baseline'),
  (159, 'baseline'),
  (160, 'baseline'),
  (161, 'baseline'),
  (162, 'baseline'),
  (163, 'baseline'),
  (164, 'baseline'),
  (165, 'baseline'),
  (166, 'baseline'),
  (167, 'baseline'),
  (168, 'baseline'),
  (169, 'baseline'),
  (170, 'baseline'),
  (171, 'baseline'),
  (172, 'baseline'),
  (173, 'baseline'),
  (174, 'baseline'),
  (175, 'baseline'),
  (176, 'baseline'),
  (177, 'baseline'),
  (178, 'baseline'),
  (179, 'baseline'),
  (180, 'baseline'),
  (181, 'baseline'),
  (182, 'baseline'),
  (183, 'baseline'),
  (184, 'baseline'),
  (185, 'baseline'),
  (186, 'baseline'),
  (187, 'baseline'),
  (188, 'baseline'),
  (189, 'baseline'),
  (190, 'baseline'),
  (191, 'baseline'),
  (192, 'baseline'),
  (193, 'baseline'),
  (194, 'baseline'),
  (195, 'baseline'),
  (196, 'baseline'),
  (197, 'baseline'),
  (198, 'baseline'),
  (199, 'baseline'),
  (200, 'baseline'),
  (201, 'baseline'),
  (202, 'baseline'),
  (203, 'baseline'),
  (204, 'baseline'),
  (205, 'baseline'),
  (206, 'baseline'),
  (207, 'baseline'),
  (208, 'baseline'),
  (209, 'baseline'),
  (210, 'baseline'),
  (211, 'baseline'),
  (212, 'baseline'),
  (213, 'baseline'),
  (214, 'baseline'),
  (215, 'baseline'),
  (216, 'baseline')
ON CONFLICT (version) DO NOTHING;
-- baseline:end
