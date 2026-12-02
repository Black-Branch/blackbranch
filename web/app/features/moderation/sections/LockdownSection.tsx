"use client";

// The raid panic switch (signups, cross-post, account age, ingest, sub-only, expiry). Internal to
// the `moderation` feature. Levers: Everything · Signups · Cross-posting · Minimum account age ·
// Ingest (per platform / All) · Sub only; the reason line appears only AFTER a lever is thrown,
// plus an expiry.
//
// This is the one control here you reach for while something bad is actively happening, which
// drives every choice below:
//   • current state is the loudest thing in the card — mid-raid the question is "is it ON?"
//   • ONE button locks everything, because a panic button you have to operate twice under
//     pressure is two chances to do half of it
//   • it says plainly what it does NOT do — the fear that stops someone pressing this is "will I
//     lock out the whole community?"
//   • act fast, explain later: pressing a lever applies it at once, THEN the reason line shows
//     — you can explain afterwards, you cannot un-raid afterwards
//   • an expiry, so a lockdown nobody remembers to lift lifts itself

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { SettingRow, StateLabel, LockMark } from "@/app/components/SettingRows";
import { getJson, postJson } from "@/app/lib/http";
import { INGEST_PLATFORMS, LOCKDOWN_EXPIRY, expiryBody, type ExpiryChoice } from "@/app/lib/lockdownLevers";
import { platformLabel } from "@/app/lib/platforms";
import { card, h2, btn, input, timeAgo, shortName } from "../shared";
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

