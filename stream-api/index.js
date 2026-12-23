const express  = require('express');
const http     = require('http');
const fs       = require('fs');
const path     = require('path');
const { Pool } = require('pg');
const { maskBlacklist, startOverrideRefresh } = require('./blacklist');

// ── Local env file ──────────────────────────────────────────────────────────
// Loads KEY=VALUE lines from a sibling `.env` (owned by the service user, 0600)
// into process.env without overriding values already set by systemd. Keeps the
// shared secret out of the root-owned systemd unit and out of git.
(function loadDotEnv() {
  try {
    const envPath = path.join(__dirname, '.env');
    if (!fs.existsSync(envPath)) return;
    for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      const eq = s.indexOf('=');
      if (eq < 0) continue;
      const key = s.slice(0, eq).trim();
      let val = s.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
        val = val.slice(1, -1);
      if (!(key in process.env)) process.env[key] = val;
    }
  } catch (e) { console.warn('[env] could not read .env:', e.message); }
})();

// Alert-system modules. Required AFTER loadDotEnv() because obs.js/tts.js read
// their config (OBS password, ElevenLabs key/voices) at module-load time.
const economics = require('./economics');
const obs = require('./obs');                       // OBS bridge — connects only when the `obs` module starts
const tts = require('./tts');                       // ElevenLabs speech
const { createSupportBar } = require('./supportbar');
const { createSponsors } = require('./sponsors');    // Fund-the-Night credit pool + clock badges (leaf)
const { createMoney, makeRecordSupport, makeRecordUnpriced, makePersistEventCard, COIN_KINDS } = require('./money');
// Currency spends are spectacle, not support: their
// historical support_events rows are excluded
// from EVERY fold of the table. One list, derived from the policy, handed down
// by this composition root so the leaves never learn the policy themselves.
const SPEND_EVENT_TYPES = [...COIN_KINDS];
const { createMoneyBus, subscribeSponsors } = require('./money-bus');
const { createAlert, cleanForTTS } = require('./alert');
const { createTimer } = require('./timer');
const { createPoll, registerPollRoutes } = require('./poll');
const { registerPaymentWebhooks, startStreamlabs } = require('./webhooks');
const { createModules } = require('./modules');
const { createSounds } = require('./sounds');          // coin-store sound alerts (gated)

// This install's site plugin (plugins.js — the one seam to owner/): the parts that are the
// install's own. Absent in the public export; a broken one fails here, at boot.
const owner = require('./plugins').loadOwnerPlugin();
// One plain line either way: no plugin is the normal state of an install, not an alarm.
console.log(`[plugins] site plugin: ${owner ? owner.id : 'none'}`);

// Internal-caller auth (auth.js): shared-secret OR internal-IP trust, fail-closed
// enforcement, and the enforce-without-secret startup fatal. createAuth
// exits the process itself when the config is the known-bad trap state.
const { createAuth } = require('./auth');
const { requireInternal, requireSecret, isInternalUpgrade, STREAM_API_SECRET } = createAuth();

// ── Database ──────────────────────────────────────────────────────────────
if (!process.env.DB_PASSWORD) { console.error('[FATAL] DB_PASSWORD not set'); process.exit(1); }

// Bounded connection + statement timeouts (db-pool.js says why each): a hung database must
// answer 503, never hold a request — or a money hold — open forever.
const { poolOptions, apiErrorHandler } = require('./db-pool');
const pool = new Pool(poolOptions(process.env));

pool.on('error', (err) => console.error('[DB] Unexpected pool error:', err.message));

// The webhook output (webhook-out.js, the `webhooks` module): alerts, the stream's start and end and
// the timer's edges, sent as signed POSTs. Built here so the timer, the lifecycle and the alerts can
// hand to it; it sends nothing until the module starts (its starter below).
// Deliveries (deliveries.js, migration v204): every outward action's result in one table; its
// minute sweep is the one place a failing or recovered path is pushed (notify.js).
const deliveries = require('./deliveries').createDeliveries({ pool, notify: (...a) => require('./notify.js').notify(...a), notifyEnabled: () => require('./notify.js').enabled(), coolingDown: (k) => require('./notify.js').coolingDown(k) });
deliveries.start();
// The after-stream checks (stream-checks.js, migration v206): every 15 minutes while live and once
// after the end; a failing check pushes once per stream. The site plugin adds its own checks.
const streamChecks = require('./stream-checks').createStreamChecks({
  pool, notify: (...a) => require('./notify.js').notify(...a), extraChecks: owner?.streamChecks || [],
});
streamChecks.start();
const { createWebhookOut } = require('./webhook-out');
const webhookOut = createWebhookOut({ pool, recordDelivery: deliveries.record });
// PeerTube (peertube.js, the `peertube` module): the sign-in and the sweep that places recordings on
// each stream's timeline; nothing runs until the module starts (its starter below).
const { createPeerTube } = require('./peertube');
const peertube = createPeerTube({ pool });
// The stream clock (stream-clock.js): the stream signal from the encoder (obs.js), and the sweep that
// keeps each platform's reported start and end of its recordings. Every install runs it; it starts
// with the settings layer's first load (below).
const { createStreamClock } = require('./stream-clock');
const streamClock = createStreamClock({ pool });
obs.onStreamState((s) => (s.active ? streamClock.encoderStarted(s.at) : streamClock.encoderStopped(s.at)));
// The hearing (recording-hearing.js, with the captions module): a PeerTube recording placed on the
// clock by its own sound laid over the stream's sound print; ffmpeg is looked for once, here.
const { createRecordingHearing } = require('./recording-hearing');
const hearing = createRecordingHearing({ pool, peertube });
// The boot-time first reads (content, timer → sponsors, support bar, poll), each already caught.
// Held so the drain can let them finish before ending the pool: without that, a stop in the first second
// prints "[sponsors] init failed: Cannot use a pool after calling end on the pool".
const bootLoads = [];

