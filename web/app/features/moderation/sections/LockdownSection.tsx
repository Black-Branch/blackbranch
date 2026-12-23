"use client";

// The raid panic switch (signups, cross-post, account age, ingest, sub-only, expiry). Internal to
// the `moderation` feature. Levers: Everything · Signups · Cross-posting · Minimum account age ·
// Ingest (per platform / All) · Sub only; the reason line appears only AFTER a lever is thrown,
// plus an expiry.
//
// This is the one control here you reach for while something bad is actively happening, which
// drives every choice below (the redesign of 2026-12-09):
//   • ONE card. Its title row IS the master control: the word Lockdown, the state as its label
//     (Open / Partially locked / Locked — derived from the levers, never stored), the expiry when
//     one is set, and a button that names what pressing does ("Lock everything", "Lift lockdown";
//     both when partially locked, the lock first). A panic button you have to operate twice under
//     pressure is two chances to do half of it.
//   • each lever is a switch, on = blocked, named by the thing it blocks: the switch's state is
//     the lever's state, so nothing has to say which of "Open" and "Blocked" a press leads to
//   • act fast, explain later: pressing a lever applies it at once, THEN the reason line shows
//     — you can explain afterwards, you cannot un-raid afterwards
//   • an expiry, so a lockdown nobody remembers to lift lifts itself

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { SettingRow, StateLabel, LockMark } from "@/app/components/SettingRows";
import { Toggle } from "@/app/components/SettingsControls";
import { getJson, postJson } from "@/app/lib/http";
import { INGEST_PLATFORMS, LOCKDOWN_EXPIRY, expiryBody, type ExpiryChoice } from "@/app/lib/lockdownLevers";
import { platformLabel } from "@/app/lib/platforms";
import { Card } from "@/app/components/chrome";
import { btn, input, timeAgo, shortName } from "../shared";
import { ageLeverText, type Checkable } from "../lockdownAge";

type Lockdown = {
  signupsDisabled: boolean;
  crosspostDisabled: boolean;
  minAccountAgeDays: number;
  ingestPaused: string[];
  subOnly: boolean;
  expiresAt: string | null;
  untilStreamEnd?: boolean;
  /** A stream is live now — "Until the stream ends" is offered only then. */
  live?: boolean;
  reason: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
  /** Homeserver sign-up: a bundle closes it with the signups lever; elsewhere it is managed outside
   *  Black Branch (null = could not be read). */
  homeserver?: { managed: "outside" } | { managed: "server"; registration: "open" | "closed" } | { managed: "bundle"; registration: "open" | "closed"; closedByLockdown: boolean; applied?: boolean } | null;
  /** Per platform, whether an account's age can be checked (stream-api /lockdown/checkable; null =
   *  could not be read). The age lever holds only the checkable ones. */
  checkable?: Checkable | null;
};

/** The signups lever's state label for sign-up on the homeserver — a site ban does not reach a
 *  Matrix account made there, so the lever closes that door too where it can (task 104: a label,
 *  not a sentence; the lock mark where the server's environment sets it). */
function HomeserverSignup({ h, signupsOn }: { h: Lockdown["homeserver"]; signupsOn: boolean }) {
  const label = (tone: "plain" | "good" | "warn", words: string, locked = false) => (
    <span className="inline-flex items-center gap-1" data-homeserver-signup={h?.managed ?? "unknown"}>
      {locked && <LockMark />}
      <StateLabel tone={tone}>{words}</StateLabel>
      {/* The lockdown's last change has not reached the homeserver (its render failed; it is retried). */}
      {h?.managed === "bundle" && h.applied === false && <StateLabel tone="warn">Retrying on the homeserver</StateLabel>}
    </span>
  );
  if (!h) return label("plain", "Homeserver sign-up: not read");
  if (h.managed === "outside") return label("warn", "Homeserver sign-up not covered");
  // The server's environment sets it (locked, serverLock.ts): the lever never writes over it.
  if (h.managed === "server") return label("plain", `Homeserver sign-up: ${h.registration}`, true);
  if (h.closedByLockdown) return label("good", "Homeserver sign-up closed too");
  if (h.registration === "closed") return label("plain", "Homeserver sign-up: closed");
  // Lever on and sign-up open: an admin opened it during the lockdown, and it stays as set.
  return signupsOn ? label("warn", "Homeserver sign-up: open") : label("plain", "Closes homeserver sign-up too");
}

type Levers = {
  signupsDisabled?: boolean;
  crosspostDisabled?: boolean;
  minAccountAgeDays?: number;
  ingestPaused?: string[];
  subOnly?: boolean;
  expiresInMinutes?: number | null;
  untilStreamEnd?: true;
  reason?: string | null;
};

