// Tests for the thin player's volume policy.
//
// Run: node --test app/lib/playerVolume.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  clampVolume, parseSavedVolume, isSilent, sliderPercent, unmuteVolume, VOLUME_KEY, RETIRED_VOLUME_KEYS,
  restorableVolume, shouldPersistAdapterRead, migrateVolume, MIN_RESTORE_VOLUME,
} from "./playerVolume.ts";

test("clamp keeps the element's range and survives garbage", () => {
  assert.equal(clampVolume(0.5), 0.5);
  assert.equal(clampVolume(-1), 0);
  assert.equal(clampVolume(2), 1);
  assert.equal(clampVolume(NaN), 0);
});

test("a corrupt saved value returns null, NOT 0", () => {
  // Returning 0 would silently mute a viewer because of a bad localStorage read.
  for (const raw of [null, "", "loud", "-0.5", "1.5", "Infinity"]) {
    assert.equal(parseSavedVolume(raw), null, `${JSON.stringify(raw)} should not parse`);
  }
});

test("a valid saved value round-trips, including the edges", () => {
  assert.equal(parseSavedVolume("0"), 0);
  assert.equal(parseSavedVolume("1"), 1);
  assert.equal(parseSavedVolume("0.35"), 0.35);
});

test("THE AUTOPLAY TRAP: nothing in this module can unmute", () => {
  // Restoring a level must never clear `muted` — startMuted is what makes
  // autoplay legal on mobile. If a restore unmuted, play() would be blocked and
  // the viewer would get a tap-to-play overlay instead of the stream.
  const src = readFileSync(join(process.cwd(), "app", "lib", "playerVolume.ts"), "utf8");
  assert.doesNotMatch(src, /muted\s*=/, "this module assigns `muted` — it must stay orthogonal");
  // And the restore effect in the player must not touch setMuted either.
  const player = readFileSync(
    join(process.cwd(), "app", "features", "player", "StreamplaceThinPlayer.tsx"), "utf8"
  );
  const restore = /Restore the saved volume[\s\S]*?\}, \[\]\);/.exec(player)?.[0] ?? "";
  assert.ok(restore, "the volume-restore effect was not found");
  assert.doesNotMatch(restore, /setMuted/,
    "the volume restore now unmutes — this breaks mobile autoplay");
});

test("both sources of silence read as silent", () => {
  assert.equal(isSilent(true, 0.8), true, "muted with volume up");
  assert.equal(isSilent(false, 0), true, "slider dragged to zero");
  assert.equal(isSilent(false, 0.8), false);
});

test("the slider shows 0 whenever silent, so it never contradicts the audio", () => {
  assert.equal(sliderPercent(true, 0.8), 0, "muted must not show 80%");
  assert.equal(sliderPercent(false, 0), 0);
  assert.equal(sliderPercent(false, 0.8), 80);
  assert.equal(sliderPercent(false, 0.005), 1, "rounds, never negative");
});

test("unmuting always lands somewhere audible", () => {
  assert.equal(unmuteVolume(0.4, 0.9), 0.4, "a non-zero level is kept as-is");
  assert.equal(unmuteVolume(0, 0.6), 0.6, "zeroed slider restores the last audible level");
  assert.equal(unmuteVolume(0, 0), 1, "no history → full, never 0 (that's a no-op button)");
});

// ── one level on the device ─────────────────────────────────────────────────

test("a level below the floor restores as ABSENT — never clamped up to the floor", () => {
  assert.equal(MIN_RESTORE_VOLUME, 0.05);
  assert.equal(restorableVolume("0.03"), null);
  assert.equal(restorableVolume("0"), null);
  assert.equal(restorableVolume("0.05"), 0.05);
  assert.equal(restorableVolume("1"), 1);
  assert.equal(restorableVolume("garbage"), null);
  assert.equal(restorableVolume(null), null);
});

test("an adapter read is persisted only when the viewer changed it, unmuted, above the floor", () => {
  assert.equal(shouldPersistAdapterRead({ volume: 1, muted: true }, 1), false, "muted");
  assert.equal(shouldPersistAdapterRead({ volume: 0.4, muted: true }, 1), false, "muted, even if changed");
  assert.equal(shouldPersistAdapterRead({ volume: 0.02, muted: false }, 1), false, "below the floor");
  assert.equal(shouldPersistAdapterRead({ volume: 1, muted: false }, 1), false, "unchanged since ready");
  assert.equal(shouldPersistAdapterRead({ volume: 0.995, muted: false }, 1), false, "within rounding of what we applied");
  assert.equal(shouldPersistAdapterRead({ volume: 0.4, muted: false }, 1), true, "the viewer moved it");
  assert.equal(shouldPersistAdapterRead(null, 1), false, "unreadable");
  assert.equal(shouldPersistAdapterRead({ volume: NaN, muted: false }, 1), false, "junk");
  assert.equal(shouldPersistAdapterRead({ volume: 0.4, muted: false }, null), false, "no ready baseline, no write");
});

const store = (init: Record<string, string>) => {
  const s = new Map(Object.entries(init));
  return { s, get: (k: string) => s.get(k) ?? null, set: (k: string, v: string) => { s.set(k, v); }, remove: (k: string) => { s.delete(k); } };
};

test("the one level starts as the level last set on our own player; an embed's key and the old single key are dropped", () => {
  assert.equal(VOLUME_KEY, "player_volume_device");
  const st = store({
    player_volume_native: "0.4", player_volume_youtube: "0.9", player_volume_twitch: "0.2", player_volume_peertube: "0.7", player_volume: "0.6",
  });
  migrateVolume(st.get, st.set, st.remove);
  assert.deepEqual(Object.fromEntries(st.s), { player_volume_device: "0.4" }, "an embed's own level may be the poison: never carried");
});

test("the one level is never overwritten by the move, and a near-silent level of ours is not carried", () => {
  const a = store({ player_volume_device: "0.3", player_volume_native: "0.8" });
  migrateVolume(a.get, a.set, a.remove);
  assert.deepEqual(Object.fromEntries(a.s), { player_volume_device: "0.3" });
  const b = store({ player_volume_native: "0.03", player_volume: "0.6" });
  migrateVolume(b.get, b.set, b.remove);
  assert.deepEqual([...b.s.keys()], []);
});

test("the move empties every retired key in every branch, and a second run is a no-op", () => {
  for (const v of ["0.6", "0.01", "junk", ""]) {
    const st = store(Object.fromEntries(RETIRED_VOLUME_KEYS.map((k) => [k, v])));
    migrateVolume(st.get, st.set, st.remove);
    for (const k of RETIRED_VOLUME_KEYS) assert.equal(st.s.has(k), false, `${k}=${v}`);
    const once = JSON.stringify([...st.s]);
    migrateVolume(st.get, st.set, st.remove);
    assert.equal(JSON.stringify([...st.s]), once, "idempotent");
  }
});
