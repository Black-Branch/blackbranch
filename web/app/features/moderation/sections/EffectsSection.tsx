"use client";

// Low-timer effects — the page treatment as the clock runs down. These are
// BROADCAST-WIDE (every viewer sees them). The per-viewer accessibility opt-out
// lives in settings → Theme → Timer glow and only suppresses the page glow.

import { useId, useState } from "react";
import { postJson } from "@/app/lib/http";
import { useStreamTimer } from "@/app/lib/useStreamTimer";
import { Toggle } from "@/app/components/SettingsControls";
import { SettingRow, CardSave, CardTitle, boxClass } from "@/app/components/SettingRows";
import { card } from "../shared";

export default function EffectsSection({ note }: { note: (m: string) => void }) {
  const timer = useStreamTimer();
  const [threshold, setThreshold] = useState("");
  const [ramp, setRamp] = useState("");
  const [glow, setGlow] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useId();

  // These have no slash command — they ride the panel-only "config" action on
  // the shared /api/mod/timer proxy.
  async function send(config: Record<string, unknown>, ok: string) {
    setBusy(true);
    try { await postJson("/api/mod/timer", { action: "config", config }); note(ok); }
    catch { note("That didn't go through."); }
    finally { setBusy(false); }
  }
  // The card's one Save: what was typed, in one call.
  const typed: Record<string, number> = {
    ...(threshold.trim() ? { lowThresholdSec: Number(threshold) } : {}),
    ...(ramp.trim() ? { lowRampRate: Number(ramp) } : {}),
    ...(glow.trim() ? { lowGlowMax: Number(glow) } : {}),
  };
  async function save() {
    if (!Object.keys(typed).length) return;
    await send(typed, "Effects updated.");
    setThreshold(""); setRamp(""); setGlow("");
  }

  return (
    <section className={card} aria-label="Low-timer effects">
      <CardTitle title="Low-timer effects" />
      <form className="mt-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {/* The switch applies at once and sits above the boxes. */}
        <SettingRow layout="line" name="Pulse" control={
          <>
            <Toggle on={timer.effects.enabled} label="Pulse"
              onToggle={() => void send({ lowPulseEnabled: !timer.effects.enabled }, !timer.effects.enabled ? "Effects on." : "Effects off.")} />
            <span className="w-6 text-xs text-secondary">{timer.effects.enabled ? "On" : "Off"}</span>
          </>
        } />
        <SettingRow layout="line" name="Starts at (seconds left)" labelFor={`${id}-t`} control={
          <input id={`${id}-t`} className={boxClass("number")} value={threshold} inputMode="numeric" placeholder="300" onChange={(e) => setThreshold(e.target.value)} />
        } />
        <SettingRow layout="line" name="Ramp rate" labelFor={`${id}-r`} control={
          <input id={`${id}-r`} className={boxClass("number")} value={ramp} inputMode="decimal" placeholder="1.6" onChange={(e) => setRamp(e.target.value)} />
        } />
        <SettingRow layout="line" name="Glow ceiling" labelFor={`${id}-g`} control={
          <input id={`${id}-g`} className={boxClass("number")} value={glow} inputMode="decimal" placeholder="0.55" onChange={(e) => setGlow(e.target.value)} />
        } />
        <CardSave changes={Object.keys(typed).length} busy={busy} what="Low-timer effects" />
      </form>
    </section>
  );
}
