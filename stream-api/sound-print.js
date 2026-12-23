// A stream's sound print (stream.sound_prints, v211; vault briefs/stream-timing-design-2026-12-18.md):
// the level of the programme sound, everything that goes to the stream as one mono signal, every
// 10 ms, as one of 16 steps. The transcriber sends it (POST /recordings/print, recording-print.js);
// the hearing (recording-hearing.js) lays a few seconds of a recording's own sound over it to find
// where the recording begins on the sender's clock.
//
// One value: round(clamp((20·log10(1e-5 + rms) + 100) / 100, 0, 1) · 15), rms of 10 ms at full scale 1.0.
// Kept two values a byte, the first in the high four bits.
'use strict';

/** Values a second. */
const RATE = 100;
/** The top step. */
const TOP = 15;
/** The most values one print may hold: 24 hours. */
const MAX_VALUES = 24 * 3600 * RATE;

/** One value from the rms of 10 ms of sound (full scale 1.0). Silence is 0. */
function valueOf(rms) {
  const x = (20 * Math.log10(1e-5 + Math.max(0, rms || 0)) + 100) / 100;
  return Math.round(Math.min(1, Math.max(0, x)) * TOP);
}

/** Values (each 0..15) → bytes, two a byte, the first in the high four bits. */
function pack(values) {
  const out = Buffer.alloc(Math.ceil(values.length / 2));
  for (let i = 0; i < values.length; i++) out[i >> 1] |= (values[i] & 0x0f) << (i & 1 ? 0 : 4);
  return out;
}

/** The first `n` values of packed bytes. */
function unpack(buf, n) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (buf[i >> 1] >> (i & 1 ? 0 : 4)) & 0x0f;
  return out;
}

/**
 * The stretch of a kept print from `from` to `to` (epoch s, sender's clock), when it lies inside one
 * run of values with no gap: its values and the time of its first value. Pieces that follow on within
 * half a value of the one before (a sender's minute-long batches) are one run. Null when a gap falls
 * inside the stretch (it would read as a jump in level) or the print does not reach it.
 * @param {{ rate: number, starts: number[], counts: number[], packed: Buffer }} print
 * @param {number} from
 * @param {number} to
 * @returns {{ start: number, values: Uint8Array } | null}
 */
function stretch(print, from, to) {
  const rate = print.rate;
  let offset = 0;
  for (let p = 0; p < print.starts.length;) {
    // One run: piece p and every piece that follows on from it.
    const a = print.starts[p];
    let n = print.counts[p];
    let q = p + 1;
    while (q < print.starts.length && Math.abs(print.starts[q] - (a + n / rate)) <= 0.5 / rate) n += print.counts[q++];
    const i0 = Math.ceil((from - a) * rate - 1e-6);
    const i1 = Math.floor((to - a) * rate + 1e-6);
    if (i0 >= 0 && i1 <= n && i1 > i0) {
      const values = new Uint8Array(i1 - i0);
      for (let i = 0; i < values.length; i++) {
        const k = offset + i0 + i;
        values[i] = (print.packed[k >> 1] >> (k & 1 ? 0 : 4)) & 0x0f;
      }
      return { start: a + i0 / rate, values };
    }
    offset += n;
    p = q;
  }
  return null;
}

module.exports = { RATE, MAX_VALUES, valueOf, pack, unpack, stretch };