// ── App ───────────────────────────────────────────────────────────────────
const app    = express();
app.disable('x-powered-by');
const server = http.createServer(app);
// The drain's first step (keepalive-drain.js): the voice queue stops and plays its kept paid lines
// while the listener is still open, then the listener closes and every answer is `Connection: close`.
const beginDrain = require('./keepalive-drain').drainStart(server, tts);
// Live subtitles (captions.js, the `captions` module): its route reads its own body, at most 64 KB,
// before the app's parser below. Answers 404 past the parser while the module is off.
const { createCaptions, captionsBodyLimit } = require('./captions');
app.use('/captions/events', captionsBodyLimit);
// After-stream subtitles (recording-subtitles.js, with the captions module): the transcriber's token
// first, then its own body of at most 8 MB.
const { createRecordingSubtitles, subtitlesBodyLimit } = require('./recording-subtitles');
app.use('/recordings/subtitles', subtitlesBodyLimit((req, res, next) => captions.requireCaptionsToken(req, res, next)));
// A stream's sound print (recording-print.js, with the captions module): the same token first, then
// its own body of at most 16 MiB.
const { createRecordingPrint, printBodyLimit } = require('./recording-print');
app.use('/recordings/print', printBodyLimit((req, res, next) => captions.requireCaptionsToken(req, res, next)));
// Capture the raw body (for the Patreon webhook's HMAC). Harmless for the
// internal JSON routes.
app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
// Ko-fi is the ONLY form-encoded caller (a single `data` field), so the
// urlencoded parser is scoped to its webhook. A global parser would be a CSRF
// surface: a browser running ON an internal host is 127.0.0.1 to
// requireInternal, and a hostile page can fire form-encoded POSTs without a
// CORS preflight — with no global parser those bodies never parse. (app.use is invisible to routeSurface.js, so the frozen route table
// is unchanged; inline middleware on the route itself WOULD change it.)
app.use('/webhook/kofi', express.urlencoded({ extended: false }));
// Express 5 leaves req.body undefined when no parser ran (a GET, no body, another content type);
// Express 4 gave {}. The handlers read req.body as an object, so keep the empty object they expect.
app.use((req, _res, next) => { if (req.body === undefined) req.body = {}; next(); });

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ── Aggregate refresh (aggregates.js) — single-flight + coalesced.
//    The interval drives the wrapper, never the raw rebuild.
const { createAggregates } = require('./aggregates');
// The site plugin's step after each rebuild (its scoring labels); none without a plugin.
const { requestAggregateRefresh, start: startAggregates, stop: stopAggregates } = createAggregates({
  pool, afterAggregates: owner?.afterAggregates ?? null,
});
startAggregates();

// Mod-curated blocklist re-grades, refreshed in the BACKGROUND so
// classify() stays synchronous on the ingest hot path. Until the first load
// succeeds the shipped list is in force — the strict end, which is the correct
// way for a slur filter to fail. A /whitelist lands here within 60s; the web
// runtime applies its own copy immediately on write.
startOverrideRefresh({ pool });

// ── Identity (identity.js): canonical resolution, merge cascade, pronouns/tz.
//    resolveOrCreate sits upstream of the money ledger AND chat ingest — see
//    identity.js's module header before touching anything it wires.
const { createIdentity } = require('./identity');
const identity = createIdentity({ pool, requestAggregateRefresh });
const { resolveOrCreate, resolveCanonical, pronounsFor, personLocalTime } = identity;
// Pronouns (pronouns.js): the one parser + writer for every way they are set, and
// the per-person cache chat.js reads for each frame's ♂ ♀ ⚲.
const { createPronouns } = require('./pronouns');
const pronouns = createPronouns({ pool, resolveCanonical, resolveOrCreate });

// ── WebSocket hub (ws-hub.js): capped broadcast-only socket, msgBuffer +
//    history replay, redaction, heartbeat reaping.
const { createWsHub } = require('./ws-hub');
// `wss` is taken so shutdown() can terminate the long-lived clients — without
// that, server.close() never settles (see the shutdown block at the bottom).
const { wss, msgBuffer, broadcast, broadcastAlert, sendInternal, bufferPush, bufferReplace, redactBuffered, touchBuffered, routeUpgrade } = createWsHub({
  server,
  isInternalUpgrade,
  // State frames pushed to every client on connect, after `history` — so an
  // overlay that (re)loads paints now, not on the next heartbeat (15s for the
  // timer, up to 60s for the credit line). Late-bound
  // on purpose: `timer` and `sponsors` are constructed below; a connection
  // before then hits the TDZ and ws-hub skips that frame (try/catch).
  connectFrames: [
    () => timer.snapshot(),
    () => sponsors.currentFrame(),
    // The streamer's highlighted message (chat-mod.js /chat/spotlight) — in memory, so a
    // reloaded OBS source or a late-opening tab must be told on connect.
    () => chatMod.spotlightFrame(),
    // Each platform's public live state (platform-states.js), so a page that opens mid-stream knows
    // which platforms are live before the poller's next tick.
    () => platformStates.frame(),
    // The subtitles' current words (captions.js); null while nothing is showing.
    () => captions.connectFrame(),
  ],
});
// Live subtitles (captions.js): nothing is kept but the words showing now, in memory; it receives
// nothing until the module starts (its starter below).
// Its translation prompt is the install's own (content, built below; read at call time) or the slot's default.
// Finished lines are kept while live (stream.live_lines) and sent to the internal sockets only.
// A chat message the streamer reads aloud (read-aloud.js) becomes the highlight as his click would
// (chat-mod.js autoSpotlight; `chatMod` is built below and called only once a POST arrives).
const captions = createCaptions({
  broadcast, sendInternal, pool, prompt: () => content.get('prompt.captions.translate'),
  messages: () => msgBuffer, onRecognised: (platform, messageId) => chatMod.autoSpotlight({ platform, messageId }),
});
// A stream's whole transcript, once after it: a subtitle track on each of its recordings; an English
// one is first made a reading text and translated (after-stream-text.js), on the install's own
// prompts (content, read at call time) or the slots' defaults.
const recordingSubtitles = createRecordingSubtitles({
  pool, peertube, recordDelivery: deliveries.record,
  readingPrompt: () => content.get('prompt.captions.reading'), translatePrompt: () => content.get('prompt.captions.translate'),
});
// A stream's sound print, kept for placing its recordings by their sound (`onKept`: what runs once one
// is kept).
const recordingPrint = createRecordingPrint({ pool, onKept: (id) => hearing.hearStream(id) });
// The rig page's socket (rig.js, part of the obs module): its own path on the same port. Its key is
// derived from this process's secret; it answers 404 until the obs module starts.
const { rig } = require('./rig');
const rigSink = require('./rig-sink');
rig.init({ secret: STREAM_API_SECRET });
routeUpgrade(rig.PATH, rig.handleUpgrade);

