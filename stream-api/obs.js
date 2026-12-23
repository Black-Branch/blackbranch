// OBS WebSocket control for the alert system — the `obs` module (config/modules.mjs).
//
// One persistent, auto-reconnecting obs-websocket-js (v5) connection to OBS on the streaming
// computer, started only when the module is switched on (start()). It provides:
//   • playSound()       — retrigger the alert sound (toggle a media source off→on)
//   • setSpeaking(s)    — queue-drain latch (owned by tts.js) that shows/hides
//                         the bot avatar source while TTS plays
//   • getCurrentScene() / onSceneChange() — for the marathon timer's pause scene
//   • onStreamState()   — the encoder's output starting and stopping, for the stream clock
//   • programPicture()  — one small JPEG of the program scene (what viewers see), for the
//                         install's own processes (GET /obs/program-picture, internal)
//
// Resilient by design: if OBS is down — or the module is off — every method returns quietly
// rather than throwing; a missing OBS must never crash an alert. Scene-item ids are resolved by
// NAME at use time (and cache-invalidated on every reconnect) so the calls survive OBS scene
// edits. Never rename a scene or source here without renaming it in OBS.

'use strict';
const { OBSWebSocket } = require('obs-websocket-js');
const { createEpisodeLog } = require('./episode-log');
const { instanceConfig } = require('./instance-config');
const { rig } = require('./rig');

// Instance key obs.url (env OBS_WS_URL), read at start(). Unset = no OBS WebSocket at all: the
// module then works through the rig page alone (rig.js), which is the path for an
// install whose server cannot reach OBS. Set = this bridge connects there as well.
let URL = null;
// Instance key obs.password (env OBS_WS_PASSWORD, else the stored credential), read at every
// connect attempt — a saved password applies at the next reconnect.
const password = () => instanceConfig.get('obs.password') || '';
// Instance key obs.audioScene (env OBS_AUDIO_SCENE), read at use time: the scene that holds the
// alert sound sources.
const audioScene = () => instanceConfig.get('obs.audioScene') || 'Audio';
// The names below are the install's own (instance keys obs.soundSource / obs.botScene /
// obs.botSource / obs.botShowScene), read at use time so a saved name applies at once. Each one
// unset switches off only what it drives, without a log line: no sound source = no alert sound,
// no avatar scene or source = no avatar toggling, no always-on scene = visible only while speaking.
const soundSources = () => instanceConfig.get('obs.soundSource') || [];
const botScene = () => instanceConfig.get('obs.botScene') || null;
const botSource = () => instanceConfig.get('obs.botSource') || null;
const botShowScene = () => instanceConfig.get('obs.botShowScene') || null;
const RECONNECT_MS = 5000;
const SOUND_RETRIGGER_MS = 80;

const obs = new OBSWebSocket();
let started = false;       // the module is on and start() ran
let connected = false;
let reconnectTimer = null;
let currentScene = null;   // last known OBS program scene
let speaking = false;      // TTS active or queued (set by tts.js via setSpeaking)
const sceneChangeCbs = new Set();
const itemIdCache = new Map(); // `${scene}\u0000${source}` → sceneItemId

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// OBS is closed most of the day. The retry cadence below stays at RECONNECT_MS
// so OBS attaches seconds after it opens — only the LOG is rationed: the first
// failure of an outage, then one summary per ten minutes (episode-log.js).
const connectLog = createEpisodeLog({ everyMs: 600_000 });

async function connect() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  try {
    await obs.connect(URL, password() || undefined);
    // 'Identified' fires inside connect(); mark ready here.
    connected = true;
    itemIdCache.clear();
    connectLog.end();
    console.log(`[obs] connected ${URL}`);
    syncScene(); // enforce the avatar's presence for the current scene on (re)connect
    syncStreamState(); // a stream signal already running counts from its own start
  } catch (err) {
    connected = false;
    const { log, suppressed } = connectLog.note();
    if (log) {
      console.warn(`[obs] connect failed (${err.message}); retrying every ${RECONNECT_MS}ms`
        + (suppressed ? ` — ${suppressed} more attempts since the last line` : ' — further failures are summarised every 10 min'));
    }
    scheduleReconnect();
  }
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, RECONNECT_MS);
}