// The default: 7 days catches accounts minted for the raid — the overwhelming majority — while
// still letting in someone who genuinely found the stream last week.
const DEFAULT_MIN_AGE_DAYS = 7;
const ALL_INGEST = [...INGEST_PLATFORMS];

/** Whether any lever blocks — the lockdown is on (Partially locked or Locked). */
function leversOn(s: Lockdown): boolean {
  return s.signupsDisabled === true || s.crosspostDisabled === true || (s.minAccountAgeDays ?? 0) > 0
    || (s.ingestPaused ?? []).length > 0 || s.subOnly === true;
}

/** An expiry moment as the card writes it ("Dec 9, 10:30 PM"). */
function moment(at: string | number): string {
  return new Date(at).toLocaleString([], { hour: "2-digit", minute: "2-digit", month: "short", day: "numeric" });
}

export default function LockdownSection({ note }: { note: (m: string) => void }) {
  const [state, setState] = useState<Lockdown | null>(null);
  const [reason, setReason] = useState("");
  // The reason line shows after a lever was thrown in this visit (act fast, explain later).
  const [askReason, setAskReason] = useState(false);
  // The picker shows what the server holds: "set" is an expiry moment that is not one of the
  // choices (a "15 min" picked earlier is a moment by now), shown as its own option.
  const [expiry, setExpiry] = useState<ExpiryChoice | "set">("none");
  const [customAt, setCustomAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const take = useCallback((s: Lockdown | null) => {
    setState(s);
    setExpiry(!s || !leversOn(s) ? "none" : s.untilStreamEnd ? "stream" : s.expiresAt ? "set" : "none");
  }, []);
  const reload = useCallback(async () => {
    take(await getJson<Lockdown>("/api/mod/lockdown").catch(() => null));
  }, [take]);
  useEffect(() => {
    getJson<Lockdown>("/api/mod/lockdown").then(take).catch(() => take(null));
  }, [take]);

  async function apply(levers: Levers, msg: string, { thrown = true } = {}) {
    setBusy(true);
    try {
      // A lever thrown with an expiry chosen carries it; lifting everything clears it.
      let body: Levers = { ...levers };
      if (thrown && !("expiresInMinutes" in body) && !body.untilStreamEnd && expiry !== "none" && expiry !== "set") {
        const e = expiryBody(expiry, { customAt, live: state?.live });
        if (!("error" in e)) body = { ...body, ...e };
      }
      const res = await postJson("/api/mod/lockdown", body);
      if (!res.ok) { note("Couldn't change lockdown."); return; }
      await reload();
      setConfirming(false);
      if (thrown) setAskReason(true);
      note(msg);
    } catch {
      note("Couldn't change lockdown.");
    } finally {
      setBusy(false);
    }
  }

  async function saveReason() {
    setBusy(true);
    try {
      const res = await postJson("/api/mod/lockdown", { reason: reason.trim() || null });
      if (!res.ok) { note("Couldn't save the reason."); return; }
      setReason("");
      setAskReason(false);
      await reload();
      note("Reason saved.");
    } finally { setBusy(false); }
  }

  const signups = state?.signupsDisabled === true;
  const crosspost = state?.crosspostDisabled === true;
  const minAge = state?.minAccountAgeDays ?? 0;
  const ageOn = minAge > 0;
  const paused = state?.ingestPaused ?? [];
  const subOnly = state?.subOnly === true;
  const age = ageLeverText(state?.checkable);
  const anyOn = state !== null && leversOn(state);
  const allOn = signups && crosspost && ageOn;

  const togglePlatform = (p: string) => {
    const next = paused.includes(p) ? paused.filter((x) => x !== p) : [...paused, p];
    void apply({ ingestPaused: next }, paused.includes(p) ? `${platformLabel(p)} chat taken in again.` : `${platformLabel(p)} chat PAUSED.`, { thrown: !paused.includes(p) });
  };

  // The state, derived from the levers: Locked = everything "Lock everything" throws is on.
  const stateWord = state === null ? "…" : allOn ? "Locked" : anyOn ? "Partially locked" : "Open";
  const expiryWord = !anyOn ? null : state?.untilStreamEnd ? "Lifts when the stream ends"
    : state?.expiresAt ? `Lifts ${moment(state.expiresAt)}` : null;
  const off = busy || state === null;

  return (
    <Card>
      {/* The master control: the title row names the state and offers what pressing does. On a
          narrow card the buttons take their own line as equal halves, never right-aligned alone (the
          row is its own size container). It is the card's own first line, not a Card title: the
          labels sit beside the word and the row wraps. */}
      <div className="@container flex min-h-7 flex-wrap items-center gap-x-2 gap-y-2" data-lockdown-master="">
        <h2 className="text-sm font-semibold text-body">Lockdown</h2>
        <span className="inline-flex" data-lockdown-state=""><StateLabel tone={anyOn ? "warn" : "plain"}>{stateWord}</StateLabel></span>
        {expiryWord && <span className="inline-flex" data-lockdown-expiry=""><StateLabel>{expiryWord}</StateLabel></span>}
        <span className="flex basis-full items-center gap-2 *:flex-1 @lg:ml-auto @lg:basis-auto @lg:flex-wrap @lg:*:flex-none">
          {!allOn && (confirming ? (
            <>
              <button
                className={`${btn} ${MASTER} border-amber-500/50 text-amber-300`}
                disabled={busy}
                onClick={() => apply(
                  { signupsDisabled: true, crosspostDisabled: true, minAccountAgeDays: DEFAULT_MIN_AGE_DAYS },
                  `LOCKED DOWN — signups and cross-posting blocked, accounts under ${DEFAULT_MIN_AGE_DAYS}d held.`
                )}
              >
                Confirm — lock everything
              </button>
              <button className={`${btn} ${MASTER}`} disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
            </>
          ) : (
            <button className={`${btn} ${MASTER} border-amber-500/40 text-amber-300`} disabled={off} onClick={() => setConfirming(true)}>
              Lock everything
            </button>
          ))}
          {anyOn && (
            <button
              className={`${btn} ${MASTER}`}
              disabled={busy}
              onClick={() => apply(
                { signupsDisabled: false, crosspostDisabled: false, minAccountAgeDays: 0, ingestPaused: [], subOnly: false, expiresInMinutes: null, reason: null },
                "Lockdown lifted — everything re-opened.",
                { thrown: false },
              )}
            >
              Lift lockdown
            </button>
          )}
        </span>
      </div>

      {anyOn && state?.updatedAt && (
        <p className="mt-1 text-xs text-secondary">
          Since {timeAgo(state.updatedAt)}
          {state.updatedBy ? ` · ${shortName(state.updatedBy)}` : ""}
          {state.reason ? ` · ${state.reason}` : ""}
        </p>
      )}

      {/* The reason line — only AFTER a lever was thrown. */}
      {askReason && anyOn && (
        <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); void saveReason(); }}>
          <input className={`${input} ${MASTER} w-full`} placeholder="Reason (optional)" value={reason}
            onChange={(e) => setReason(e.target.value)} disabled={busy} aria-label="Lockdown reason" autoFocus />
          <button type="submit" className={`${btn} ${MASTER}`} disabled={busy || !reason.trim()}>Save reason</button>
        </form>
      )}

      {/* One row per lever, a hairline between: the switch is on while the lever blocks. */}
      <div className="mt-3 divide-y divide-edge border-t border-edge">
        <Lever
          name="New signups"
          label="Block new signups"
          on={signups}
          busy={off}
          state={<HomeserverSignup h={state?.homeserver} signupsOn={signups} />}
          onToggle={() => apply(
            { signupsDisabled: !signups },
            !signups ? "New signups are now BLOCKED." : "New signups re-opened.",
            { thrown: !signups },
          )}
        />
        <Lever
          name="Cross-posting"
          label="Block cross-posting"
          on={crosspost}
          busy={off}
          onToggle={() => apply(
            { crosspostDisabled: !crosspost },
            !crosspost ? "Cross-posting to platforms is now BLOCKED." : "Cross-posting re-enabled.",
            { thrown: !crosspost },
          )}
        />
        <Lever
          name={`Minimum account age${ageOn ? ` — ${minAge}d` : ""}`}
          label="Minimum account age"
          on={ageOn}
          busy={off}
          // Which platforms it holds is stated HERE, at the switch: a platform whose account age
          // cannot be checked (all of Kick; Twitch without the app's keys; YouTube without an API
          // key) is never held, and the label says so.
          state={<>
            <span className="inline-flex" data-age-held=""><StateLabel>{age.held}</StateLabel></span>
            {age.notHeld && <span className="inline-flex" data-age-unknown=""><StateLabel tone="warn">{age.notHeld}</StateLabel></span>}
          </>}
          onToggle={() => apply(
            { minAccountAgeDays: ageOn ? 0 : DEFAULT_MIN_AGE_DAYS },
            ageOn ? "Account-age filter off." : age.armed(DEFAULT_MIN_AGE_DAYS),
            { thrown: !ageOn },
          )}
        />
        <Lever
          name="Sub only"
          label="Sub only"
          on={subOnly}
          busy={off}
          onToggle={() => apply(
            { subOnly: !subOnly },
            !subOnly ? "Sub-only chat is ON." : "Sub-only chat off.",
            { thrown: !subOnly },
          )}
        />
        <Lever
          name="Platform chat"
          label="Pause all platform chat"
          on={paused.length === ALL_INGEST.length}
          busy={off}
          onToggle={() => {
            const all = paused.length === ALL_INGEST.length;
            void apply({ ingestPaused: all ? [] : ALL_INGEST }, all ? "Every platform's chat taken in again." : "Chat from EVERY platform PAUSED.", { thrown: !all });
          }}
        />
        {INGEST_PLATFORMS.map((p) => (
          <Lever key={p} indent name={platformLabel(p)} label={`Pause ${platformLabel(p)} chat`}
            on={paused.includes(p)} busy={off} onToggle={() => togglePlatform(p)} />
        ))}

        {/* Expiry: applied with the next lever thrown, or now to a lockdown already on
            (15 min · 1 hour · until the stream ends · a custom moment). */}
        <div className={ROW}>
        <SettingRow layout="line" name="Lifts by itself" control={<>
        <select value={expiry} aria-label="Lockdown expiry"
          onChange={(e) => {
            const v = e.target.value as ExpiryChoice | "set";
            if (v === "set") return;
            const c = v;
            setExpiry(c);
            if (!anyOn || c === "custom") return;
            const b = expiryBody(c, { live: state?.live });
            if ("error" in b) { note(b.error); return; }
            void apply(b, "untilStreamEnd" in b ? "Lockdown lifts when the stream ends." : b.expiresInMinutes === null ? "Lockdown has no expiry." : `Lockdown lifts by itself in ${LOCKDOWN_EXPIRY.find((x) => x.key === c)?.label}.`, { thrown: false });
          }}
          className={`rounded-lg bg-surface-1 border border-edge px-2 py-1 text-xs text-body ${MASTER}`}>
          {expiry === "set" && state?.expiresAt && <option value="set">{moment(state.expiresAt)}</option>}
          {LOCKDOWN_EXPIRY.map((x) => (
            <option key={x.key} value={x.key} disabled={x.key === "stream" && !state?.live}>
              {x.key === "stream" && !state?.live ? `${x.label} (no stream live)` : x.label}
            </option>
          ))}
        </select>
        {expiry === "custom" && (
          <>
            <input type="datetime-local" value={customAt} onChange={(e) => setCustomAt(e.target.value)} aria-label="Lifts at"
              className={`rounded-lg bg-surface-1 border border-edge px-2 py-1 text-xs text-body ${MASTER}`} />
            {anyOn && (
              <button type="button" className={`${btn} ${MASTER}`} disabled={busy || !customAt} onClick={() => {
                const b = expiryBody("custom", { customAt });
                if ("error" in b) { note(b.error); return; }
                void apply(b, `Lockdown lifts by itself at ${new Date(customAt).toLocaleString([], { hour: "2-digit", minute: "2-digit", month: "short", day: "numeric" })}.`, { thrown: false });
              }}>Set</button>
            )}
          </>
        )}
      </>} />
        </div>
      </div>
    </Card>
  );
}

// On a touch screen every control here is at least a fingertip (44px) tall.
const MASTER = "pointer-coarse:min-h-11";
// A row of the list: on a touch screen it is 44px tall, so a switch's 44px tap area stays inside it.
const ROW = "flex min-h-7 flex-col justify-center pointer-coarse:min-h-11 py-0.5";

function Lever({ name, label, state, on, busy, onToggle, indent = false }: {
  name: string;
  /** The switch's accessible name: says what On does ("Block new signups"); it contains `name`. */
  label: string;
  state?: ReactNode; on: boolean; busy: boolean; onToggle: () => void;
  /** One platform under "Platform chat". */
  indent?: boolean;
}) {
  // One row of the guide's shape: the lever's name, its switch (on = blocked), and its state labels
  // after it (SettingRow's state slot, so a label never moves the switch).
  return (
    <div className={ROW} data-lever={label}>
      <SettingRow layout="line" name={indent ? <span className="pl-4">{name}</span> : name} state={state} control={
        <Toggle on={on} onToggle={onToggle} label={label} disabled={busy} className="tap-hit-44" />
      } />
    </div>
  );
}
