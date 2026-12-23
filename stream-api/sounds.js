// Coin-store sound alerts: mod-curated clips played on the
// desktop (OBS captures desktop audio — no OBS source-name coupling). Serialized
// like TTS so clips never overlap; deliberately NOT routed to the speech (tts.sink)
// PipeWire sink (that monitor drives the avatar's lip-sync — a soundboard clip
// must not puppet the avatar's mouth).
//
// Manifest: sounds/sounds.json → [{ id, label, price, file, durationMs }] with
// files in sounds/. Gate: SOUNDS_ENABLED=1 (default OFF — the store greys the
// tile out and the web route refuses to charge while disabled).

'use strict';
const fs = require('fs');
const path = require('path');
const rigSink = require('./rig-sink');

const SOUNDS_DIR = path.join(__dirname, 'sounds');
const ENABLED = process.env.SOUNDS_ENABLED === '1';

// Pure sanitization of a raw manifest array → the clamped, path-safe rows we
// serve. Kept separate from disk I/O so it's unit-testable (the path.basename
// on `file` is a traversal guard — clips must live flat in sounds/).
function sanitizeManifest(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((s) => s && typeof s.id === 'string' && typeof s.file === 'string')
    .map((s) => ({
      id: s.id.slice(0, 60),
      label: String(s.label || s.id).slice(0, 80),
      price: Math.max(1, parseInt(s.price, 10) || 100),
      file: path.basename(s.file), // never a path — clips live flat in sounds/
      durationMs: Math.max(0, parseInt(s.durationMs, 10) || 0),
    }));
}

function loadManifest(dir) {
  try {
    return sanitizeManifest(JSON.parse(fs.readFileSync(path.join(dir, 'sounds.json'), 'utf8')));
  } catch {
    return [];
  }
}

/** @param {{ refund?: (spendId: string) => Promise<boolean>, which?: () => string|null, dir?: string,
 *            overrunMs?: number }} [o]  refund: gives a paid clip's coins back (refund-unplayed.js);
 *  the others (rig-sink.js's which(), the clips' folder, how long past its length a clip may run) are
 *  injected by tests only */
function createSounds({ refund = () => Promise.resolve(false), which = rigSink.which, dir = SOUNDS_DIR, overrunMs = 15_000 } = {}) {
  let manifest = loadManifest(dir);
  let chain = Promise.resolve();

  return {
    manifest: () => ({ enabled: ENABLED && manifest.length > 0, sounds: manifest }),
    /** Queue a clip; resolves true if it was accepted for playback. False, with nothing queued,
     *  when nothing can play it now (no satellite, no rig page, no local player): web refunds.
     *  An accepted clip that then fails, or that the output does not confirm, is refunded here by
     *  its spend. */
    play(id, { spendId = '' } = {}) {
      if (!ENABLED) return Promise.resolve(false);
      if (!which()) return Promise.resolve(false);
      const clip = manifest.find((s) => s.id === id);
      if (!clip) return Promise.resolve(false);
      const file = path.join(dir, clip.file);
      if (!fs.existsSync(file)) return Promise.resolve(false);
      chain = chain.then(async () => {
        let why;
        let overrun;
        try {
          // The satellite, the rig page or pw-play here (rig-sink.js) — never the speech sink.
          const p = rigSink.play(file, { kind: 'sound' });
          overrun = setTimeout(() => p.kill(), Math.max(clip.durationMs, 1000) + overrunMs); // a kill ends `done`
          if ((await p.done) !== false) return;
          why = 'the output did not confirm it';
        } catch (e) {
          why = e.message;
        } finally {
          clearTimeout(overrun);
        }
        console.warn(`[sounds] paid sound clip not played: ${why} (spend ${spendId || '-'})`);
        void refund(spendId);
      });
      return Promise.resolve(true);
    },
  };
}

module.exports = { createSounds, sanitizeManifest };