// ── Stream lifecycle (lifecycle.js): sessions, viewer snapshots, heartbeat
//    liveness (liveState), /stream/current, and the support-reminder bubble.
// The instance settings layer: owner of site.instance_* and the /config
// routes. Modules read it through its process singleton at call time, so wiring it here —
// after the pool and the socket exist — is early enough; until its first load lands they
// answer from env and defaults, exactly as process.env did.
const { instanceConfig } = require('./instance-config');
// The AI wrapper (ai.js): the slot registry, routing and usage.
const { ai } = require('./ai');
instanceConfig.init({
  pool, sendInternal,
  notify: (...a) => require('./notify.js').notify(...a),
  onAiReport: (pkg, body) => ai.acceptReport(pkg, body),
  writeGuard: (key, value) => ai.writeGuard(key, value),
  localChecks: {
    obs: () => (obs.isConnected() ? { ok: true, code: 'connected' } : { ok: false, code: 'not_connected' }),
    ...(owner?.localChecks || {}),
  },
});
instanceConfig.registerConfigRoutes(app, { requireSecret, wrap });
ai.registerAiRoutes(app, { requireSecret, wrap });
// Instance content (content.js): prompt overrides, the bot's behavior file, the help desk's
// reference text. stream-api is its one writer; the other processes read it over /content.
const { createContent } = require('./content');
const { parseBotBehavior } = require('./instanceSchema.generated.js');
const content = createContent({
  pool, sendInternal,
  slotKnown: async (id) => (await ai.slotInfo(id))?.kind === 'chat' || ai.promptKnown(id),
  validators: { 'bot.behavior': (body) => { const r = parseBotBehavior(body); return r.ok ? null : r.error; } },
});
content.registerContentRoutes(app, { requireSecret, wrap });
bootLoads.push(content.load().catch((e) => console.warn(`[content] first load failed: ${e.message} — read again on the first request`)));
// `memory` is built further down; the stats hook is late-bound and runs only on a /ai/routes read.
// Held in bootLoads: it writes the plugin slots, so a stop in the first second must wait for it.
bootLoads.push(instanceConfig.ready.then(() => ai.start({ pool, memoryStats: () => memory.stats() })).catch((e) => console.warn(`[ai] start failed: ${e.message}`)));
// The old price env names are no longer read: one line when one is still set and the table is not.
instanceConfig.loaded.then(() => {
  const line = require('./economics').legacyCountsAsEnvWarning(process.env, instanceConfig.get('money.countsAs'));
  if (line) console.warn(line);
}).catch(() => {});
// The stream clock's sweep reads the YouTube and Twitch keys from the settings layer: after its first load.
instanceConfig.ready.then(() => { if (!shuttingDown) streamClock.start(); }).catch(() => {});

// Per-platform liveness (platform-states.js): stream-ingest's poller posts every platform's state
// each tick; the public cut of it rides /stream/current (`liveness`) and the platformStates frame.
const { createPlatformStates } = require('./platform-states');
// Each report also feeds the platform-offline watcher (platform-offline.js), built below once the
// lifecycle exists; a report only arrives after boot, so the late binding is always set by then.
const platformStates = createPlatformStates({ broadcast, onReport: (...a) => platformOffline.observe(...a) });
platformStates.registerRoutes(app, { requireInternal, wrap });

const { createLifecycle } = require('./lifecycle');
// The go-live event's one emitter (go-live.js): stream.go_live_events, read by the website.
const { createGoLive } = require('./go-live');
const goLive = createGoLive({ pool });
const lifecycle = createLifecycle({
  pool, broadcast,
  getLiveness: () => platformStates.snapshot(),
  // A stream starting re-keys the credit pool's weight split (last stream's
  // cohort → 0.25×); without this a night opened BEFORE going live keeps last
  // stream's funders at full weight all evening.
  // Same guard as money.js's rebuildSponsorPool; `sponsors` is built below.
  // The go-live event (go-live.js) is recorded here too: one row per stream, never per session.
  onStreamStart: (streamId) => {
    webhookOut.emit('stream.start', { streamId: streamId || null });
    captions.resetSpend(); // the subtitle translation's cap counts per stream
    return Promise.all([
      goLive.record(streamId),
      streamClock.sessionStarted(streamId), // an encoder start just before the row counts for it
      Promise.resolve(sponsors.reset()).catch((e) => console.warn('[sponsors] reset on stream start:', e.message)),
    ]);
  },
  // The site plugin's stream-end hook (e.g. a bot forced 'on' goes back to following the
  // stream); no plugin = nothing to do.
  onStreamEnd: (streamId) => {
    webhookOut.emit('stream.end', { streamId: streamId || null });
    peertube.streamEnded(); // nothing while the module is off
    streamClock.streamEnded(); // the recordings' reported times
    return owner?.onStreamEnd?.();
  },
});
const { liveState } = lifecycle;
const platformOffline = require('./platform-offline').createPlatformOffline({
  notify: (...a) => require('./notify.js').notify(...a), openStreamId: lifecycle.openStreamId,
});
lifecycle.registerLifecycleRoutes(app, { requireInternal, wrap });

