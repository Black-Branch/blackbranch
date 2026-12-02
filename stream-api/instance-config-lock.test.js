'use strict';

// A value a service's own environment sets is LOCKED (task 101, review A1/A2): the one writer
// refuses to store it, whoever asks — the Admin Panel, the setup pages, the lockdown, this
// process's own flows — because a stored value there is silently ignored where the environment
// wins (the owner saved a Patreon token three times that way). It fails CLOSED: a key
// stream-ingest reads, with no report from stream-ingest to ask, is refused with "try again",
// never stored blind. A key no environment can set (`env: []`, every pattern key) is never
// locked, and clearing is never refused (a saved value hidden under a lock can be removed).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createInstanceConfig, INGEST_GRACE_MS } = require('./instance-config');

const quiet = { log() {}, warn() {}, error() {} };
const MK = crypto.randomBytes(32).toString('hex');

/** A pool whose writes are recorded: what reached the database, if anything. */
function recordingPool() {
  const writes = [];
  const client = {
    query: async (sql, params) => {
      if (/^(INSERT|UPDATE|DELETE)/.test(sql.trim())) writes.push({ sql: sql.trim().split(/\s+/).slice(0, 3).join(' '), params });
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  return {
    writes,
    query: async () => ({ rows: [] }),
    connect: async () => client,
  };
}

/** A clock the test moves: `clock.t` ms. */
const clock = { t: 1_000_000 };
async function loaded(env) {
  const cfg = createInstanceConfig({ env: { INSTANCE_MASTER_KEY: MK, ...env }, log: quiet, now: () => clock.t });
  const pool = recordingPool();
  await cfg.init({ pool, sendInternal: () => 0 });
  return { cfg, pool };
}
const ingestReports = (cfg, keys) => cfg.report({ package: 'stream-ingest', state: { loaded: true }, keys });

test('this process\'s own environment sets it: the save is refused and nothing is stored', async () => {
  const { cfg, pool } = await loaded({ KOFI_VERIFICATION_TOKEN: 'env-token-1234' });
  const r = await cfg.write('kofi.verificationToken', 'saved-token-5678', '@admin:site.test');
  assert.equal(r.status, 409);
  assert.equal(r.body.locked, true);
  assert.equal(r.body.error, 'Locked: set on the server.');
  assert.equal(pool.writes.length, 0, 'nothing reached the database');
  // The same key with nothing in the environment saves.
  const free = await loaded({});
  assert.equal((await free.cfg.write('kofi.verificationToken', 'saved-token-5678', '@admin:site.test')).status, 200);
  assert.ok(free.pool.writes.length > 0);
});

test('this process\'s own flows meet the same lock (the rig page key, memory)', async () => {
  const { cfg, pool } = await loaded({ OBS_RIG_KEY_VERSION: '3' });
  const r = await cfg.writeInternal('obs.rigKeyVersion', 4, 'stream-api:rig');
  assert.equal(r.status, 409);
  assert.equal(r.body.locked, true);
  assert.equal(pool.writes.length, 0);
  assert.equal(cfg.lockRefusal('obs.rigKeyVersion').status, 409, 'asked on its own, before a flow starts');
});

test('stream-ingest\'s environment sets it (its report says so): refused', async () => {
  const { cfg, pool } = await loaded({});
  await ingestReports(cfg, { 'anthropic.apiKey': { source: 'env', envName: 'ANTHROPIC_API_KEY', display: '…abcd', error: null } });
  const r = await cfg.write('anthropic.apiKey', 'sk-ant-saved-value-0000', '@admin:site.test');
  assert.equal(r.status, 409);
  assert.equal(r.body.locked, true);
  assert.equal(pool.writes.length, 0);
});

// Second review, item 1: the "try again in a moment" refusal is true only for a moment. For a
// bounded window after stream-api starts, a key stream-ingest reads with no report yet is refused;
// after it, a key never reported is not locked (stream-ingest is down: nothing to ask, and its
// environment cannot change without a restart, which always reports). A report decides at once.
test('inside the grace window, a key stream-ingest reads with no report is refused with "try again", nothing stored', async () => {
  const { cfg, pool } = await loaded({});
  const r = await cfg.write('anthropic.apiKey', 'sk-ant-saved-value-0000', '@admin:site.test');
  assert.equal(r.status, 503);
  assert.match(r.body.error, /Try again/);
  assert.notEqual(r.body.locked, true, 'not called locked: nobody knows yet');
  assert.equal(pool.writes.length, 0, 'never stored blind');
  // A report without that key (an older stream-ingest) is not an answer either.
  await ingestReports(cfg, { 'bot.name': { source: 'database', envName: null, display: 'Bot', error: null } });
  assert.equal((await cfg.write('anthropic.apiKey', 'sk-ant-saved-value-0000', '@admin:site.test')).status, 503);
  assert.equal(cfg.snapshot().ingestGrace, true, 'the panel is told: inside the window, unreported keys cannot be changed yet');
});

test('after the grace window, a key never reported is not locked: the save goes through (stream-ingest down)', async () => {
  const { cfg, pool } = await loaded({});
  clock.t += INGEST_GRACE_MS;
  assert.equal(INGEST_GRACE_MS, 60_000, 'a minute, named');
  const r = await cfg.write('anthropic.apiKey', 'sk-ant-saved-value-0000', '@admin:site.test');
  assert.equal(r.status, 200, 'stream-ingest is down: the save is not held hostage');
  assert.ok(pool.writes.length > 0);
  assert.equal(cfg.snapshot().ingestGrace, false);
  // The Mod Panel's automod switch can be turned off.
  assert.equal((await cfg.write('automod.enabled', false, '@mod:site.test')).status, 200);
});

test('a report during the window decides at once, either way', async () => {
  const free = await loaded({});
  await ingestReports(free.cfg, { 'anthropic.apiKey': { source: 'unset', envName: null, display: null, error: null } });
  assert.equal((await free.cfg.write('anthropic.apiKey', 'sk-ant-saved-value-0000', '@admin:site.test')).status, 200, 'not its env: saved inside the window');
  const set = await loaded({});
  await ingestReports(set.cfg, { 'anthropic.apiKey': { source: 'env', envName: 'ANTHROPIC_API_KEY', display: '…abcd', error: null } });
  assert.equal((await set.cfg.write('anthropic.apiKey', 'sk-ant-saved-value-0000', '@admin:site.test')).status, 409);
  // And after the window, a held report still decides.
  clock.t += INGEST_GRACE_MS;
  assert.equal((await set.cfg.write('anthropic.apiKey', 'sk-ant-saved-value-0000', '@admin:site.test')).status, 409, 'the report, not the clock');
});

// Second review, item 2: an environment that forces memory ON must not make it impossible to choose
// an embedder. Only forced OFF refuses; forced ON skips the redundant write.
test('forced: which services read a key and what their environments force it to (here, and stream-ingest by its report)', async () => {
  const on = await loaded({ MEMORY_ENABLED: 'true' });
  assert.deepEqual(on.cfg.forced('memory.enabled'), { readers: ['stream-api', 'stream-ingest'], forced: { 'stream-api': true } });
  const none = await loaded({});
  assert.deepEqual(none.cfg.forced('memory.enabled').forced, {});
  await ingestReports(none.cfg, { 'memory.enabled': { source: 'env', envName: 'MEMORY_ENABLED', display: true, error: null } });
  assert.deepEqual(none.cfg.forced('memory.enabled').forced, { 'stream-ingest': true }, "stream-ingest's environment, by its report");
});

// Third and fourth reviews: memory.enabled is read by stream-api AND stream-ingest. "On" means EVERY
// service resolves it true. These drive the REAL Turn on (createMemory().enable, with writeOn), with
// a real instance-config over a pool that keeps its rows, and assert what each service resolves.
const { resolveInstanceValue, instanceEntry } = require('./instanceSchema.generated.js');
/** A pool that keeps site.instance_config rows, so a write is read back by load(). */
function storingPool(seed = {}) {
  const rows = new Map(Object.entries(seed));
  const client = {
    query: async (sql, params) => {
      if (/^INSERT INTO site\.instance_config/.test(sql.trim())) rows.set(params[0], JSON.parse(params[1]));
      if (/^SELECT value FROM site\.instance_config/.test(sql.trim())) return { rows: rows.has(params[0]) ? [{ value: rows.get(params[0]) }] : [] };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  return {
    rows,
    query: async (sql) => (/FROM site\.instance_config/.test(sql) ? { rows: [...rows].map(([key, value]) => ({ key, value, updated_by: 'x', updated_at: new Date() })) } : { rows: [] }),
    connect: async () => client,
  };
}
/** The memory store as enable() reads it: empty, a vector(1536) column, nothing retyped. */
const emptyStore = () => ({
  query: async (sql) => {
    if (/format_type/.test(sql)) return { rows: [{ t: 'vector(1536)' }] };
    if (/FROM stream\.message_embeddings/.test(sql)) return { rows: [{ n: 0, oldest: null, models: [] }] };
    throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
  },
  connect: async () => { throw new Error('nothing is retyped or cleared here'); },
});
const STATE_ON = { model: 'nomic-embed', connection: 'local', dim: 1536, since: '2026-11-01T00:00:00.000Z', status: 'on' };

/** A real instance-config and a real memory: stream-api's env, stream-ingest's env (reported), the
 *  rows already saved. → { press(), api(), ingest(), rows } */
async function memoryInstall({ apiEnv = null, ingestEnv = null, seed = {} } = {}) {
  const { createMemory } = require('./memory');
  const pool = storingPool(seed);
  const cfg = createInstanceConfig({ env: { INSTANCE_MASTER_KEY: MK, ...(apiEnv ? { MEMORY_ENABLED: apiEnv } : {}) }, log: quiet, now: () => clock.t });
  await cfg.init({ pool, sendInternal: () => 0 });
  const ingestEnvObj = ingestEnv ? { MEMORY_ENABLED: ingestEnv } : {};
  const ingestSays = resolveInstanceValue(instanceEntry('memory.enabled'), ingestEnvObj, {});
  await ingestReports(cfg, { 'memory.enabled': { source: ingestSays.source, envName: ingestSays.envName, display: ingestSays.value, error: null } });
  const ai = { lockOf: () => null, ingestReporting: () => true, probeEmbed: async () => ({ ok: true, code: 'ok', dim: 1536, package: 'stream-ingest' }) };
  const mem = createMemory({ pool: emptyStore(), config: cfg, ai, log: quiet, sleep: async () => {} });
  return {
    rows: pool.rows,
    press: () => mem.enable({ connection: 'local', model: 'nomic-embed', actor: '@a:site.test' }),
    api: () => cfg.get('memory.enabled'),
    ingest: () => resolveInstanceValue(instanceEntry('memory.enabled'), ingestEnvObj, Object.fromEntries(pool.rows)).value,
  };
}
for (const [name, apiEnv, ingestEnv, expect] of [
  ['both forced on', 'true', 'true', { status: 200, on: true }],
  ['only stream-api forced on', 'true', null, { status: 200, on: true }],
  ['only stream-ingest forced on', null, 'true', { status: 200, on: true }],
  ['stream-ingest forced off', null, 'false', { status: 409, on: false }],
  ['none forced', null, null, { status: 200, on: true }],
]) {
  test(`Turn on, ${name}: ${expect.on ? 'every service then resolves it on' : 'refused, every service still off'}`, async () => {
    const m = await memoryInstall({ apiEnv, ingestEnv });
    const r = await m.press();
    assert.equal(r.status, expect.status, JSON.stringify(r.body));
    assert.equal(m.api(), expect.on, 'what stream-api resolves');
    assert.equal(m.ingest(), expect.on, 'what stream-ingest resolves (its env, else the saved row)');
    if (expect.on) assert.equal(m.rows.get('memory.enabled'), true, 'the saved flag is true (the lock lets it through where an environment forces true)');
    else assert.ok(!m.rows.has('memory.state'), 'refused up front: no state written');
  });
}

test('memory already on under the old rule (state, stream-api forced on, nothing saved): Turn on writes the flag; both resolve on', async () => {
  const m = await memoryInstall({ apiEnv: 'true', seed: { 'memory.state': STATE_ON, 'ai.embeddings': { connection: 'local', model: 'nomic-embed' } } });
  assert.equal(m.ingest(), false, 'premise: stream-ingest reads off');
  const r = await m.press();
  assert.equal(r.status, 200);
  assert.equal(r.body.already, true);
  assert.equal(m.rows.get('memory.enabled'), true, 'the flag was written, not answered "already on" over it');
  assert.equal(m.api(), true);
  assert.equal(m.ingest(), true);
});

test('a second press repairs a half state (store on, no saved flag, no environment), and a third changes nothing', async () => {
  const m = await memoryInstall({ seed: { 'memory.state': STATE_ON, 'ai.embeddings': { connection: 'local', model: 'nomic-embed' } } });
  assert.equal(m.api(), false, 'premise: the half state reads off');
  assert.equal((await m.press()).status, 200);
  assert.equal(m.api(), true);
  assert.equal(m.ingest(), true);
  const before = [...m.rows.keys()].length;
  const again = await m.press();
  assert.deepEqual([again.status, again.body.already], [200, true]);
  assert.equal([...m.rows.keys()].length, before, 'nothing more written');
});

// Fourth review, item 3: the lock lets through exactly the value an environment forces (nothing is
// ignored where it wins), never a secret, never a different value.
test('the lock lets through a plain value equal to its environment\'s; "1" counts as true; a different value is refused', async () => {
  const { cfg, pool } = await loaded({ MEMORY_ENABLED: 'true' });
  await ingestReports(cfg, { 'memory.enabled': { source: 'unset', envName: null, display: null, error: null } });
  const same = await cfg.write('memory.enabled', true, '@admin:site.test');
  assert.equal(same.status, 200, 'equal to the environment: stored and answered ok');
  assert.ok(pool.writes.some((w) => /^INSERT INTO site\.instance_config/.test(w.sql)));
  assert.equal((await cfg.write('memory.enabled', '1', '@admin:site.test')).status, 200, '"1" parses to true: equal');
  const differs = await cfg.write('memory.enabled', false, '@admin:site.test');
  assert.deepEqual([differs.status, differs.body], [409, { error: 'Locked: set on the server.', locked: true }], 'a different value is refused');
});

test('a SECRET equal to its environment\'s value is still refused, with the same answer as an unequal one', async () => {
  const { cfg, pool } = await loaded({ KOFI_VERIFICATION_TOKEN: 'env-token-1234' });
  const equal = await cfg.write('kofi.verificationToken', 'env-token-1234', '@admin:site.test');
  const unequal = await cfg.write('kofi.verificationToken', 'something-else-5678', '@admin:site.test');
  assert.deepEqual([equal.status, equal.body], [409, { error: 'Locked: set on the server.', locked: true }], 'never compared: a save cannot probe a secret');
  assert.deepEqual([unequal.status, unequal.body], [equal.status, equal.body], 'the same answer either way');
  assert.equal(pool.writes.length, 0);
  // Nor against stream-ingest's report, whose display is `…abcd`.
  const other = await loaded({});
  await ingestReports(other.cfg, { 'anthropic.apiKey': { source: 'env', envName: 'ANTHROPIC_API_KEY', display: '…abcd', error: null } });
  assert.equal((await other.cfg.write('anthropic.apiKey', '…abcd', '@admin:site.test')).status, 409);
});

// Restored (fourth review, item 4): pinned again in the shape the code has now.
test('a key no environment can set is never locked and needs nobody asked (pattern keys, env: [])', async () => {
  const { cfg } = await loaded({});
  assert.equal(cfg.lockRefusal('ai.connection.local-box.apiKey'), null, 'a pattern key: no environment names it');
  assert.equal(cfg.lockRefusal('memory.state'), null);
  assert.equal(cfg.lockRefusal('announce.meSession'), null);
});

test('clearing is never refused: a saved value hidden under the lock can be removed', async () => {
  const { cfg, pool } = await loaded({ KOFI_VERIFICATION_TOKEN: 'env-token-1234' });
  const r = await cfg.clear('kofi.verificationToken', '@admin:site.test');
  assert.equal(r.status, 200);
  assert.ok(pool.writes.some((w) => /^DELETE/.test(w.sql)), 'the stored row goes');
});

test('the lock is asked inside write() itself, with the value, before anything is stored; clear() never asks (wiring)', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, 'instance-config.js'), 'utf8');
  const write = src.slice(src.indexOf('async function write('), src.indexOf('async function clear('));
  const lockAt = write.indexOf('lockRefusal(key, parsed.value)');
  assert.ok(lockAt > 0, 'write() asks lockRefusal with the parsed value');
  assert.ok(lockAt < write.indexOf('pool.connect()'), 'before anything is stored');
  const clear = src.slice(src.indexOf('async function clear('), src.indexOf('async function clearSecretsIn('));
  assert.equal(clear.indexOf('lockRefusal'), -1, 'clear() is never locked');
});

function memoryWith(forced) {
  const { createMemory } = require('./memory');
  const writes = []; const probes = [];
  const config = {
    get: () => null,
    writeInternal: async (k, v) => { writes.push([k, v]); return { status: 200, body: { ok: true } }; },
    forced: (k) => (k === 'memory.enabled' ? { readers: ['stream-api', 'stream-ingest'], forced } : { readers: [], forced: {} }),
    stored: () => undefined,
    snapshot: () => ({ state: { loaded: true } }),
  };
  const ai = { lockOf: () => null, ingestReporting: () => true, probeEmbed: async (...a) => { probes.push(a); return { ok: true, code: 'ok', dim: 768 }; } };
  const pool = { query: async () => { throw new Error('nothing is read or written before the lock is asked'); }, connect: async () => { throw new Error('no writes'); } };
  return { mem: createMemory({ pool, config, ai, log: quiet, sleep: async () => {} }), writes, probes };
}

test('memory forced OFF by an environment: Turn on and Start fresh are refused up front, nothing probed or written', async () => {
  const { mem, writes, probes } = memoryWith({ 'stream-ingest': false });
  for (const r of [await mem.enable({ connection: 'local', model: 'nomic-embed', actor: '@a:site.test' }),
    await mem.startFresh({ connection: 'local', model: 'nomic-embed', confirm: 0, actor: '@a:site.test' })]) {
    assert.equal(r.status, 409);
    assert.equal(r.body.locked, true);
  }
  assert.equal(writes.length, 0, 'nothing written');
  assert.equal(probes.length, 0, 'nothing probed, retyped or cleared');
});

test('memory forced ON, or not forced: the flows are not refused by the lock (they go on to probe)', async () => {
  for (const forced of [{ 'stream-api': true, 'stream-ingest': true }, { 'stream-ingest': true }, {}]) {
    const { mem, probes } = memoryWith(forced);
    // The flow goes past the lock to the probe; the fake pool then stops it (no database here).
    await mem.enable({ connection: 'local', model: 'nomic-embed', actor: '@a:site.test' }).catch(() => null);
    assert.equal(probes.length, 1, `forced ${JSON.stringify(forced)}: probed, not refused`);
  }
});
