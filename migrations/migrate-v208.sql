-- v208: one voice speaks every turn; the loud voice left the product. Removes the two settings
-- rows it left behind in site.instance_config (tts.dualVoice, tts.voiceLoud). Nothing reads them:
-- the keys are gone from config/instance-schema.mjs, and stream-api's settings layer would
-- otherwise log "ignoring stored key …" at every start and every re-read. Safe in either order
-- with the code: the code before this change reads a missing row as its default (one voice).
-- No schema change.

BEGIN;

DELETE FROM site.instance_config WHERE key IN ('tts.dualVoice', 'tts.voiceLoud');

INSERT INTO public.schema_migrations (version, note)
VALUES (208, 'site.instance_config: the retired loud-voice rows (tts.dualVoice, tts.voiceLoud) removed')
ON CONFLICT DO NOTHING;

COMMIT;
