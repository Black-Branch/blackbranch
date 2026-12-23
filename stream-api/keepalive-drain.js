// The drain's first step: the voice queue, then the listener.
//
// The voice queue stops first (tts.stop: every waiter answered, /speak answers 503) and plays the
// paid read-alouds whose audio was made while the listener is STILL OPEN: the rig page fetches each
// clip from this server over HTTP (/rig/clip/<id>), and a platform money event that arrives in those
// seconds must still land (stream-ingest's retries span about 4 s). Only then does the listener close.
//
// Keep-alive sockets end with it. server.close() stops new connections and closeIdleConnections()
// ends the sockets idle at that moment, but Node goes on serving a keep-alive socket that is busy at
// the sweep or that its client reuses afterwards, and answers every request on it
// `Connection: keep-alive`. stream-ingest posts chat lines and the bot's /speak to 127.0.0.1:3001
// every few seconds over one reused connection, so on 2026-12-13 and 2026-12-17 the drain ran its
// full 30 s and was forced with "1 connection(s) still open, ws=0". From the close on, every answer,
// the ones already in flight included, is sent `Connection: close`, and Node ends the socket once it
// is written; a client that sends again opens a new connection, which the closed server refuses.

'use strict';

/**
 * @param {import('http').Server} server
 * @param {{ stop: () => Promise<void>, playPaid: () => Promise<void> }} tts
 * @returns {() => Promise<{ closed: Promise<void> }>} begin: called once by the drain; resolves, once
 *   the listener is closed, with `closed`, server.close() settling
 */
function drainStart(server, tts) {
  const open = new Set();
  let draining = false;
  // Prepended, so it runs before the app writes anything (a handler can answer synchronously).
  server.prependListener('request', (req, res) => {
    if (draining) { res.shouldKeepAlive = false; return; }
    open.add(res);
    res.once('close', () => open.delete(res));
  });
  return async function begin() {
    await tts.stop();
    await tts.playPaid();
    const closed = new Promise((resolve) => server.close(resolve));
    draining = true;
    for (const res of open) if (!res.headersSent) res.shouldKeepAlive = false;
    return { closed }; // wrapped: an async function returning the promise itself would wait for it
  };
}

module.exports = { drainStart };
