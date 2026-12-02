"use client";

// Timer controls — the panel form of `/timer start|pause|add|sub|cap`, plus the
// set-default control that has no command, and the ONLY way to open, extend or
// end a Fund-the-Night night: stream-api's /timer/night sits behind
// requireInternal, which no browser can satisfy, so without these buttons the
// feature has no caller at all.
//
// Values are LIVE off the timerState WS frame (useStreamTimer), so the panel
// tracks donations and scene-driven pauses without polling. This component owns
// only the writes.
//
// There is no "Lock at zero" control: a night ignores `lockAtZero` server-side
// (during a night the floor lock would refuse exactly the donations a deficit
// needs), and a legacy marathon (no night active) still honors the stored
// column, which nothing here needs to set. The field itself is untouched
// server-side and in `/api/mod/timer`'s config passthrough.

import { useId, useState } from "react";
import { HttpError, postJson, postJsonOrThrow } from "@/app/lib/http";
import { useStreamTimer } from "@/app/lib/useStreamTimer";
import { formatTimer } from "@/app/lib/timerLowState";
import { SettingRow, CardSave, CardTitle, StateLabel, boxClass, btn } from "@/app/components/SettingRows";
import { card } from "../shared";

/** "1h30m" | "90m" | "45s" | "90" (bare = seconds) — sent verbatim, stream-api parses. */
const DURATION_HINT = "1h30m";

/** Mirror of stream-api's parseDuration, for the one field that takes seconds
 *  rather than a duration string (`baseSec`). Keep the two in agreement. */
function toSeconds(raw: string): number {
  const str = raw.trim().toLowerCase();
  if (!str) return 0;
  if (/^\d+$/.test(str)) return parseInt(str, 10);
  const unit = (re: RegExp, mult: number) => {
    const hit = re.exec(str);
    return hit?.[1] ? Number(hit[1]) * mult : 0;
  };
  return unit(/(\d+)h/, 3600) + unit(/(\d+)m/, 60) + unit(/(\d+)s/, 1);
}

