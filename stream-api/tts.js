// ElevenLabs TTS for the unified alert system (stream-api).
//
// One voice (instance key tts.voiceCasual) speaks every turn, with default voice settings. Alerts and
// paid read-aloud are synthesized on instance key tts.alertModel, their text as it came; the bot's own
// lines (a turn marked `bot`, from /speak) on tts.botModel, which keeps his [square-bracket]
// delivery tags when that model reads them. A turn its model refuses is tried once more on
// tts.fallbackModel without the tags (synthTurn). Nothing is spoken unless tts.enabled is on
// (enabled() below).
//
// A paid read-aloud (speakPaid) is synthesized the moment it arrives, outside the queue, and its
// place in the queue is kept in arrival order; the buyer is told it was spoken only once its audio
// exists, within PAID_CEILING_MS. stop() (the shutdown's first step) drops every turn not yet started
// but a paid one whose audio is made, which playPaid() plays inside the drain, and answers every
// waiter at once. A /speak waiter that goes away before its turn starts takes the turn with it.
// Audio is synthesized to a file and PLAYED to completion (the player exits when done →
// exact end-of-speech, no guessing), so the bot's avatar can be raised while speaking and
// hidden the instant playback ends.
//
// Playback runs host-side into a PipeWire sink whose monitor can feed a lip-sync avatar and
// OBS capture. Turns are serialized so overlapping speak() calls queue instead of fighting
// over the avatar.

'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { randomUUID } = require('crypto');
const rigSink = require('./rig-sink');
const { instanceConfig } = require('./instance-config');

// Instance key elevenlabs.apiKey (env ELEVENLABS_API_KEY, else the stored credential), read at
// call time so a key saved on the Credentials page applies without a restart.
const apiKey = () => instanceConfig.get('elevenlabs.apiKey') || '';
// Instance key tts.alertModel (env ELEVENLABS_MODEL), read per turn: the model alerts and paid
// messages are synthesized on.
const alertModel = () => instanceConfig.get('tts.alertModel') || 'eleven_flash_v2_5';
// Instance key tts.fallbackModel (env ELEVENLABS_FALLBACK_MODEL), read per turn: the one model a
// refused turn is tried on once more, its tags removed (synthTurn).
const fallbackModel = () => instanceConfig.get('tts.fallbackModel') || 'eleven_flash_v2_5';
// How long a paid read-aloud may take to synthesize, from its arrival. Web waits 10 s for the answer
// (web/app/lib/streamApi.ts) and a timeout there settles nothing, so this sits well inside it.
const PAID_CEILING_MS = 6000;
// Instance key tts.voiceCasual (env ELEVENLABS_VOICE_CASUAL, else the Admin Panel's value; the name
// is older than the one voice), read per turn so a saved voice applies without a restart.
const voice = () => instanceConfig.get('tts.voiceCasual') || '';
// Instance key tts.botModel (env ELEVENLABS_BOT_MODEL), read per turn: the model the bot's lines
// are synthesized on.
const botModel = () => instanceConfig.get('tts.botModel') || 'eleven_v4_turbo';
// The models that read [square-bracket] delivery tags. On any other model a tag would be spoken
// as words, so it is removed first.
const TAG_MODELS = new Set(['eleven_v4', 'eleven_v4_turbo', 'eleven_v3', 'eleven_v3_conversational']);
/** The text without its [...] spans, spaces collapsed. */
function stripTags(text) {
  return String(text).replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
}
/** The text a model is sent. ElevenLabs refuses a turn with nothing outside its brackets ("empty
 *  text"); on a model that reads brackets, such a turn ("[laughs]") is sent with " ..." after each
 *  bracket, which it performs (measured 2026-12-14 on eleven_v4_turbo). Any other text: as it is. */
function forModel(text, model) {
  if (!TAG_MODELS.has(model) || !/\[[^\]]*\]/.test(text) || stripTags(text)) return text;
  return String(text).replace(/\[[^\]]*\]/g, '$& ...');
}