// ── Money plumbing (money.js): the ledger writer + card persistence, created
//    ahead of the alert stack that takes them as deps (logSupport/persistCard).
// `onReversed`: a late credit that took back a refund held for it (money.js, v156) rebuilds the
// sponsor pool from the ledger — same guard as money.js's rebuildSponsorPool; `sponsors` is built below.
const recordSupport = makeRecordSupport({ pool, resolveOrCreate, liveState, onReversed: () => sponsors.reset() });
const recordUnpriced = makeRecordUnpriced({ pool, liveState }); // payments the ledger cannot price
const persistEventCard = makePersistEventCard(pool);

// Speech is off until the install switches it on (instance key tts.enabled, Admin Panel → Voice;
// env ALERT_TTS_ENABLED still overrides). tts.enabled() is the one reading of it: alerts get a
// speaker that asks it per line, money.js asks it for paid read-aloud and /speak.
const spokenAlerts = { speak: (turn) => (tts.enabled() ? tts.speak(turn) : undefined) };

// Stream timer — server-authoritative + persistent (stream.timer_state). Created
// before the support bar so take-home $ can credit time via earnTime→addMoney.
// `getBarTotal` closes over `supportBar`, which is declared BELOW. That is
// deliberate and safe: the arrow only runs when a timerState frame is built,
// long after both exist. Do NOT "fix" it into a direct reference — supportBar
// already depends on timer through earnTime, so that would be a real cycle.
const timer = createTimer({
  broadcast, obs, pool, outputs: webhookOut,
  getBarTotal: () => supportBar.getTotal(),
});
// Held, not just fired: sponsors.init() below chains off it (see there), and so does everything that
// can take money or a timer action — the HTTP listener, the Streamlabs socket and the kept money
// events' replay: the load proves the timer's columns exist (timer.js init), and on a database
// without them the process exits with one line naming the migration before any of those start.
// A failed init() is loud and alerting, not survived quietly: the clock goes on (it saves from the
// moment its row is in memory, timer.js init), but the start-up after the read did not finish.
const timerReady = timer.init().catch((e) => {
  console.error(`[timer] init FAILED after the read (the clock saves; check its time): ${e.message}`);
  require('./notify.js').notify('timer.init-failed', 'Timer start-up failed',
    'timer.init() threw after the row was read: check the clock in the Mod Panel', { critical: true });
});

// ── Night liveness (night-liveness.js): a sustained outage during an active
// night must FREEZE it — timer.pauseRetroactive() — rather than let the
// running clock keep spending funded time nobody actually streamed.
// `getLive` rides the SAME heartbeat liveness `/stream/current` already
// computes (lifecycle.liveState()); when it says not-live, the fallback query
// below finds the most honest retroactive anchor: the last provable proof of
// life for the most recent session — the latest viewer-snapshot heartbeat, or
// (only when NO snapshot exists at all) the session's ended_at, or null for a
// cold start with no session at all.
const { createNightLiveness } = require('./night-liveness');
const nightLiveness = createNightLiveness({
  timer,
  getLive: async () => {
    const state = await liveState();
    if (state.live) return { live: true, lastLiveMs: null };
    // PLAIN COALESCE, not GREATEST. `ended_at` is written by
    // lifecycle.liveState()'s own self-heal at DETECTION time — up to 10
    // minutes after the true drop (a 10-min heartbeat-staleness window past a
    // 10-min start grace) — while the latest viewer_snapshots row is a
    // precise, minute-granularity proof of life. GREATEST(snapshot, ended_at)
    // would prefer the LATER but LESS accurate ended_at whenever it has
    // already been stamped, under-refunding the outage by exactly the
    // detection delay — the harm this whole task exists to prevent.
    // COALESCE only reaches for ended_at when no snapshot exists at all (a
    // session with no viewer poll yet). This module's own poll/debounce
    // cadence (30s / 120s, well under the 10-min self-heal) means the fallback
    // query normally runs before ended_at is even set — but if intervalMs or
    // debounceMs are ever tuned close to or past 10 minutes, ended_at could be
    // stamped before this query runs; COALESCE still prefers the snapshot in
    // that case (it only falls through when the snapshot is genuinely absent).
    const r = await pool.query(
      `SELECT COALESCE(
                (SELECT MAX(recorded_at) FROM stream.viewer_snapshots
                  WHERE stream_id = s.stream_id),
                s.ended_at
              ) AS last_live
         FROM stream.sessions s ORDER BY s.started_at DESC LIMIT 1`
    );
    const lastLive = r.rows[0]?.last_live;
    return { live: false, lastLiveMs: lastLive ? new Date(lastLive).getTime() : null };
  },
});
// Nothing touches the clock before its load: the scene sync, the heartbeat, the edges and the
// watchdog start once timer.init() has resolved.
timerReady.then(() => {
  if (shuttingDown) return;
  timer.wireScenePause(); // the marathon pauses on the pause scene (timer.pauseScene); a night ignores scenes
  timer.startHeartbeat();  // periodic resync of (re)connecting overlays + the failed-save retry
  timer.startEdges();      // timer.low / timer.recovered / timer.zero to the webhook output, once per crossing
  nightLiveness.start();
});

// Fund-the-Night: sponsor credit pool + clock badges (sponsors.js). Depends
// only on `timer` (already constructed above) + its own DB reads; it hears
// about money through the money bus below.
const sponsors = createSponsors({
  pool, broadcast, timer, excludeEventTypes: SPEND_EVENT_TYPES,
  getStreamId: async () => (await liveState()).streamId || null,
});
// CHAINED off timer.init(), not fired alongside it. The replay reads the
// night through `timer.snapshot()` (the no-night branch quotes the legacy
// usdPerHour) and through `stream.timer_state` — and until timer.init()
// resolves, the timer is still holding its coded DEFAULTS, so a race here
// prices an active night's whole cohort against a night that isn't loaded yet.
bootLoads.push(timerReady
  .then(() => sponsors.init())
  .catch((e) => console.warn('[sponsors] init:', e.message)));
sponsors.startHeartbeat();

