#!/usr/bin/env node
// WHEN a past stream's subtitle words appear, against the recording's own position. Headless, muted,
// signed out (look-signin.mjs). For every word shown: the wall time it first exists in the caption
// box; beside it, the embedded player's own video position, sampled every 50 ms inside its frame.
// Each word matched to exactly one transcript word nearby gives:
//   shown after due  the position when it was shown, less the position the site means it for (the
//                    site's first frame, streamClock.generated.mjs, so it follows the figures); + = late;
//   early vs heard   with the measured first frame (seconds before the platform's reported start)
//                    given: when it is heard, less when it was shown; + = the word comes early.
//
//   node scripts/look-timing.mjs <stream> <t> <seconds> <out file> [first-frame-s]
//     LOOK_SITE=<origin> (default: the standing preview's site, $BB_STATE)
//     LOOK_SOURCE=peertube|youtube|twitch (the recording to play; default: the site's choice)
//     LOOK_PLAYWRIGHT=<folder whose node_modules hold Playwright> (default: the repository's stream-ingest)
//     LOOK_CHROMIUM=<binary>
//
// Prints figures only. The OUT FILE holds transcript words: keep it out of reports and commits.
import { writeFileSync } from "node:fs";
import { install, launch } from "./look-signin.mjs";
import { STREAM_CLOCK } from "../app/lib/streamClock.generated.mjs";

const [stream, t, secs, out, firstFrameArg] = process.argv.slice(2);
if (!stream || !t || !secs || !out) {
  console.error("use: node scripts/look-timing.mjs <stream> <t> <seconds> <out file> [first-frame-s]");
  process.exit(2);
}
const site = process.env.LOOK_SITE ? new URL(process.env.LOOK_SITE).origin : install().site;

