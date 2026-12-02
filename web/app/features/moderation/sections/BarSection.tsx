"use client";

// Support-bar economics — the panel form of `/bar hr|fill`.
//
// These two are DOLLAR settings, not timer settings: `fill` is the bar's $
// target and `hr` is both the timer earn-rate AND the bar's segment size
// (segments = ceil(fill / hr) = hour marks). Colour is deliberately NOT here —
// it is a per-viewer setting in the Theme tab.

import { useId, useState } from "react";
import { postJson } from "@/app/lib/http";
import { SettingRow, CardSave, CardTitle, boxClass } from "@/app/components/SettingRows";
import { card } from "../shared";

export default function BarSection({ note }: { note: (m: string) => void }) {
  const [goal, setGoal] = useState("");
  const [rate, setRate] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useId();

  // Same proxy the `/bar hr|fill` commands use.
  async function send(body: unknown, ok: string) {
    try { await postJson("/api/mod/timer", body); note(ok); }
    catch { note("That didn't go through."); }
  }
  // The card's one Save: each value sent only when typed.
  async function save() {
    setBusy(true);
    try {
      if (goal.trim()) await send({ action: "fill", value: Number(goal) }, "Goal updated.");
      if (rate.trim()) await send({ action: "hr", value: Number(rate) }, "Rate updated.");
      setGoal(""); setRate("");
    } finally { setBusy(false); }
  }

  return (
    <section className={card} aria-label="Support bar">
      <CardTitle title="Support bar" />
      <form className="mt-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <SettingRow layout="line" name="Goal ($)" labelFor={`${id}-goal`} control={
          <input id={`${id}-goal`} className={boxClass("number")} value={goal} inputMode="decimal" placeholder="200" onChange={(e) => setGoal(e.target.value)} />
        } />
        <SettingRow layout="line" name="Rate ($ an hour)" labelFor={`${id}-rate`} control={
          <input id={`${id}-rate`} className={boxClass("number")} value={rate} inputMode="decimal" placeholder="40" onChange={(e) => setRate(e.target.value)} />
        } />
        <CardSave changes={(goal.trim() ? 1 : 0) + (rate.trim() ? 1 : 0)} busy={busy} what="Support bar" />
      </form>
    </section>
  );
}