// The money bus (money-bus.js): the bar banks, broadcasts and credits time, THEN publishes to
// whoever listens — the sponsor pool here. Each listener is
// guarded on its own, so one consumer's failure cannot cost another's.
const moneyBus = createMoneyBus();
const supportBar = createSupportBar({
  pool, broadcast, excludeEventTypes: SPEND_EVENT_TYPES,
  getStreamId: async () => (await liveState()).streamId || null,
  earnTime: (takeHome) => timer.addMoney(takeHome), // $ → countdown seconds (capped)
  notionalFor: (usd) => timer.convertNotional(usd),  // $ → NOTIONAL seconds (uncapped curve value)
  onAdd: moneyBus.publish,
});
bootLoads.push(supportBar.init().catch((e) => console.warn('[supportbar] init:', e.message)));
subscribeSponsors(moneyBus, sponsors);

// The money hold (money-hold.js; the journal: config/money-journal.mjs): while an update has the
// front door closed, every money ingress keeps its verified events on disk instead of the ledger,
// and they are applied once the door opens. Off unless the bundle sets BB_DOOR_DIR and
// BB_MONEY_JOURNAL_DIR (install/compose.yaml).
const moneyHold = require('./money-hold').createMoneyHold();

const alert = createAlert({
  holding: moneyHold.holding,
  settingsLoaded: instanceConfig.loaded, // subs and memberships are priced from a setting
  broadcast, bufferPush, supportBar, obs,
  // The on-stream alert goes to the alert overlay even when it fires before the overlay is back
  // (after a restart, or as the front door opens after an update): ws-hub.js broadcastAlert.
  showAlert: broadcastAlert,
  outputs: webhookOut,
  tts: spokenAlerts,
  logSupport: recordSupport,
  logUnpriced: recordUnpriced,
  persistCard: persistEventCard,
  maskBlacklist, // external-platform alerts were reaching TTS/OBS/chat unmasked
  // "+0" on a locked marathon needs explaining — but a GOLD night is also
  // `locked` (timer.js atCeiling()) and is not an ending, so
  // marathonEnded must read false while a night is active, whatever the
  // legacy `locked` bit says.
  timerLocked: () => { const s = timer.snapshot(); return s.locked && !s.night.active; },
});

// A paid read-aloud answered spoken, or a paid sound clip accepted, that then does not play: web gives
// its coins back.
const refundUnplayed = require('./refund-unplayed').createRefundUnplayed({ record: deliveries.record });
tts.setRefundUnplayed(refundUnplayed);
// Coin-store sound alerts (SOUNDS_ENABLED-gated; empty manifest = disabled).
const sounds = createSounds({ refund: refundUnplayed });

// Cross-platform polls (poll.js): web card taps + platform
// number-votes tally into one poll; card + updates ride the public WS.
const pollEngine = createPoll({ broadcast, bufferPush, pool, persistCard: persistEventCard });
bootLoads.push(pollEngine.init().catch((e) => console.warn('[poll] init:', e.message)));

// ── Money routes (money.js): /support, /alert, /speak, /support-bar/reset,
//    /timer/*, /chat/event (KIND_POLICY accounting), /tts/status,
//    /sounds/manifest, /overlay/sticker. See money.js's header — the
//    accounting model is the most consequential invariant in the repo.
const money = createMoney({
  pool, economics, alert, supportBar, timer, tts, sounds, cleanForTTS,
  persistEventCard, maskBlacklist,
  broadcast, bufferPush, bufferReplace, ttsEnabled: tts.enabled,
  // /timer/night's `start` and /support-bar/reset rebuild the credit pool —
  // it is night-scoped state, not stream-lifetime state (sponsors.reset).
  sponsors,
  // POST /support/reconcile credits an unpriced payment through the same ledger writer, and moves
  // the live bar when the payment's stream is the one live now.
  recordSupport,
  getStreamId: async () => (await liveState()).streamId || null,
  hold: moneyHold,
});
money.registerMoneyRoutes(app, { requireInternal, requireSecret, wrap });

// ── Chat ingest + native chat (chat.js): /chat, /chat/native (shared
//    send-to-all dedup state), scoring patches. The hot path.
const { createChat } = require('./chat');
// Banned chatters at the chat door (ban-hold.js): pushed by web on every ban/unban, rebuilt from
// site.bans + site.mod_log at boot and every minute.
const banHold = require('./ban-hold').createBanHold({ pool });
banHold.registerBanHoldRoutes(app, { requireInternal, wrap });
banHold.start();
createChat({ pool, resolveOrCreate, resolveCanonical, pronouns, banHold, pollEngine,
             msgBuffer, broadcast, bufferPush,
             getStreamId: async () => (await liveState()).streamId || null })
  .registerChatRoutes(app, { requireInternal, wrap });
// The lockdown age lever's per-platform reach (account-age.js): which platforms' ages this install
// can check — the rest are never held.
require('./account-age').registerLockdownRoutes(app, { requireInternal });

// Automod (automod.js, product): hold + flag + suspicious marks; off until switched on.
const { createAutomod } = require('./automod');
const automod = createAutomod({ pool, ai, notify: (...a) => require('./notify.js').notify(...a) });
automod.registerAutomodRoutes(app, { requireInternal, wrap });
automod.start({ content });

// The chat bot's output check (chat-screen.js): the word filter + link gate a person's message
// meets, asked before every bot reply.
require('./chat-screen').registerChatScreen(app, { requireInternal, wrap });

