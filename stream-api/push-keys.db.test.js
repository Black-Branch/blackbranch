// The install's push key (push-keys.js) against a REAL Postgres and the real settings layer: made on
// first need, once — two processes racing at boot store ONE key and both read that one; a RESTART
// finds it and makes none; a stored key this process cannot read is never replaced; ifAbsent is
// refused to anyone but the process's own flows. THROWAWAY database only (it empties site.instance_*).
// Run: SQL_PARSE_DATABASE_URL=postgres://…/scratch node --test push-keys.db.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { Pool } = require('pg');
const { createInstanceConfig, encryptSecret } = require('./instance-config');
const { ensurePushKey, newVapidPrivateKey } = require('./push-keys');

const URL = process.env.SQL_PARSE_DATABASE_URL || '';
const MK = 'cd'.repeat(32);
const quiet = { log() {}, warn() {}, error() {} };

async function clean(pool) {
  for (const t of ['instance_config', 'instance_secrets', 'instance_history', 'instance_secret_tests']) await pool.query(`DELETE FROM site.${t}`);
}

test('a made key is a P-256 private scalar whose public point is valid', () => {
  const d = newVapidPrivateKey();
  assert.match(d, /^[A-Za-z0-9_-]{43}$/);
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(Buffer.from(d, 'base64url'));
  assert.equal(ecdh.getPublicKey().length, 65);
  assert.notEqual(newVapidPrivateKey(), d, 'every key is new');
});

test('the push key against real Postgres', { skip: !URL && 'SQL_PARSE_DATABASE_URL not set (CI sets it)' }, async (t) => {
  if (process.env.CI) assert.ok(URL, 'SQL_PARSE_DATABASE_URL must be set in CI');
  const pool = new Pool({ connectionString: URL });
  // The same lock instance-config.db.test.js takes: both empty the site.instance_* tables.
  const lock = await pool.connect();
  await lock.query('SELECT pg_advisory_lock(135135)');
  await clean(pool);
  t.after(async () => { await clean(pool); await lock.query('SELECT pg_advisory_unlock(135135)'); lock.release(); await pool.end(); });

  const boot = async (env = { INSTANCE_MASTER_KEY: MK }) => {
    const cfg = createInstanceConfig({ env, log: quiet, exit: () => assert.fail('must not exit') });
    await cfg.init({ pool, sendInternal: () => 1 });
    return cfg;
  };

  await t.test('two processes racing at boot store ONE key, and both end up reading it', async () => {
    const [a, b] = [await boot(), await boot()];
    const made = [];
    const outcomes = await Promise.all([a, b].map((config) => ensurePushKey({ config, log: quiet, make: () => { const d = newVapidPrivateKey(); made.push(d); return d; } })));
    assert.equal(made.length, 2, 'both found none and made one');
    assert.deepEqual(outcomes.sort(), ['kept', 'made']);
    const rows = await pool.query(`SELECT key, updated_by FROM site.instance_secrets WHERE key = 'push.vapidKey'`);
    assert.equal(rows.rows.length, 1);
    const stored = a.get('push.vapidKey');
    assert.ok(made.includes(stored));
    await b.load();
    assert.equal(b.get('push.vapidKey'), stored, 'the loser reads the winner\'s key');
    const hist = await pool.query(`SELECT count(*)::int AS n FROM site.instance_history WHERE key = 'push.vapidKey'`);
    assert.equal(hist.rows[0].n, 1, 'one history row: the key that was kept');
  });

  await t.test('RESTART: a new process finds the key and makes none', async () => {
    const before = (await pool.query(`SELECT ciphertext FROM site.instance_secrets WHERE key = 'push.vapidKey'`)).rows[0].ciphertext;
    const c = await boot();
    assert.equal(await ensurePushKey({ config: c, log: quiet, make: () => assert.fail('must not make a key') }), 'present');
    const after = (await pool.query(`SELECT ciphertext FROM site.instance_secrets WHERE key = 'push.vapidKey'`)).rows[0].ciphertext;
    assert.equal(after, before);
  });

  await t.test('a key under another master key is unreadable and is never replaced', async () => {
    // One credential it CAN read, or a process reading none of them stops (instance-config.js).
    const OTHER = 'ef'.repeat(32);
    await pool.query(`INSERT INTO site.instance_secrets (key, ciphertext, last4, updated_by) VALUES ('ntfy.quietUrl', $1, 'test', 'test')`,
      [encryptSecret('ntfy.quietUrl', 'https://ntfy.example.test/quiet', Buffer.from(OTHER, 'hex'))]);
    const other = await boot({ INSTANCE_MASTER_KEY: OTHER });
    assert.match(String(other.resolve('push.vapidKey').error), /cannot be read/);
    assert.equal(await ensurePushKey({ config: other, log: quiet, make: () => assert.fail('must not make a key') }), 'unreadable');
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM site.instance_secrets WHERE key = 'push.vapidKey'`)).rows[0].n, 1);
    await pool.query(`DELETE FROM site.instance_secrets WHERE key = 'ntfy.quietUrl'`);
  });

  await t.test('nobody types it: a PUT and a clear are refused, and ifAbsent is the process\'s own', async () => {
    const c = await boot();
    assert.equal((await c.write('push.vapidKey', newVapidPrivateKey(), 'test:admin')).status, 400);
    assert.equal((await c.clear('push.vapidKey', 'test:admin')).status, 400);
    assert.equal((await c.write('bot.matrixId', '@bot:example.tv', 'test:admin', { ifAbsent: true })).status, 400);
  });

  await t.test('RETRY: after the key is removed by hand, the next check makes a new one', async () => {
    await pool.query(`DELETE FROM site.instance_secrets WHERE key = 'push.vapidKey'`);
    const c = await boot();
    assert.equal(await ensurePushKey({ config: c, log: quiet }), 'made');
    assert.match(String(c.get('push.vapidKey')), /^[A-Za-z0-9_-]{43}$/);
  });
});