obs.on('ConnectionClosed', () => {
  if (connected) console.warn('[obs] connection closed');
  connected = false;
  itemIdCache.clear();
  scheduleReconnect();
});
obs.on('ConnectionError', (err) => {
  // While disconnected this fires once per failed attempt with the same text
  // connect()'s own catch reports — say it only for an ESTABLISHED connection.
  if (connected) console.warn('[obs] connection error:', err?.message || err);
});
// The encoder's output (the stream signal) for the stream clock (stream-clock.js): a start or stop
// as it happens, and on connect a start already running (now − its duration).
const streamStateCbs = new Set();
/** OBS's StreamStateChanged event → { active, at } (ms), or null for the in-between states. */
function encoderReport(event, at) {
  if (event?.outputState === 'OBS_WEBSOCKET_OUTPUT_STARTED') return { active: true, at };
  if (event?.outputState === 'OBS_WEBSOCKET_OUTPUT_STOPPED') return { active: false, at };
  return null;
}
function reportStreamState(s) {
  if (!s) return;
  for (const cb of streamStateCbs) { try { cb(s); } catch (e) { console.warn('[obs] streamState cb:', e.message); } }
}
obs.on('StreamStateChanged', (event) => reportStreamState(encoderReport(event, Date.now())));
async function syncStreamState() {
  try {
    const st = await obs.call('GetStreamStatus');
    const duration = Number(st?.outputDuration);
    if (st?.outputActive) reportStreamState({ active: true, at: Date.now() - (Number.isFinite(duration) && duration > 0 ? duration : 0) });
  } catch (err) {
    console.warn('[obs] GetStreamStatus failed:', err.message);
  }
}
function onStreamState(cb) { streamStateCbs.add(cb); return () => streamStateCbs.delete(cb); }

obs.on('CurrentProgramSceneChanged', ({ sceneName }) => {
  currentScene = sceneName;
  applyAvatarPresence(); // show on the always-on scene, hide elsewhere (unless speaking)
  for (const cb of sceneChangeCbs) { try { cb(sceneName); } catch (e) { console.warn('[obs] sceneChange cb:', e.message); } }
});

async function itemId(scene, source) {
  const key = `${scene}\u0000${source}`;
  if (itemIdCache.has(key)) return itemIdCache.get(key);
  const { sceneItemId } = await obs.call('GetSceneItemId', { sceneName: scene, sourceName: source });
  itemIdCache.set(key, sceneItemId);
  return sceneItemId;
}

async function setEnabled(scene, source, enabled) {
  if (!connected) {
    if (started && URL) console.warn(`[obs] not connected; skip setEnabled ${scene}/${source}`);
    return false;
  }
  try {
    const sceneItemId = await itemId(scene, source);
    await obs.call('SetSceneItemEnabled', { sceneName: scene, sceneItemId, sceneItemEnabled: enabled });
    return true;
  } catch (err) {
    itemIdCache.delete(`${scene}\u0000${source}`); // maybe the source was renamed/moved
    console.warn(`[obs] setEnabled ${scene}/${source}=${enabled} failed: ${err.message}`);
    return false;
  }
}

// One name from the list, at random, never the one picked last (with one name, that name every
// time). Null for an empty list. `random` returns [0, 1), as Math.random does.
function pickSound(names, last, random = Math.random) {
  if (!names.length) return null;
  const pool = names.length > 1 ? names.filter((n) => n !== last) : names;
  const from = pool.length ? pool : names;
  return from[Math.floor(random() * from.length)];
}
let lastSound = null;

// Retrigger the alert sound: hide the media source, then re-show it (OBS replays
// a media source from the start when it becomes active). Matches dispatch.cs.
async function playSound() {
  const source = pickSound(soundSources(), lastSound);
  if (!source) return false;
  lastSound = source;
  if (!connected) {
    if (started && URL) console.warn('[obs] not connected; skip playSound');
    return false;
  }
  const scene = audioScene();
  await setEnabled(scene, source, false);
  await sleep(SOUND_RETRIGGER_MS);
  return setEnabled(scene, source, true);
}

// ── Bot avatar presence ─────────────────────────────────────────────────────
// The rig page draws its own avatar from the same latch (rig.setSpeaking), so both follow one
// speaking state.
// Visible when on the always-on scene OR while speaking. tts.js flips `speaking` for the
// whole speech queue (true on first enqueue, false when the queue drains) so the
// avatar stays up across queued alerts/AI turns instead of flickering per-turn.
function avatarShouldShow() {
  const show = botShowScene();
  return (show !== null && currentScene === show) || speaking;
}
function applyAvatarPresence() {
  const scene = botScene();
  const source = botSource();
  if (!scene || !source) return Promise.resolve(false);
  return setEnabled(scene, source, avatarShouldShow());
}
function setSpeaking(s) {
  speaking = !!s;
  rig.setSpeaking(speaking);
  return applyAvatarPresence();
}
// Resolve the current scene then enforce presence (used on connect/reconnect).
async function syncScene() {
  const s = await getCurrentScene();
  if (s != null) currentScene = s;
  return applyAvatarPresence();
}