// Payment-platform receivers → /alert: Ko-fi + Patreon public webhooks, Streamlabs
// outbound socket. (Public routes auth via each platform's own token/signature.)
registerPaymentWebhooks({ app, wrap, alert, pool, reverse: money.reverseSupport, hold: moneyHold });
// "Continue with Twitch": MAS's token request, relayed to Twitch with its scope list made a string
// (twitch-signin-relay.js says why, and what guards a route MAS reaches without the shared secret).
// The pair is read per request: the one the host just rendered into MAS's config.
const { createTwitchSigninRelay, registerTwitchSigninRelay } = require('./twitch-signin-relay');
const twitchSigninPair = () => ({ clientId: instanceConfig.get('signin.twitch.clientId'), clientSecret: instanceConfig.get('signin.twitch.clientSecret') });
registerTwitchSigninRelay(app, { wrap, relay: createTwitchSigninRelay({ pair: twitchSigninPair }) });
// startStreamlabs returns a { stop } handle. Closing it on SIGTERM stops a donation arriving mid-drain, after the pool is gone.
const streamlabs = startStreamlabs({ alert, ready: Promise.all([instanceConfig.ready, timerReady]), hold: moneyHold }); // connects after the settings layer's first load and the timer's
// The kept money events' replay: after the settings layer's first load (the appliers read it), the
// timer's load (a replayed payment moves the timer; the port, below, also opens only after it) and
// the port, and only while the front door is open. No wait after the port: a replayed event's alert
// that finds no alert overlay connected yet — they come back on their own 3 s retry after a restart,
// and only once the door opens after an update — is held for the first one that connects
// (ws-hub.js broadcastAlert).
let portOpen;
const listening = new Promise((resolve) => { portOpen = resolve; });
Promise.all([instanceConfig.ready, timerReady, listening])
  .then(() => { if (!shuttingDown) moneyHold.start(); }, (e) => console.warn('[money-hold] not started:', e.message));

// ── Profile reads (profiles.js): /user/:id/stats, /user/lookup, /user/:id/context.
const { registerProfileRoutes } = require('./profiles');
registerProfileRoutes(app, { pool, requireInternal, wrap, profileExtras: owner?.profileExtras ?? null });

// ── Chat moderation fan-out (chat-mod.js): vote/pin/delete/platform-delete/
//    purge/settings/badges-changed/spotlight. The return carries the spotlight
//    connect frame ws-hub replays (see connectFrames above).
const { registerChatMod } = require('./chat-mod');
const chatMod = registerChatMod(app, { pool, msgBuffer, broadcast, redactBuffered, touchBuffered, requireInternal, wrap });

// Poll HTTP surface (poll.js): /poll/current|start|vote|end|creator + /overlay/poll.
registerPollRoutes(app, { pollEngine, pool, resolveCanonical, requireInternal, wrap });
// The generic OBS overlays (overlays.js): alert, support bar, support reminder bubble.
require('./overlays').registerOverlayRoutes(app);

// ── Operator-notification relay (notify.js): POST /ops/notify.
//    This process holds the notifier, so it is the one that can reach a human.
//    stream-ingest escalates through here rather than carrying a second
//    credential and a second, unbatchable rate limiter.
require('./notify.js').registerNotifyRoutes(app, { requireInternal, wrap });
// stream-ingest's delivery results (deliveries.js): it has no database of its own.
deliveries.registerRoutes(app, { requireInternal, wrap });

// ── The site plugin's bot config surface (botRoutes.config): output mode + scene
//    auto-switch, runtime active gate, tool toggles, exemplars, Dials tuning, emote legend,
//    prompt overrides, and the size-capped behavior-file editor. Mounted HERE, because
//    route order is part of the surface contract. No plugin = not mounted.
owner?.botRoutes?.config?.(app, { obs, broadcast, requireInternal, wrap });

// ── Help-desk relay (helpdesk-relay.js): the site support panel's
//    free-text turns — web ask (held) → brain long-poll → brain reply.
//    Private by construction; never touches the WS broadcast.
// The relay is captured because the drain MUST
// release its parked long-poll — see the shutdown block.
const { createSupportRelay, registerHelpdeskRoutes } = require('./helpdesk-relay');
const supportRelay = createSupportRelay();
registerHelpdeskRoutes(app, { requireInternal, wrap, relay: supportRelay });

// ── Memory (memory.js, product): the opt-out, the embedding writer's check, forget.
//    Created before the site plugin's bot data surface, which registers its forget handler on it.
const { createMemory } = require('./memory');
const memory = createMemory({ pool, ai, notify: (...a) => require('./notify.js').notify(...a) });
instanceConfig.onWrite((keys) => memory.onSettingsWritten(keys));
memory.registerMemoryRoutes(app, { requireInternal, requireSecret, wrap });
// The dimension check runs on a LOADED settings layer (memory.state lives there); until the
// layer loads, it retries with it. The first attempt is held in bootLoads (the drain waits for
// it); a retry never starts once the drain has.
bootLoads.push(instanceConfig.ready.then(function memoryBoot() {
  if (shuttingDown) return;
  if (!instanceConfig.snapshot().state.loaded) { setTimeout(memoryBoot, 30_000).unref?.(); return; }
  return memory.boot().catch((e) => console.error(`[memory] boot check failed: ${e.message}`));
}));
memory.startRetention();

// The install's push key (push-keys.js): made on the settings layer's first load when there is
// none; web sends the notifications with it.
require('./push-keys').startPushKeys({ config: instanceConfig });

// The stream-side half of self-serve "Delete my account" (account-erase.js): AI memory, linked
// platform lines, support-event names, the site link. web runs the site half.
require('./account-erase').createAccountErase({ pool, memory, identity, sponsors, polls: pollEngine, msgBuffer, broadcast, redactBuffered, touchBuffered }).registerAccountEraseRoutes(app, { requireSecret, wrap });

// ── The site plugin's bot data surface (botRoutes.data): stream-state, retrieval
//    + search/lookup/top tools, impressions, narrative memory, response log, brain trace
//    (+ its 14-day retention sweep), social credit, and the bot's forget handler on memory.
owner?.botRoutes?.data?.(app, { pool, liveState, resolveCanonical, pronounsFor, personLocalTime, memory, requireInternal, wrap });

// Identity routes (identity.js): /identity/pronouns|timezone|merge|check|backfill
identity.registerIdentityRoutes(app, { requireInternal, wrap });
pronouns.registerPronounRoutes(app, { requireInternal, wrap });