export default function LockdownSection({ note }: { note: (m: string) => void }) {
  const [state, setState] = useState<Lockdown | null>(null);
  const [reason, setReason] = useState("");
  // The reason line shows after a lever was thrown in this visit (act fast, explain later).
  const [askReason, setAskReason] = useState(false);
  const [expiry, setExpiry] = useState<ExpiryChoice>("none");
  const [customAt, setCustomAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const reload = useCallback(async () => {
    setState(await getJson<Lockdown>("/api/mod/lockdown").catch(() => null));
  }, []);
  useEffect(() => {
    getJson<Lockdown>("/api/mod/lockdown").then(setState).catch(() => setState(null));
  }, []);

  async function apply(levers: Levers, msg: string, { thrown = true } = {}) {
    setBusy(true);
    try {
      // A lever thrown with an expiry chosen carries it; lifting everything clears it.
      let body: Levers = { ...levers };
      if (thrown && !("expiresInMinutes" in body) && !body.untilStreamEnd && expiry !== "none") {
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
  const anyOn = signups || crosspost || ageOn || paused.length > 0 || subOnly;
  const allOn = signups && crosspost && ageOn;

  const togglePlatform = (p: string) => {
    const next = paused.includes(p) ? paused.filter((x) => x !== p) : [...paused, p];
    void apply({ ingestPaused: next }, paused.includes(p) ? `${platformLabel(p)} chat taken in again.` : `${platformLabel(p)} chat PAUSED.`, { thrown: !paused.includes(p) });
  };

  return (
    <section className={card}>
      <h2 className={h2}>Raid lockdown</h2>

      <div className="flex items-center gap-2 mb-1">
        <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${anyOn ? "bg-amber-400" : "bg-emerald-500"}`} />
        <span className={`text-sm font-semibold ${anyOn ? "text-amber-400" : "text-body"}`}>
          {state === null ? "…" : allOn ? "LOCKED DOWN" : anyOn ? "Partially locked" : "Open"}
        </span>
      </div>

      {anyOn && state?.updatedAt && (
        <p className="text-xs text-secondary mb-2">
          Since {timeAgo(state.updatedAt)}
          {state.updatedBy ? ` · ${shortName(state.updatedBy)}` : ""}
          {state.reason ? ` · ${state.reason}` : ""}
          {state.untilStreamEnd ? " · lifts when the stream ends"
            : state.expiresAt ? ` · lifts by itself ${new Date(state.expiresAt).toLocaleString([], { hour: "2-digit", minute: "2-digit", month: "short", day: "numeric" })}` : " · no expiry"}
        </p>
      )}

      {/* The reason line — only AFTER a lever was thrown. */}
      {askReason && anyOn && (
        <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); void saveReason(); }}>
          <input className={`${input} w-full`} placeholder="Reason (optional)" value={reason}
            onChange={(e) => setReason(e.target.value)} disabled={busy} aria-label="Lockdown reason" autoFocus />
          <button type="submit" className={btn} disabled={busy || !reason.trim()}>Save reason</button>
        </form>
      )}

      {/* Expiry: applied with the next lever thrown, or now to a lockdown already on
          (15 min · 1 hour · until the stream ends · a custom moment). */}
      <div className="mb-3">
      <SettingRow layout="line" name="Lifts by itself" control={<>
        <select value={expiry} aria-label="Lockdown expiry"
          onChange={(e) => {
            const c = e.target.value as ExpiryChoice;
            setExpiry(c);
            if (!anyOn || c === "custom") return;
            const b = expiryBody(c, { live: state?.live });
            if ("error" in b) { note(b.error); return; }
            void apply(b, "untilStreamEnd" in b ? "Lockdown lifts when the stream ends." : b.expiresInMinutes === null ? "Lockdown has no expiry." : `Lockdown lifts by itself in ${LOCKDOWN_EXPIRY.find((x) => x.key === c)?.label}.`, { thrown: false });
          }}
          className="rounded-lg bg-surface-1 border border-edge px-2 py-1 text-xs text-body">
          {LOCKDOWN_EXPIRY.map((x) => (
            <option key={x.key} value={x.key} disabled={x.key === "stream" && !state?.live}>
              {x.key === "stream" && !state?.live ? `${x.label} (no stream live)` : x.label}
            </option>
          ))}
        </select>
        {expiry === "custom" && (
          <>
            <input type="datetime-local" value={customAt} onChange={(e) => setCustomAt(e.target.value)} aria-label="Lifts at"
              className="rounded-lg bg-surface-1 border border-edge px-2 py-1 text-xs text-body" />
            {anyOn && (
              <button type="button" className={btn} disabled={busy || !customAt} onClick={() => {
                const b = expiryBody("custom", { customAt });
                if ("error" in b) { note(b.error); return; }
                void apply(b, `Lockdown lifts by itself at ${new Date(customAt).toLocaleString([], { hour: "2-digit", minute: "2-digit", month: "short", day: "numeric" })}.`, { thrown: false });
              }}>Set</button>
            )}
          </>
        )}
      </>} />
      </div>

      {/* Master control. Present first and styled loudest: in the moment that matters you want
          one button, not a decision about which pipe to close. */}
      <div className="flex flex-wrap items-center gap-2 mb-3">
        {anyOn && (
          <button
            className={btn}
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
        {!allOn && (confirming ? (
          <>
            <button
              className={`${btn} border-amber-500/50 text-amber-300`}
              disabled={busy}
              onClick={() => apply(
                { signupsDisabled: true, crosspostDisabled: true, minAccountAgeDays: DEFAULT_MIN_AGE_DAYS },
                `LOCKED DOWN — signups and cross-posting blocked, accounts under ${DEFAULT_MIN_AGE_DAYS}d held.`
              )}
            >
              Confirm — lock everything
            </button>
            <button className={btn} disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
          </>
        ) : (
          <button
            className={`${btn} border-amber-500/40 text-amber-300`}
            disabled={busy || state === null}
            onClick={() => setConfirming(true)}
          >
            Lock everything
          </button>
        ))}
      </div>

      {/* Individual levers, for the considered case rather than the panic one. */}
      <div className="space-y-1 border-t border-edge pt-3">
        <Lever
          label="New signups"
          on={signups}
          busy={busy || state === null}
          state={<HomeserverSignup h={state?.homeserver} signupsOn={signups} />}
          onToggle={() => apply(
            { signupsDisabled: !signups },
            !signups ? "New signups are now BLOCKED." : "New signups re-opened.",
            { thrown: !signups },
          )}
        />
        <Lever
          label="Cross-posting"
          on={crosspost}
          busy={busy || state === null}
          onToggle={() => apply(
            { crosspostDisabled: !crosspost },
            !crosspost ? "Cross-posting to platforms is now BLOCKED." : "Cross-posting re-enabled.",
            { thrown: !crosspost },
          )}
        />
        <Lever
          label={`Minimum account age${ageOn ? ` — ${minAge}d` : ""}`}
          on={ageOn}
          busy={busy || state === null}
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
          label="Sub only"
          on={subOnly}
          busy={busy || state === null}
          onToggle={() => apply(
            { subOnly: !subOnly },
            !subOnly ? "Sub-only chat is ON." : "Sub-only chat off.",
            { thrown: !subOnly },
          )}
        />
        <SettingRow layout="line" name="Platform chat" control={
          <span className="flex flex-wrap gap-1" role="group" aria-label="Pause a platform's chat">
            {INGEST_PLATFORMS.map((p) => (
              <button key={p} type="button" aria-pressed={paused.includes(p)} disabled={busy || state === null}
                className={`${btn} ${paused.includes(p) ? "border-amber-500/50 text-amber-300" : ""}`}
                onClick={() => togglePlatform(p)}>
                {platformLabel(p)}
              </button>
            ))}
            <button type="button" disabled={busy || state === null}
              className={`${btn} ${paused.length === ALL_INGEST.length ? "border-amber-500/50 text-amber-300" : ""}`}
              onClick={() => {
                const all = paused.length === ALL_INGEST.length;
                void apply({ ingestPaused: all ? [] : ALL_INGEST }, all ? "Every platform's chat taken in again." : "Chat from EVERY platform PAUSED.", { thrown: !all });
              }}>
              All
            </button>
          </span>
        } state={paused.length ? <StateLabel tone="warn">{`Paused: ${paused.map(platformLabel).join(", ")}`}</StateLabel> : undefined} />
      </div>
    </section>
  );
}

function Lever({ label, state, on, busy, onToggle }: {
  label: string; state?: ReactNode; on: boolean; busy: boolean; onToggle: () => void;
}) {
  // One row of the guide's shape: the lever's name, its button (it names the state it is in), and
  // its state labels after it (SettingRow's state slot, so a label never moves the button).
  return (
    <SettingRow layout="line" name={label} state={state} control={
      <button
        className={`${btn} shrink-0 min-w-20 ${on ? "border-amber-500/50 text-amber-300" : ""}`}
        disabled={busy}
        onClick={onToggle}
        aria-label={`${label}: ${on ? "blocked" : "open"}`}
      >
        {on ? "Blocked" : "Open"}
      </button>
    } />
  );
}