// Instance key tts.enabled (env ALERT_TTS_ENABLED): whether anything is SPOKEN at all — alerts,
// paid read-aloud, the bot's /speak. Off on a fresh install. Restart-applied like the module
// switches: taken from env + defaults at boot, then once more at the settings layer's first
// successful load (the value the Admin Panel shows as running), never again — so a saved change
// reads "pending restart" until it is true.
let enabledNow = instanceConfig.get('tts.enabled') === true;
instanceConfig.loaded.then(() => { enabledNow = instanceConfig.get('tts.enabled') === true; });
function enabled() { return enabledNow; }

/** GET /tts/status's facts, never a value: is the key set, is a voice set, which sink, and which
 *  output would play a turn now (rig-sink.js which(), null = none). `enabled` is added by the route. */
function status() {
  return { keySet: !!apiKey(), voiceSet: !!voice(), sink: ttsSink(), output: rigSink.which() };
}
const OUTPUT_FORMAT = process.env.ELEVENLABS_OUTPUT_FORMAT || 'mp3_44100_128';
const MAX_TURN_MS = Number(process.env.TTS_MAX_TURN_MS || 90000); // hard guard
const TMP_DIR = process.env.TTS_TMP_DIR || os.tmpdir();
// Instance key tts.sink (env TTS_SINK): the persistent PipeWire sink speech is played into;
// its `.monitor` can feed a lip-sync avatar + OBS (stream audio). An always-present sink means
// routing is wired once. Unset = the default output. Read per clip.
const ttsSink = () => instanceConfig.get('tts.sink') || null;

// The bot's own one-shots — breaths, throat clears, coughs, scoffs. They play through
// playFile like every other turn, which means through the speech sink, which means they MOVE
// THE AVATAR'S MOUTH. That is the opposite of sounds.js, routed away from this sink on purpose
// because a soundboard clip must not puppet the avatar. A breath is the bot; a donation ding
// is not.
//
// Instance key tts.clipsDir (env TTS_CLIPS_DIR); a relative path is resolved inside this
// package's folder. Unset = no clips (noisePath answers null). Read per clip.
// The directory is NOT shipped by the deploy loop (`for f in *.js`); it is copied once.
function clipsDir() {
  const d = instanceConfig.get('tts.clipsDir');
  return d ? path.resolve(__dirname, d) : null;
}
// stream-ingest sends `<id>.v<n>`; this process appends .mp3 and resolves BY CONVENTION.
// There is no manifest on this side — the convention is the whole contract, and
// stream-ingest's noises-manifest.test.js is what pins it.
const NOISE_FILE_RE = /^[\w-]+\.v[0-2]\.mp3$/;

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

// A pad is a sleep THIS process performs between a clip and his words, on the one
// serialized chain every spoken turn and every donation alert waits behind. The queue
// owns the ceiling, not just the /speak route: an in-process caller reaches _speak
// without passing through any route, and a 600000 would park the chain for ten minutes
// — the exact wedge the max-turn guard exists to prevent. 2s is far past the longest
// gap that sounds natural.
const PAD_MAX_MS = 2000;
// The two default gaps, tuned by ear: after a throat clear, and before an exhale.
const PAD_DEFAULTS = { before: 350, after: 250 };
/**
 * The ONE pad rule. money.js's parseSpeakBody clamps /speak bodies with this same
 * function, so the boundary and the queue can never disagree about what a value means.
 *
 * Not `Number(raw)` on its own: `Number(null)`, `Number('')` and `Number([])` are all
 * 0, not NaN. An absent pad must fall back to the default gap — only a caller who
 * actually wrote 0 gets no gap at all.
 */
function clampPadMs(raw, def) {
  const n = typeof raw === 'number' ? raw
    : (typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN);
  if (!Number.isFinite(n)) return def;
  return Math.min(PAD_MAX_MS, Math.max(0, Math.round(n)));
}

/** Absolute path for a clip id, or null. basename first (a caller never supplies a
 *  path), then the filename rule, then the file has to actually be there. Same shape as
 *  sounds.js's traversal guard. */
function noisePath(id) {
  const file = path.basename(`${String(id == null ? '' : id)}.mp3`);
  if (!NOISE_FILE_RE.test(file)) return null;
  const dir = clipsDir();
  if (!dir) return null;
  const p = path.join(dir, file);
  if (fs.existsSync(p)) return p;
  // Say so. A well-formed id with no file behind it is the shape a never-copied
  // clips folder takes on the server (the deploy loop ships *.js only), and in silence
  // that is indistinguishable from the picker simply choosing nothing all night.
  console.warn(`[tts] clip not found: ${file.replace(/\.mp3$/, '')}`);
  return null;
}

