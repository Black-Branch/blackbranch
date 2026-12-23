'use strict';
// A made-up programme sound for the hearing's tests (recording-hearing.js): noise whose level wanders
// like speech with pauses, the same at every sample index every time, so a test and a fake ffmpeg
// (a separate process) can each make any stretch of it. 16 kHz mono, full scale 1.0.
// (testlib/ is not deployed — see source.js.)

const { valueOf } = require('../sound-print');

const RATE = 16000;
/** Samples per level step of the envelope: 150 ms. */
const SEG = 2400;

/** A number in [0, 1) from an integer, the same every time. */
function hash(n) {
  let x = (n ^ 0x9e3779b9) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  x = (x ^ (x >>> 16)) >>> 0;
  return x / 4294967296;
}

/** The envelope's level (dB) of segment `s`: mostly −45..−10, about one in five a pause at −80. */
function segDb(s) {
  return hash(s * 7919 + 13) < 0.2 ? -80 : -45 + 35 * hash(s * 104729 + 7);
}

/** `count` samples from sample index `start` (any integer, may be negative). */
function samples(start, count) {
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const n = start + i;
    const s = Math.floor(n / SEG);
    const fr = (n - s * SEG) / SEG;
    const db = segDb(s) * (1 - fr) + segDb(s + 1) * fr;
    out[i] = 10 ** (db / 20) * (2 * hash(n) - 1) * Math.sqrt(3);
  }
  return out;
}

/** The print's values (sound-print.js valueOf, one per 160 samples) of `n` values from sample `start`. */
function printValues(start, n) {
  const x = samples(start, n * 160);
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    let e = 0;
    for (let j = i * 160; j < (i + 1) * 160; j++) e += x[j] * x[j];
    out[i] = valueOf(Math.sqrt(e / 160));
  }
  return out;
}

module.exports = { RATE, samples, printValues };