// Sponsor clock (sponsors.js): GET /sponsors/clock — is this viewer's clock lit?
// Web's earn path reads it for the 2x participation bonus.
sponsors.registerSponsorRoutes(app, { requireInternal, wrap });

// ── Modules (modules.js, config/modules.mjs): each starts on the settings layer's first load,
//    only if its switch is on. Their routes go on this router, mounted HERE so they sit before
//    the error handler below. Off = not started, routes not mounted (404).
const modules = createModules({
  instanceConfig,
  starters: {
    // The rig page (rig.js) is part of the obs module: its socket and routes exist only while it is on.
    obs: ({ router }) => {
      obs.start();
      // One picture of the program scene for the install's own processes (internal only).
      obs.registerPictureRoutes(router, { requireInternal, wrap });
      rig.registerRigRoutes(router, {
        requireSecret, wrap,
        speakTest: (clip) => tts.speakTest(clip),
        soundTest: (clip) => rigSink.playClip(clip, { kind: 'sound' }),
        which: rigSink.which,
      });
    },
    // The webhook output: its routes exist only while it is on; it resumes its queue at start.
    webhooks: ({ router }) => {
      bootLoads.push(webhookOut.start());
      webhookOut.registerRoutes(router, { requireSecret, wrap });
    },
    // Live subtitles: the transcriber's route, with its own token (CAPTIONS_INGEST_TOKEN); web's
    // language picks and the Admin Panel's translation figure, with the secret.
    captions: ({ router }) => {
      captions.start();
      captions.registerRoutes(router, { wrap, requireSecret, requireInternal });
      recordingSubtitles.registerRoutes(router, { wrap, requireCaptionsToken: captions.requireCaptionsToken });
      recordingPrint.registerRoutes(router, { wrap, requireCaptionsToken: captions.requireCaptionsToken });
      hearing.registerRoutes(router, { wrap, requireSecret });
      // A recording the clock places anew (or finds later) gets its track from the kept transcript.
      streamClock.onSwept((o) => recordingSubtitles.retime(o));
      // Then the PeerTube pieces still to hear; one placed now is retimed at the next sweep.
      streamClock.onSwept(() => hearing.sweep());
    },
    // PeerTube: the sweep every 10 minutes while not live; connect, disconnect and status for web.
    peertube: ({ router }) => {
      peertube.start();
      peertube.registerRoutes(router, { requireSecret, wrap });
    },
  },
  // The site plugin's modules; absent in the public build = not installed.
  ownerStarters: owner?.moduleStarters?.() ?? {},
});
app.use(modules.router);

// ── Error handler ─────────────────────────────────────────────────────────
app.use(apiErrorHandler); // db-pool.js: a timed-out database answers 503, anything else a generic 500

// ── Start ─────────────────────────────────────────────────────────────────
const listenAt = require('./listen-address').listenAddress();
if (listenAt.error) { console.error(`[FATAL] ${listenAt.error}`); process.exit(1); }
// After the timer's load (timerReady, above): no payment or timer action is accepted before the
// timer's columns are proven. A database that cannot be read holds the listener until it can.
timerReady.then(() => {
  if (shuttingDown) return;
  server.listen(listenAt.port, listenAt.host, () => {
    console.log(`[API] Stream API listening on ${listenAt.host}:${listenAt.port} (HTTP + WS)`);
    portOpen();
  });
});

// ── Graceful shutdown ─────────────────────────────────────────────────────
//
// systemd sends SIGTERM on `systemctl restart stream-api`. With no handler Node
// dies on the spot and drops every in-flight request — including identity.js's
// merge cascade, the ONLY pool.connect() transaction in the service, and the
// /support ledger writes. Postgres rolls the transaction back, so the damage is
// not corruption: it is that the caller cannot distinguish "not applied" from
// "applied, reply lost", and a merge that silently didn't happen looks like a
// bug in identity resolution days later.
//
// Sequence: stop accepting → let in-flight HTTP finish → drain the pool → exit.
// Bounded at every step, because a restart that HANGS is worse than one that
// truncates: systemd would sit in `deactivating` until its own timeout while
// the site has no API.
//
// This deliberately does NOT chase every timer and socket to a clean close.
// The process ends on an explicit process.exit(), which makes that unnecessary,
// and obs.js would actively fight it — its 'ConnectionClosed' handler calls
// scheduleReconnect(), so disconnecting OBS during a drain ARMS a fresh timer.
// Of the intervals still running here, every one that touches the pool has its
// own catch handler, so one firing against a closing pool costs a warning line
// rather than an unhandled rejection: lifecycle, aggregates (hold the loop open) + the owner bot data surface, timer ×2,
// blacklist (already unref'd) + ws-hub (cleared by its own 'close' handler).