// ── The run ──────────────────────────────────────────────────────────────────────────────────────
const browser = await launch({ playwright: process.env.LOOK_PLAYWRIGHT, chromium: process.env.LOOK_CHROMIUM });
let run;
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((source) => {
    try {
      localStorage.setItem("chatStyle_captionsOn", "1");
      if (source) localStorage.setItem("chatStyle_replaySource", source);
    } catch { /* storage refused: the site's defaults */ }
  }, process.env.LOOK_SOURCE ?? "");
  const page = await ctx.newPage();
  const windows = [];
  page.on("response", async (r) => {
    if (r.url().includes("/transcript?")) { try { windows.push(await r.json()); } catch { /* not JSON */ } }
  });
  await page.goto(`${site}/?stream=${encodeURIComponent(stream)}&t=${encodeURIComponent(t)}`, { waitUntil: "domcontentloaded" });
  // Every word span the caption box shows, when it first exists (checked every frame).
  await page.evaluate(() => {
    const seen = new WeakSet();
    const log = (window.__words = []);
    const box = () => [...document.querySelectorAll("div.flex.h-full.flex-col.justify-end")].find((d) => d.style.lineHeight && d.style.fontSize);
    const tick = () => {
      const b = box();
      if (b) for (const row of b.children) {
        const inner = row.firstElementChild;
        if (!inner) continue;
        for (const s of inner.children) {
          if (s.tagName === "SPAN" && s.textContent.trim() && !seen.has(s)) { seen.add(s); log.push({ at: Date.now(), w: s.textContent.trim() }); }
        }
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  // The embedded player's frame: its video element, sampled in its own frame.
  let frame = null;
  for (let i = 0; i < 60 && !frame; i++) {
    for (const f of page.frames()) {
      if (f === page.mainFrame()) continue;
      try { if (await f.evaluate(() => !!document.querySelector("video"))) { frame = f; break; } } catch { /* a frame going away */ }
    }
    if (!frame) await page.waitForTimeout(500);
  }
  // A frame that goes away (an embed that reloads or refuses) reads as no positions.
  if (frame) await frame.evaluate(() => {
    const log = (window.__pos = []);
    setInterval(() => { const v = document.querySelector("video"); if (v) log.push([Date.now(), v.currentTime, v.paused ? 1 : 0]); }, 50);
  }).catch(() => {});
  await page.waitForTimeout(Number(secs) * 1000);
  const words = await page.evaluate(() => window.__words);
  const pos = frame ? (await frame.evaluate(() => window.__pos).catch(() => null)) ?? [] : [];
  const info = await (await ctx.request.get(`${site}/api/streams/${encodeURIComponent(stream)}`)).json();
  run = { stream, t: Number(t), secs: Number(secs), playerFrame: frame ? frame.url().replace(/\?.*/, "") : null, zero: info.stream.zero, recordings: info.stream.recordings, windows, words, pos };
} finally {
  await browser.close();
}
writeFileSync(out, JSON.stringify(run));

// ── The figures ──────────────────────────────────────────────────────────────────────────────────
const host = run.playerFrame ?? "";
const platform = !host ? null : /youtube/.test(host) ? "youtube" : /twitch/.test(host) ? "twitch" : "peertube";
const pos = run.pos.filter((p) => p[1] > 0);
if (!platform || pos.length < 2) {
  console.log(JSON.stringify({ platform, played: false, words_shown: run.words.length, positions: pos.length }));
  process.exit(1);
}
const rec = STREAM_CLOCK.recordingAt(run.recordings.filter((r) => r.platform === platform), run.zero + run.t * 1000, platform)?.recording;
if (!rec) {
  console.log(JSON.stringify({ platform, error: "no recording of this platform holds the position" }));
  process.exit(1);
}
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
// The transcript's words on the wall clock (ms): kept word times when the line has a sound set, else spread.
const byKey = new Map();
for (const body of run.windows) {
  for (const l of body.lines ?? []) {
    const ws = l.text.split(/\s+/).filter(Boolean);
    const kept = Array.isArray(l.w) && l.w.length === ws.length;
    ws.forEach((x, i) => {
      const at = l.a * 1000 + (kept ? l.w[i] : (i * (l.b - l.a) * 1000) / ws.length);
      byKey.set(`${l.a}:${i}`, { wall: run.zero + at, n: norm(x) });
    });
  }
}
const said = [...byKey.values()];
// The player's position at wall time `ms`, between two samples.
const positionAt = (ms) => {
  const i = pos.findIndex((p) => p[0] > ms);
  if (i <= 0) return null;
  const [a, b] = [pos[i - 1], pos[i]];
  return b[0] === a[0] ? a[1] : a[1] + ((b[1] - a[1]) * (ms - a[0])) / (b[0] - a[0]);
};
const heardFirst = firstFrameArg === undefined ? null : rec.reportedStart - Number(firstFrameArg) * 1000;
const late = [];
const early = [];
for (const w of run.words) {
  const p = positionAt(w.at);
  const n = norm(w.w);
  if (p === null || n.length < 4) continue;
  const due = STREAM_CLOCK.momentOf(rec, p); // the moment the site believes plays at p
  const c = said.filter((x) => x.n === n && Math.abs(x.wall - due) <= 6000);
  if (c.length !== 1) continue;
  late.push((due - c[0].wall) / 1000);
  if (heardFirst !== null) early.push((c[0].wall - heardFirst) / 1000 - p);
}
const q = (a, f) => [...a].sort((x, y) => x - y)[Math.floor(f * (a.length - 1))];
const r3 = (x) => Math.round(x * 1000) / 1000;
const spread = (a) => (a.length ? { median: r3(q(a, 0.5)), p10: r3(q(a, 0.1)), p90: r3(q(a, 0.9)) } : null);
// The play rate since the last jump (the page's seek to `t` lands after the first samples).
let from = 0;
for (let i = 1; i < pos.length; i++) {
  if (Math.abs(pos[i][1] - pos[i - 1][1] - (pos[i][0] - pos[i - 1][0]) / 1000) > 2) from = i;
}
const playRate = pos.length - from < 2 ? null : (pos.at(-1)[1] - pos[from][1]) / ((pos.at(-1)[0] - pos[from][0]) / 1000);
console.log(JSON.stringify({
  platform,
  site_first_frame_s: STREAM_CLOCK.RECORDING_START[platform]?.seconds ?? 0,
  matched_words: late.length,
  play_rate: playRate === null ? null : Math.round(playRate * 10000) / 10000,
  shown_after_due_s: spread(late),
  ...(heardFirst === null ? {} : { early_vs_heard_s: spread(early) }),
}));