async function getCurrentScene() {
  // Without the WebSocket, the scene the rig page last reported (null when none is connected).
  if (!connected) return rig.currentScene();
  try {
    const r = await obs.call('GetCurrentProgramScene');
    // Field name varies by obs-websocket version (currentProgramSceneName in 5.x).
    return r.currentProgramSceneName ?? r.currentProgramScene ?? r.sceneName ?? null;
  } catch (err) {
    console.warn('[obs] getCurrentScene failed:', err.message);
    return null;
  }
}

function onSceneChange(cb) { sceneChangeCbs.add(cb); return () => sceneChangeCbs.delete(cb); }

// ── The program picture ────────────────────────────────────────────────────
// One picture of what viewers see: OBS renders the CURRENT PROGRAM scene, by the name OBS itself
// reports at that moment (never a display capture or a source named in settings), about 640 px
// wide, as JPEG. Nothing is stored: the last picture is held 10 s so several replies in a row share
// it, and a caller waits at most 700 ms; no picture in time is null, never an error.
const PICTURE_WIDTH = 640;
const PICTURE_QUALITY = 70;
const PICTURE_TTL_MS = 10_000;
const PICTURE_BUDGET_MS = 700;
let picture = null;        // { at, mediaType, data (base64) }
let pictureTaking = null;  // the one OBS request in flight

async function takePicture() {
  const r = await obs.call('GetCurrentProgramScene');
  const scene = r.currentProgramSceneName ?? r.sceneName ?? null;
  if (!scene) return null;
  const shot = await obs.call('GetSourceScreenshot', {
    sourceName: scene, imageFormat: 'jpg', imageWidth: PICTURE_WIDTH, imageCompressionQuality: PICTURE_QUALITY,
  });
  const m = /^data:image\/jpe?g;base64,(.+)$/s.exec(String(shot?.imageData || ''));
  if (!m) return null;
  picture = { at: Date.now(), mediaType: 'image/jpeg', data: m[1] };
  return picture;
}

/** The program picture, or null (OBS not connected, no answer within the budget, or a failure). */
async function programPicture({ budgetMs = PICTURE_BUDGET_MS } = {}) {
  if (!connected) return null;
  if (picture && Date.now() - picture.at < PICTURE_TTL_MS) return picture;
  if (!pictureTaking) {
    pictureTaking = takePicture()
      .catch((e) => { console.warn('[obs] program picture failed:', e.message); return null; })
      .finally(() => { pictureTaking = null; });
  }
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r(null), budgetMs); timer.unref?.(); });
  try { return await Promise.race([pictureTaking, late]); } finally { clearTimeout(timer); }
}

/** GET /obs/program-picture (internal): `{ picture: { at, mediaType, data } | null }`. */
function registerPictureRoutes(app, { requireInternal, wrap }) {
  app.get('/obs/program-picture', requireInternal, wrap(async (_req, res) => {
    res.json({ picture: await programPicture() });
  }));
}

// The rig page's scene reports feed the same callbacks (the timer's pause scene), but only while the
// WebSocket is not connected — with both, OBS's own event is the one source.
rig.onSceneChange((name) => {
  if (connected) return;
  currentScene = name;
  for (const cb of sceneChangeCbs) { try { cb(name); } catch (e) { console.warn('[obs] sceneChange cb:', e.message); } }
});

/** Switch the module on (the starter in index.js calls this when `modules.obs` is on): the rig
 *  page's socket opens, and with an OBS address set the WebSocket bridge starts connecting (safe if
 *  OBS is closed — it retries). Idempotent. */
function start() {
  if (started) return;
  started = true;
  rig.start();
  URL = instanceConfig.get('obs.url') || null;
  if (URL) connect();
  else console.log('[obs] no OBS WebSocket address (obs.url) — the rig page is the only path to OBS');
}

module.exports = {
  start, playSound, pickSound, setSpeaking, getCurrentScene, onSceneChange, onStreamState, encoderReport,
  programPicture, registerPictureRoutes,
  /** The Credentials page's OBS check: the live connection's state (connect() authenticates
   *  with the password, so "identified" is the password working). */
  isConnected: () => connected,
  config: {
    get URL() { return URL; }, get audioScene() { return audioScene(); },
    get soundSource() { return soundSources(); }, get botScene() { return botScene(); },
    get botSource() { return botSource(); }, get botShowScene() { return botShowScene(); },
  },
};