// 30 s: inside the bundle's 40 s stop_grace_period (install/compose.yaml) and systemd's 90 s, so a
// drain that overruns prints its "drain exceeded" diagnostic before the container is killed. At
// 10 s, Docker's own 10 s default killed the process at the same moment and the line never printed.
const SHUTDOWN_GRACE_MS = Number(process.env.SHUTDOWN_GRACE_MS || 30_000);
let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return; // a second SIGTERM must not re-enter and race the exit
  shuttingDown = true;
  console.log(`[API] ${signal} received — draining`);

  // Backstop. unref'd so the timer itself can never be the thing holding us open.
  const forced = setTimeout(() => {
    // Report WHAT is still holding us, or the next person sees only "timed out" and
    // has to rediscover that a parked long-poll was the cause. getConnections is
    // async, so exit from its callback with a hard fallback if even that stalls.
    setTimeout(() => process.exit(1), 500).unref?.();
    server.getConnections((err, count) => {
      console.error(`[API] drain exceeded ${SHUTDOWN_GRACE_MS}ms — forcing exit ` +
        `(${err ? 'connection count unavailable' : `${count} connection(s) still open`}, ` +
        `ws=${wss.clients.size}, relay=${JSON.stringify(supportRelay.stats())})`);
      process.exit(1);
    });
  }, SHUTDOWN_GRACE_MS);
  if (forced.unref) forced.unref();

  try {
    // The voice queue first: a bot /speak with `wait` is an ACTIVE request that waits on the whole
    // queue, so it would hold server.close() to the backstop. stop() drops what has not started and
    // answers every waiter at once (a paid read-aloud still being made: not spoken), and resolves
    // once those answers are written, so the idle sweep below closes their sockets (the same order
    // trap the relay note below describes).
    // Then a paid read-aloud whose audio was made (its buyer was told it was spoken) plays, with the
    // listener still OPEN: the rig page fetches its clip from this server, and a money event arriving
    // meanwhile must still land. Bounded inside the grace (tts.js PAID_DRAIN_MS); one that does not
    // fit is logged by its spend.
    // Then the listener closes (nothing new enters while we drain), and a keep-alive socket busy now,
    // or reused by its client from here on (stream-ingest posts every few seconds), is ended after
    // its answer instead of being served on: the cause of the forced drains of 2026-12-13 and
    // 2026-12-17 ("1 connection(s) still open, ws=0").
    const { closed } = await beginDrain();

    // Two classes of connection would otherwise keep server.close() pending
    // forever, since it waits for every open socket:
    //   • WS clients (site viewers, OBS overlays) are long-lived BY DESIGN and
    //     would never leave on their own. They all auto-reconnect, so
    //     terminating is correct. wss.close() also clears ws-hub's heartbeat
    //     interval through its own 'close' handler.
    //   • idle HTTP keep-alive sockets — the web app holds these open
    //     between internal calls. closeIdleConnections() drops exactly those and
    //     leaves sockets with a request in flight alone, which is the whole point.
    //   • the help desk's parked long-poll on /bot/support/next, held up to
    //     25s and an ACTIVE request, so closeIdleConnections() will not touch it;
    //     without supportRelay.release() every restart waits out that poll.
    // A client that already vanished throws; that is the outcome we wanted anyway.
    //
    // Deliberately no inline block comment here, and none anywhere below. The
    // money-route list above documents a path as `/timer/` + a star, which a
    // block-comment stripper reads as an OPENER — so the first block-comment
    // TERMINATOR appearing later in this file makes every source-scan guard that
    // reads index.js silently drop the ~60 lines in between. shutdown.test.js
    // explains the full trap; keep block comments out of index.js entirely.
    //
    // ORDER: release held sockets BEFORE sweeping idle ones. Releasing a parked
    // poll COMPLETES its response, which makes that socket newly IDLE — and if the
    // sweep has already run, nothing closes it and server.close() waits on it.
    // Sweeping first, the drain still runs the full grace and exits 1.
    // release() also latches the relay so the brain cannot re-park a
    // fresh 25s poll in the middle of the drain.
    supportRelay.release();
    streamlabs.stop();       // no donation may land after the pool is gone
    for (const ws of wss.clients) { try { ws.terminate(); } catch { void 0; } }
    wss.close();
    rig.stop();              // the rig pages' sockets are long-lived too; they reconnect by themselves
    platformStates.stop();   // its 30 s silence timer (unref'd, so it never held the exit — tidy, not load-bearing)
    captions.stop();         // its silence and log timers (unref'd)
    nightLiveness.stop();    // no watchdog pause in the middle of the drain; the next process's watchdog takes over
    server.closeIdleConnections();

    await closed;

    // The kept money events' replay: no new pass, and the line it is applying finishes while the
    // pool is still open (its ledger write must land; the line is then marked applied).
    await moneyHold.stop();

    // The aggregate rebuild runs on its own interval, outside any request: stop it FIRST — the
    // statement it is running finishes, the rest of the pass is dropped. Ending the pool under it
    // printed "[aggregates] refresh failed: Cannot use a pool after calling end on the pool".
    await stopAggregates();
    await banHold.stop();   // its minute rebuild reads the pool too
    await deliveries.stop(); // the same for the deliveries' alarm sweep
    await streamChecks.stop(); // and the after-stream checks' tick
    await Promise.allSettled(bootLoads);
    await ai.stop();        // the last minute of AI usage counts, flushed while the pool is open
    await webhookOut.stop(); // no delivery starts now; a running one's queries finish (bounded)
    const peertubeStopped = peertube.stop(); // no sweep starts now; awaited after the bans' flush below
    const hearingStopped = hearing.stop(); // its ffmpeg killed, so the clock's sweep that waits on it ends
    const clockStopped = streamClock.stop(); // the same for the stream clock's sweep and its stamps

    // The clock's save in flight lands (and a failed one is written once more) while the pool is
    // open. LAST, because everything above can still move the clock (a money route in flight, a kept
    // money line, the boot loads).
    await timer.stop();

    // A ban, timeout or unban a platform reported in the last 20 s waits in memory before it is
    // recorded (chat-mod.js): written now, while the pool is open, so a deploy restart never drops
    // it. No request can add one now (the server is closed). Bounded by the grace above.
    await chatMod.flushPlatformEvents();

    // A PeerTube token refresh in flight writes the rotated token while the pool is open; its sweep
    // stopped at its next request (peertube.stop, called above). After the
    // clock and the bans, so a slow PeerTube never delays those past the grace.
    await peertubeStopped;
    await clockStopped;
    await hearingStopped;

    // No new queries can arrive now. end() waits for checked-out clients, which
    // is what lets an in-flight merge transaction reach its COMMIT.
    await pool.end();
    console.log('[API] drained cleanly');
    process.exit(0);
  } catch (e) {
    console.error('[API] shutdown error:', e.message);
    process.exit(1);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// A rejected promise nobody awaited must never take the money service down: log
// it loudly and keep serving. Matches stream-ingest/index.js. Deliberately no
// 'uncaughtException' companion — that one means state is already unknown, and
// continuing to write to the ledger from there is worse than dying.
process.on('unhandledRejection', (err) => {
  console.error('[API] unhandledRejection:', (err && (err.stack || err.message)) || err);
});