// Strip URLs + :emote: tokens, collapse whitespace. Applied inside speak() to EVERY turn —
// alerts, paid TTS and the bot's /speak lines alike — because the text is forwarded to
// ElevenLabs as-is and a `<break>`, `<prosody>` or other SSML-like tag must never reach the
// engine. Markup goes BEFORE the split (a tag can hold spaces: `<break time="10s"/>`). Two
// passes: whole tags first (so a tag's attributes are not read aloud), then EVERY remaining `<`
// and `>` becomes a space — one tag pass alone is beaten by nesting (`<break time="10s"<b>/>`
// loses the inner `<b>` and reassembles the outer tag). Idempotent, so a caller that already
// cleaned its text loses nothing.
const TAG_RE = /<[/!?A-Za-z][^<>]*>/g;
function cleanForTTS(text) {
  if (!text) return '';
  const out = [];
  for (const w of String(text).replace(TAG_RE, ' ').replace(/[<>]/g, ' ').split(/\s+/)) {
    if (!w) continue;
    if (/^https?:\/\//i.test(w)) continue;                                  // drop URLs
    if (w.length > 2 && w[0] === ':' && w[w.length - 1] === ':' &&
        /^[A-Za-z0-9_]+$/.test(w.slice(1, -1))) continue;                   // drop :emote:
    out.push(w);
  }
  return out.join(' ');
}

// ── ElevenLabs synthesis (raw REST; Node fetch) ─────────────────────────────
// Returns a Buffer of mp3 audio for one text, or throws (an HTTP refusal carries `status`).
// @parked plugin API: an install's site plugin can voice its own lines with it (none does since the radio DJ left, ADR 0146)
async function synthRun(text, voiceId, model = alertModel(), signal = null) {
  if (!apiKey()) throw new Error('ELEVENLABS_API_KEY not set');
  if (!voiceId) throw new Error('no voiceId configured');
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${encodeURIComponent(OUTPUT_FORMAT)}`;
  const timeout = AbortSignal.timeout(20000);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'xi-api-key': apiKey(), 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({ text, model_id: model }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw Object.assign(new Error(`ElevenLabs ${res.status}: ${detail.slice(0, 200)}`), { status: res.status });
  }
  return Buffer.from(await res.arrayBuffer());
}

/** One turn's audio. Alerts and paid read-aloud: their text as it came, on tts.alertModel. The bot's line: on
 *  tts.botModel, tags kept only where that model reads them. A refusal is tried once more on
 *  tts.fallbackModel without the tags, so a refused or retired model costs the tags and not the voice;
 *  not when that is the model just tried, when nothing is left without the tags (a line of tags
 *  only), or when the caller gave up (`signal`, a paid turn's ceiling). Both models are taken once,
 *  at the start: a save while the turn is being made applies to the next one. */
async function synthTurn(text, bot, synth, signal = null) {
  const model = bot ? botModel() : alertModel();
  const fallback = fallbackModel();
  try {
    return await synth(bot && !TAG_MODELS.has(model) ? stripTags(text) : forModel(text, model), voice(), model, signal);
  } catch (e) {
    const plain = stripTags(text);
    if (model === fallback || !plain || (signal && signal.aborted)) throw e;
    console.warn(`[tts] ${model} failed (${e.status || e.message}), retried on ${fallback} without tags`);
    return synth(plain, voice(), fallback, signal);
  }
}

function writeTemp(buf, ext = 'mp3') {
  // The bundle's TTS_TMP_DIR is a folder on the media volume that nothing else creates.
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const p = path.join(TMP_DIR, `tts-${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`);
  fs.writeFileSync(p, buf);
  return p;
}

// Play one clip into the TTS sink through the rig sink (rig-sink.js: the satellite, the rig page in
// OBS, or pw-play here). Every path resolves `done` only when the audio has really ended — pw-play
// blocks until the sink drains, the satellite long-polls that, the rig page reports its <audio>
// element's end — so `await done` is the DEFINITIVE end of audio. It resolves `false` when the clip
// is not known to have played to its end or to our kill (rig-sink.js). kill() backs the max-turn guard.
function playFile(file) {
  return rigSink.play(file, { sink: ttsSink(), kind: 'tts' });
}

// ── Public: speak a turn ────────────────────────────────────────────────────
// Turns are serialized through one chain (never overlap on the audio sink). The
// bot avatar's presence is owned by obs.setSpeaking: flipped true the moment a
// turn is queued and false only when the queue fully drains, so the avatar stays
// up across back-to-back alerts / AI turns instead of flickering per-turn. (On the
// always-on scene, obs.botShowScene, obs keeps it visible regardless.)
let chain = Promise.resolve();
let pending = 0;
// The turns queued and not yet finished, for stop(). Set once by stop(), never cleared: the
// process is ending.
const queued = new Set();
let stopped = false;
// End of the last audio that actually played on this queue (see _speak's tail).
let lastEndedAt = 0;

/**
 * One turn on the audio queue.
 *
 * @param {{text?:string, bot?:boolean, noise?:string, noiseBefore?:string, noiseAfter?:string,
 *          padBeforeMs?:number, padAfterMs?:number}} turn
 * @param {{play?:Function, synth?:Function, obs?:object, wait?:Function}} [deps]
 *   injected only by tts.test.js, so the play ORDER can be asserted without an audio
 *   device, a network call or OBS. Production passes nothing. `wait` is never awaited
 *   bare — see `pad` below, which races it against the max-turn guard.
 * @returns {Promise<boolean>} whether anything played to its end or the guard's cut (a `done` that did not answer `false`)
 */
async function _speak(turn, deps = {}) {
  const {
    play = playFile,
    synth = synthRun,
    obs = require('./obs'),
    wait = sleep,
  } = deps;

  const t = String((turn && turn.text) || '').trim();
  const before = turn && turn.noiseBefore ? noisePath(turn.noiseBefore) : null;
  const after = turn && turn.noiseAfter ? noisePath(turn.noiseAfter) : null;
  // `noise` is the text-less form: a clip on its own, in the gap while he thinks or in a
  // quiet stretch. It is honoured only when there is no text, so one request can never
  // queue three clips around nothing.
  // `testClip` (the OBS page's "Test voice", rig.js): a clip made in memory, played as the turn's
  // only audio — everything after synthesis is the real path, the avatar included.
  const testFile = (!t && turn && Buffer.isBuffer(turn.testClip)) ? writeTemp(turn.testClip, 'wav') : null;
  const solo = (!t && turn && turn.noise) ? noisePath(turn.noise) : testFile;
  if (!t && !solo) return false;

  // Clamped HERE, not only at the route: /speak is one caller, and the chain is shared.
  const padBefore = clampPadMs(turn.padBeforeMs, PAD_DEFAULTS.before);
  const padAfter = clampPadMs(turn.padAfterMs, PAD_DEFAULTS.after);

  // Synthesize up front. The avatar is NOT shown yet — synth latency would leave him on
  // screen, silent.
  // A paid turn arrives with its audio already made (speakPaid).
  let buffer = Buffer.isBuffer(turn.audio) ? turn.audio : null;
  if (t && !buffer) {
    const synthAt = Date.now();
    try { buffer = await synthTurn(t, turn.bot === true, synth); }
    catch (e) { console.warn(`[tts] synth failed: ${e.message}`); }
    turn.synthMs = Date.now() - synthAt;
  }
  const file = buffer ? writeTemp(buffer) : null;
  // No sound without a voice. If nothing synthesized, the clips around the line do not
  // play either — a throat clear followed by silence is worse than silence, and the
  // caller gets `false` so it knows the turn was a no-op.
  if (t && !file) return false;

  const players = [];
  // `aborted` is load-bearing. Killing only the players ALREADY in the array would
  // kill the clip that is playing and let the turn spawn the NEXT clip with no
  // remaining timeout. A turn could run arbitrarily past
  // MAX_TURN_MS and, because speak() serializes on `chain`, wedge the entire TTS
  // queue behind it.
  let aborted = false;
  // A pad must not outlive the turn it paces. `wait` is a plain sleep and the guard
  // cannot interrupt one, so the guard hands the in-flight pad its own resolve and ends
  // it. Otherwise the abort lands and the chain stays parked for the rest of the sleep,
  // which is the same wedge by a different route.
  let releasePad = null;
  const guard = setTimeout(() => {
    aborted = true;
    console.warn('[tts] max-turn guard fired — aborting the rest of this turn');
    players.forEach((p) => p.kill());
    if (releasePad) releasePad();
  }, MAX_TURN_MS);
  let played = false;
  const playOne = async (file) => {
    const p = play(file);
    players.push(p);
    // pw-play blocks until the sink fully drains = definitive end
    if ((await p.done) !== false) played = true;
  };
  // Sleep `ms`, or until the guard fires — whichever is first. A clamped-to-0 pad is
  // no sleep at all, not a zero-length one.
  const pad = (ms) => new Promise((resolve) => {
    if (aborted || !(ms > 0)) return resolve();
    releasePad = resolve;
    Promise.resolve().then(() => wait(ms)).then(resolve, resolve);
  }).finally(() => { releasePad = null; });
  try {
    obs.setSpeaking(true); // show as audio begins — synced to the voice, not enqueue
    turn.startedAt = Date.now();
    if (solo) {
      await playOne(solo);
    } else {
      // Every leg re-checks `aborted` AFTER its pad, never before it. A guard that
      // fires DURING a sleep would otherwise be followed by a freshly spawned player
      // with nothing left to kill it — the guard has already swept the array.
      if (before && !aborted) { await playOne(before); await pad(padBefore); }
      if (file && !aborted) await playOne(file); // guard fired (possibly during that pad) — no new clip
      if (after) { await pad(padAfter); if (!aborted) await playOne(after); }
    }
  } finally {
    clearTimeout(guard);
    if (testFile) { try { fs.unlinkSync(testFile); } catch { /* best-effort temp cleanup, as below */ } }
    if (file) { try { fs.unlinkSync(file); } catch { /* best-effort temp cleanup in a finally — a file we cannot delete must not mask the real error */ } }
  }
  // When his audio REALLY ended — the last clip drained — and how long the air had been
  // quiet before it began. /speak hands these to the brain on request (`wait`), so his
  // next line is timed off the real end instead of a character-count guess, and this log
  // line is the record of his speech times (the brain's own estimate never was one).
  if (played) {
    turn.endedAt = Date.now();
    if (lastEndedAt) turn.quietBeforeMs = turn.startedAt - lastEndedAt;
    lastEndedAt = turn.endedAt;
    console.log(`[tts] played: synth ${turn.synthMs ?? 0}ms, audio ${turn.endedAt - turn.startedAt}ms, quiet before ${turn.quietBeforeMs ?? '-'}ms`);
  }
  return played;
}

/** Put one entry on the chain. Answers (the promise returned) with what `run` returned once it is
 *  done, or `false` at once when stop() drops it or answers it early. */
function enqueue(entry, run) {
  const answered = new Promise((resolve) => { entry.answer = resolve; });
  pending++;
  queued.add(entry);
  chain = chain
    .then(() => {
      if (entry.dropped) return false;
      entry.started = true;
      return run();
    })
    .catch((e) => { console.warn('[tts] speak error:', e.message); return false; })
    .then((v) => { queued.delete(entry); entry.answer(v); })
    // Hide only when the whole queue has drained (and obs keeps him up anyway on
    // the BRB scene). Showing is owned by _speak so it tracks real playback.
    .finally(() => { pending--; if (pending === 0) require('./obs').setSpeaking(false); });
  return answered;
}

/** Queue a turn. A bare string still means `{ text }` (alert.js calls it that way). Answers with
 *  whether it played, when it has finished. `deps` as _speak's, for tests only.
 *  `turn.signal` (/speak's `wait`): the caller's AbortSignal. Aborted before the turn has started
 *  (the caller stopped waiting), the turn is dropped and never spoken; once started it plays on. */
function speak(input, deps) {
  const turn = typeof input === 'string' ? { text: input } : (input || {});
  // Cleaned IN PLACE: /speak's `wait` caller reads the timings back off this same object.
  if (turn.text != null) turn.text = cleanForTTS(turn.text);
  const hasText = !!String(turn.text || '').trim();
  const hasNoise = !!(turn.noise || turn.noiseBefore || turn.noiseAfter || Buffer.isBuffer(turn.testClip));
  if (stopped || (!hasText && !hasNoise)) return Promise.resolve(false); // ignore empty — don't touch presence
  const { signal } = turn;
  if (signal && signal.aborted) return Promise.resolve(false);
  const entry = { turn };
  const answered = enqueue(entry, () => _speak(turn, deps));
  if (signal) {
    signal.addEventListener('abort', () => {
      if (entry.started || entry.dropped) return;
      entry.dropped = true;
      entry.answer(false);
    }, { once: true });
  }
  return answered;
}

/**
 * A paid read-aloud. Its place in the queue is taken now (paid turns play in the order they were
 * bought) and its audio is made now, outside the queue. Answers `true` once the audio exists,
 * `false` when nothing was made in time: nothing left to say, every model refused, PAID_CEILING_MS
 * passed (the synthesis is aborted and its place skipped, so late audio never plays), or stop().
 * Also `false`, with nothing synthesized, when nothing can play it as it arrives (rig-sink.js
 * which(): no satellite, no rig page connected, no local player). The answer never waits for playback.
 * With `false`, `onNotSpoken` (when given) hears why, once: 'empty' (nothing left to say), 'stopping'
 * (stop() has run), 'no_output' (nothing can play it), 'refused' (the voice answered 4xx), 'failed'
 * (any other synthesis failure), 'slow' (PAID_CEILING_MS passed). Its second argument, `terms`, is
 * true only for a 403: the voice refusing the text under its terms (a bad key, a used-up quota or
 * too many requests answer 401 or 429: refused too, but not about the text).
 * @param {string} text
 * @param {{spendId?:string, onNotSpoken?:(detail:string, terms?:boolean)=>void, ceilingMs?:number, deps?:object}} [o]
 *   ceilingMs and deps for tests only
 * @returns {Promise<boolean>}
 */
function speakPaid(text, { spendId = '', onNotSpoken = () => {}, ceilingMs = PAID_CEILING_MS, deps = {} } = {}) {
  const t = cleanForTTS(text);
  if (!t) { onNotSpoken('empty'); return Promise.resolve(false); }
  if (stopped) { onNotSpoken('stopping'); return Promise.resolve(false); }
  if (!(deps.which || rigSink.which)()) {
    console.warn(`[tts] paid read-aloud not spoken: no output can play it now (spend ${spendId || '-'})`);
    onNotSpoken('no_output');
    return Promise.resolve(false);
  }
  const turn = { text: t };
  const ac = new AbortController();
  const arrivedAt = Date.now();
  let markReady;
  const ready = new Promise((resolve) => { markReady = resolve; });
  let answerPaid;
  const paidAnswer = new Promise((resolve) => { answerPaid = resolve; });
  const entry = { turn, spendId, paid: null };
  // The one way the paid answer is given: with the audio, or without it (then nothing plays).
  // `why`: the detail given with no audio (speakPaid's onNotSpoken); `terms`: refused under its terms.
  entry.settlePaid = (audio, why = 'stopping', terms = false) => {
    if (entry.paid !== null) return;
    clearTimeout(ceiling);
    entry.paid = !!audio;
    if (audio) { turn.audio = audio; turn.synthMs = Date.now() - arrivedAt; } else { ac.abort(); onNotSpoken(why, terms); }
    answerPaid(entry.paid);
    markReady();
  };
  const ceiling = setTimeout(() => {
    console.warn(`[tts] paid read-aloud not made within ${ceilingMs}ms — not spoken: spend ${spendId || '-'}`);
    entry.settlePaid(null, 'slow');
  }, ceilingMs);
  synthTurn(t, false, deps.synth || synthRun, ac.signal).then(
    (buf) => entry.settlePaid(buf, 'failed'),
    (e) => {
      if (entry.paid === null) console.warn(`[tts] paid read-aloud synth failed: ${e.message}`);
      entry.settlePaid(null, e && e.status >= 400 && e.status < 500 ? 'refused' : 'failed', !!e && e.status === 403);
    },
  );
  entry.refund = () => (deps.refund || refundUnplayed)(spendId);
  enqueue(entry, async () => {
    await ready;
    if (!entry.paid) return false;
    // Told it was spoken, and it did not play: its coins are given back, here and once. Either
    // nothing can play it at its turn (the rig page went away while it waited; checked in the same
    // tick _speak starts the player in, since a paid turn's audio is made and it has no clips around
    // it, so the two agree), or the output did not confirm it played, or the turn failed.
    let why = 'no output can play it now';
    if ((deps.which || rigSink.which)()) {
      try {
        if (await _speak(turn, deps)) return true;
        why = 'the output did not confirm it';
      } catch (e) { why = e.message; }
    }
    console.warn(`[tts] paid read-aloud not played: ${why} (spend ${spendId || '-'})`);
    void entry.refund();
    return false;
  });
  return paidAnswer;
}

// What a paid turn the buyer was told was spoken, and that cannot be played, does with its spend:
// index.js sets web's refund (refund-unplayed.js). Unset (a test that does not give one): a line.
let refundUnplayed = (spendId) => {
  console.warn(`[tts] no refund is wired for an unplayed paid read-aloud: spend ${spendId || '-'}`);
  return Promise.resolve(false);
};
/** @param {(spendId: string) => Promise<boolean>} fn */
function setRefundUnplayed(fn) { refundUnplayed = fn; }

/**
 * The shutdown's first step. Nothing is taken from now on (speak and speakPaid answer false, /speak
 * answers 503). A paid read-aloud whose audio is made (its buyer was told it was spoken) keeps its
 * place, and playPaid() plays it; every other turn not started is dropped, and a paid one still
 * being made is answered not spoken. Every waiter is answered at once (`false`), the turn playing
 * too: its audio plays on the rig page, the satellite or a pw-play child and ends there by itself.
 * Resolves after a turn of the event loop, by which time the answers it released are written, so
 * the shutdown's idle sweep that follows closes their sockets.
 */
function stop() {
  stopped = true;
  for (const entry of queued) {
    if (!entry.started && entry.paid !== true) entry.dropped = true;
    if (entry.settlePaid) entry.settlePaid(null);
    entry.answer(false);
  }
  return new Promise((resolve) => setImmediate(resolve));
}

// How long the drain lets the kept paid read-alouds play: inside its 30 s grace (index.js), with room
// for the steps after it.
const PAID_DRAIN_MS = 20000;
/**
 * The shutdown's wait for the paid read-alouds stop() kept: resolves once they have played (at once
 * when there are none; a bot line or alert playing ahead of them is waited on only for their sake),
 * or at `ms`, when every one not started yet is dropped, logged by its spend and its coins asked back
 * (after the first try of each). One whose turn came with no output is refunded the same way. One that has started
 * plays to its end on its device.
 * @param {number} [ms]  tests only
 */
function playPaid(ms = PAID_DRAIN_MS) {
  const kept = () => [...queued].filter((e) => !e.started && !e.dropped && e.paid === true);
  if (!kept().length) return Promise.resolve();
  let timer;
  const deadline = new Promise((resolve) => { timer = setTimeout(resolve, ms); });
  return Promise.race([chain, deadline]).then(() => {
    clearTimeout(timer);
    const refunds = [];
    for (const entry of kept()) {
      entry.dropped = true;
      console.warn(`[tts] paid read-aloud not played (restart): spend ${entry.spendId || '-'}`);
      refunds.push(entry.refund());
    }
    // The first try of each refund, inside the drain (its later tries die with the process).
    return Promise.all(refunds).then(() => undefined);
  });
}

/** Whether stop() has run. */
function stopping() { return stopped; }

/** The OBS page's "Test voice": a made-up clip through the whole spoken-turn path. */
function speakTest(clip) {
  return speak({ testClip: clip });
}

module.exports = {
  speak, speakPaid, speakTest, stop, playPaid, stopping, enabled, status, setRefundUnplayed,
  noisePath,
  cleanForTTS,
  // money.js's /speak validation clamps with these — one rule, one copy of the numbers.
  clampPadMs, PAD_DEFAULTS,
  // exposed for tests / ad-hoc
  synthRun, speakTurn: _speak, forModel,
  config: {
    get alertModel() { return alertModel(); }, get fallbackModel() { return fallbackModel(); }, get voice() { return voice(); }, get botModel() { return botModel(); }, get hasKey() { return !!apiKey(); },
    get sink() { return ttsSink(); }, get clipsDir() { return clipsDir(); },
  },
};
