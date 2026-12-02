// The install's own push key (VAPID, RFC 8292) — made here, once, so nobody sets one up.
//
// On the settings layer's first load, and after any write that touched it: when `push.vapidKey`
// holds nothing, make a P-256 key and store its private part as a credential, only if the key is
// still absent (instance-config.js `ifAbsent`) — two processes racing each make one and the
// database keeps the first. A stored key this process cannot READ (a changed INSTANCE_MASTER_KEY) is
// never replaced: that is the operator's to fix, and the Doctor says so (web's push row).
// Web signs and encrypts with it (web/app/lib/push/). A new key ends every device turned on under
// the old one: web drops those subscriptions and each device's card asks to be turned on again.

'use strict';
const crypto = require('crypto');

const KEY = 'push.vapidKey';

/** A new private scalar, base64url (32 octets) — the one value stored. */
function newVapidPrivateKey() {
  const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return privateKey.export({ format: 'jwk' }).d;
}

/**
 * @param {object} o
 * @param {{ resolve(key: string): { value: unknown, source: string, error?: string|null },
 *           writeInternal(key: string, value: unknown, by: string, opts?: { ifAbsent?: boolean }): Promise<{ status: number, body: any }> }} o.config
 * @param {Pick<Console, 'log'|'warn'>} [o.log]
 * @param {() => string} [o.make]
 * → 'made' | 'kept' (one was stored first) | 'present' | 'unreadable' | 'failed'
 */
async function ensurePushKey({ config, log = console, make = newVapidPrivateKey }) {
  const r = config.resolve(KEY);
  if (r.error) { log.warn(`[push] the stored push key cannot be read (${r.error}) — notifications cannot be sent until it can`); return 'unreadable'; }
  if (r.value) return 'present';
  const w = await config.writeInternal(KEY, make(), 'stream-api (push key, made on first need)', { ifAbsent: true });
  if (w.status !== 200) { log.warn(`[push] could not store a push key: ${w.body?.error || w.status}`); return 'failed'; }
  if (w.body?.kept) return 'kept';
  log.log('[push] made this install\'s push key');
  return 'made';
}

/** index.js: on the first load, and again whenever a write names the key. */
function startPushKeys({ config, log = console }) {
  const run = () => ensurePushKey({ config, log }).catch((e) => { log.warn(`[push] push key check failed: ${e.message}`); return 'failed'; });
  config.onWrite((keys) => { if (keys.includes(KEY)) run(); });
  return config.loaded.then(run);
}

module.exports = { ensurePushKey, startPushKeys, newVapidPrivateKey };