export default function TimerSection({ note }: { note: (m: string) => void }) {
  const timer = useStreamTimer();
  const [amount, setAmount] = useState("");
  const [baseInput, setBaseInput] = useState("");
  const [capInput, setCapInput] = useState("");
  const [nightEnd, setNightEnd] = useState("");
  const [nightHours, setNightHours] = useState("");
  const [nightSeed, setNightSeed] = useState("");
  const [nightTarget, setNightTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const id = useId();

  // Goes through the SAME /api/mod/timer proxy the `/timer …` slash commands
  // use, so the panel and the commands can never drift apart. `/api/mod/bar`
  // owns reset, because it zeroes the bar as well as the timer.
  // `postJson` returns the RESPONSE, not parsed JSON — read `seconds` from the
  // parsed body, or the refusal branch never fires and every refused adjust
  // toasts success.
  async function call(path: string, body: unknown, ok: string, isAdjust = false) {
    setBusy(true);
    try {
      const res = await postJson(path, body);
      if (!res.ok) {
        // stream-api refuses with a 400 and a sentence — a night is running,
        // a cap with no unit — and both proxies pass it through as { error }.
        note(await refusalText(res));
        return;
      }
      const d = (await res.json().catch(() => null)) as { seconds?: number; reason?: string } | null;
      // A refused adjust is a 200 with seconds: 0, not an error. stream-api
      // says why in `reason` (money.js /timer/adjust); the fallback is only
      // for a producer older than that field.
      note(isAdjust && d?.seconds === 0
        ? (d.reason || "No change — the timer refused that adjustment.")
        : ok);
    } catch {
      note("That didn't go through.");
    } finally {
      setBusy(false);
    }
  }

  /** The sentence in a refused response: `{ error }` from the proxies, or the
   *  raw text; generic when there is neither. */
  async function refusalText(res: Response): Promise<string> {
    const t = await res.text().catch(() => "");
    try {
      const parsed = JSON.parse(t) as { error?: unknown };
      if (typeof parsed?.error === "string" && parsed.error) return parsed.error;
    } catch { /* not JSON */ }
    return t && t.length < 200 ? t : "That didn't go through.";
  }

  // Fund the Night's lifecycle (stream-api /timer/night, via the same proxy).
  // Separate from `call` for one reason: stream-api REFUSES a night it cannot
  // read — an ambiguous "4" that is either 4am or 4pm, an encore on a night
  // with no priced blocks — with a 400 and a sentence saying which. Surfacing
  // that sentence is the same courtesy the cap refusal below already extends;
  // "That didn't go through." would leave k retyping a bedtime blind.
  async function callNight(
    night: {
      action: "start" | "extend" | "end" | "target";
      end?: string; hours?: number; targetUsd?: number; seedHours?: number;
    },
    ok: string,
  ) {
    setBusy(true);
    try {
      await postJsonOrThrow("/api/mod/timer", { action: "night", night });
      note(ok);
    } catch (e) {
      note(e instanceof HttpError ? e.message : "That didn't go through.");
    } finally {
      setBusy(false);
    }
  }

  // The card's one Save (the panels redesign's rule 3): the starting length and the cap, each
  // sent only when typed. A cap with no unit is refused BEFORE the call (stream-api also 400s it):
  // parseDuration reads "10" as 10 SECONDS, so a cap meant as 10 hours would become a 10-second
  // ceiling that clamps every donation's added time down to nothing for the whole stream.
  async function saveSettings() {
    if (capInput.trim() && /^\d+$/.test(capInput.trim())) {
      note("Cap needs a unit — e.g. 10h or 90m — or 'off'.");
      return;
    }
    if (baseInput.trim()) await call("/api/mod/timer", { action: "config", config: { baseSec: toSeconds(baseInput) } }, "Starting length updated.");
    if (capInput.trim()) await call("/api/mod/timer", { action: "cap", input: capInput }, "Cap updated.");
    setBaseInput(""); setCapInput("");
  }
  const changes = (baseInput.trim() ? 1 : 0) + (capInput.trim() ? 1 : 0);
  const box = (k: string) => `${id}-${k}`;

  return (
    <>
      <section className={card} aria-label="Timer">
        <CardTitle title="Timer" />
        <form className="mt-2" onSubmit={(e) => { e.preventDefault(); void saveSettings(); }}>
          <SettingRow layout="line" name={<span className="font-mono tabular-nums">{formatTimer(timer.remainingSec)}</span>} control={
            <>
              <StateLabel>{!timer.known ? "Connecting…" : timer.running ? "Running" : "Paused"}</StateLabel>
              {timer.locked && <StateLabel>Locked</StateLabel>}
              <button type="button" className={btn} disabled={busy} onClick={() => call("/api/mod/timer", { action: "start" }, "Timer started.")}>Start</button>
              <button type="button" className={btn} disabled={busy} onClick={() => call("/api/mod/timer", { action: "pause" }, "Timer paused.")}>Pause</button>
              <button type="button" className={btn} disabled={busy} onClick={() => call("/api/mod/bar", { action: "reset" }, "Bar and timer reset.")}>Reset</button>
            </>
          } />
          <SettingRow layout="line" name="Add or remove time" labelFor={box("amount")} control={
            <>
              <input id={box("amount")} className={boxClass("number")} value={amount} placeholder={DURATION_HINT} onChange={(e) => setAmount(e.target.value)} />
              <button type="button" className={btn} disabled={busy || !amount}
                onClick={() => call("/api/mod/timer", { action: "add", input: amount }, `Added ${amount}.`, true)}>Add</button>
              <button type="button" className={btn} disabled={busy || !amount}
                onClick={() => call("/api/mod/timer", { action: "sub", input: amount }, `Removed ${amount}.`, true)}>Remove</button>
            </>
          } />
          <SettingRow layout="line" name="Starting length" labelFor={box("base")} control={
            <input id={box("base")} className={boxClass("number")} value={baseInput} placeholder={DURATION_HINT} onChange={(e) => setBaseInput(e.target.value)} />
          } />
          <SettingRow layout="line" name="Longest it can run" labelFor={box("cap")} control={
            <input id={box("cap")} className={boxClass("number")} value={capInput} placeholder="8h or off" onChange={(e) => setCapInput(e.target.value)} />
          } />
          <CardSave changes={changes} busy={busy} what="Timer" />
        </form>
      </section>

      {/* Fund the Night. The night is opened as an END TIME in the
          broadcaster's own words ("11pm") and converted to a streamed duration
          once, at start — so this is a free-text field, not a duration picker:
          stream-api owns the parse and says what it could not read. Seed = the
          free hours the clock OPENS with (a night ignores the marathon's
          default starting time; blank = the 2h default). Target = the night's
          whole income goal in dollars: at start it replaces the computed
          price ($24 an hour over the whole clock) for that night, and "Set
          target" re-prices the RUNNING night — same curve, new total — for when
          a big donation would otherwise add insultingly little time.
          Every control here is an action, so the card has no Save. */}
      <section className={card} aria-label="Fund the Night">
        <CardTitle title="Fund the Night" />
        <div className="mt-2">
          <SettingRow layout="line" name="Ends at" labelFor={box("end")} control={
            <input id={box("end")} className={boxClass("short")} value={nightEnd} placeholder="11pm" onChange={(e) => setNightEnd(e.target.value)} />
          } />
          <SettingRow layout="line" name="Free hours" labelFor={box("seed")} control={
            <input id={box("seed")} className={boxClass("number")} value={nightSeed} type="number" min="0" step="0.5" placeholder="2" onChange={(e) => setNightSeed(e.target.value)} />
          } />
          <SettingRow layout="line" name="Income goal ($)" labelFor={box("target")} control={
            <>
              <input id={box("target")} className={boxClass("number")} value={nightTarget} type="number" min="1" step="1" placeholder="—" onChange={(e) => setNightTarget(e.target.value)} />
              <button type="button" className={btn} disabled={busy || !nightTarget}
                onClick={() => callNight({ action: "target", targetUsd: Number(nightTarget) }, `Target set — night repriced to $${nightTarget}.`)}>Set target</button>
            </>
          }>
            {/* A paid consequence (task 101 review B): pressing it changes what time costs mid-night. */}
            <p className="text-xs text-secondary" data-reprice>Set target re-prices a night that is running.</p>
          </SettingRow>
          <div className="flex justify-end gap-2 py-1.5">
            <button type="button" className={btn} disabled={busy || !nightEnd}
              onClick={() => callNight({
                action: "start", end: nightEnd,
                seedHours: nightSeed === "" ? undefined : Number(nightSeed),
                targetUsd: nightTarget === "" ? undefined : Number(nightTarget),
              }, "Night started.")}>Start night</button>
          </div>
          <SettingRow layout="line" name="Extend by (hours)" labelFor={box("hours")} control={
            <>
              <input id={box("hours")} className={boxClass("number")} value={nightHours} type="number" min="0.25" step="0.5" placeholder="1" onChange={(e) => setNightHours(e.target.value)} />
              <button type="button" className={btn} disabled={busy || !nightHours}
                onClick={() => callNight({ action: "extend", hours: Number(nightHours) }, `Night extended by ${nightHours}h.`)}>Extend</button>
              <button type="button" className={btn} disabled={busy} onClick={() => callNight({ action: "end" }, "Night ended.")}>End night</button>
            </>
          } />
        </div>
      </section>
    </>
  );
}
