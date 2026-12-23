"use client";

// The Ban section of the mod panel, extracted from ModPanel.tsx.
// Internal to the `moderation` feature — nothing outside can import it.
//
// The form starts on a 10-minute timeout, the gentlest action: a permanent ban is chosen on
// purpose, and only it asks to be confirmed. The button names the action it will take.

import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import { LoadingState } from "@/app/components/Spinner";
import { Card, Notice, Tile } from "@/app/components/chrome";
import { btn, timeAgo, shortName, timeLeft } from "../shared";
import { distinctNames } from "@/app/lib/modWho";
import { matrixServerName } from "@/app/lib/matrixConfig";
import { platformLabel } from "@/app/lib/platforms";
import { trackPropagation, type FanOut } from "@/app/lib/modPropagation";
import { siteBansChanged, readRefusal, actionDone, actedOn, chosenTarget, type ModChoice } from "@/app/lib/modQuickActions";
import { useArm } from "@/app/lib/useArm";
import { banFormDefaults, banButtonLabel, type BanDuration } from "../banForm";
import { HISTORY_WINDOWS, type HistoryWindow } from "@/app/lib/banHistory";
import { useCommunityHistory } from "@/app/lib/useCommunityHistory";

type KeptRoomBan = { userId: string; rooms: { roomId: string; label: string }[] };
type Ban = {
  matrixId: string; targetName: string | null; bannedBy: string; modName: string | null;
  reason: string | null; expiresAt: string | null; createdAt: string; failedPlatforms?: string[];
};

/** What the last press came to, said in the form until the next press or a dismiss. `asked`: the
 *  length of the request that answered with `choices` (a permanent one was already confirmed). */
type Result = { text: string; failed: boolean; choices?: ModChoice[]; asked?: BanDuration };

// ─── Active bans + ban form ───────────────────────────────────────────────────

export default function BanSection({ note, initialTarget }: { note: (m: string) => void; initialTarget?: string }) {
  const [bans, setBans] = useState<Ban[] | null>(null);
  const [target, setTarget] = useState(initialTarget ?? "");
  const [duration, setDuration] = useState<BanDuration>(banFormDefaults.duration);
  const [reason, setReason] = useState("");
  const [override, setOverride] = useState(false);
  // A ban or timeout also removes their messages of the last 24 hours, unless turned off for this one.
  const [alsoRemove, setAlsoRemove] = useState(true);
  // A permanent ban can also delete their community message history (banHistory.ts); default none.
  const [history, setHistory] = useState<HistoryWindow>(banFormDefaults.history);
  // A permanent ban asks once; the arm is not lost by moving off the button (useArm).
  const { armed, arm: armIt, disarm, ref: armRef } = useArm();
  const setArmed = (on: boolean) => (on ? armIt() : disarm());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  // A person picked from the choices while a permanent ban still waits on its confirm: the confirm
  // sends THIS person. It lives only while the confirm is armed.
  const [pickedId, setPicked] = useState<ModChoice | null>(null);
  const picked = armed ? pickedId : null;
  const deleteCommunityHistory = useCommunityHistory();

  // Room bans made in the community by hand and kept on the Community page (task 85).
  const [roomBans, setRoomBans] = useState<KeptRoomBan[]>([]);
  const load = useCallback(() => {
    getJson<{ bans: Ban[]; roomBans?: KeptRoomBan[] }>("/api/mod/bans").then((d) => { setBans(d.bans); setRoomBans(d.roomBans ?? []); }).catch(() => {});
  }, []);
  useEffect(load, [load]);

  const label = banButtonLabel(duration);

  // What was typed (the server finds the person, modTargetName.ts), or — after several people
  // matched — the choice pressed, sent back as its id and matched exactly, never searched again.
  async function applyBan(pressed?: ModChoice) {
    const choice = pressed ?? picked ?? undefined;
    const name = choice ? choice.id : target.trim();
    if (!name || busy) return;
    // A permanent ban asks once; the button says so. A person picked from the choices of a permanent
    // ban already confirmed IS the decision; one picked for any other request is held for the
    // confirm (another pick replaces it), and the confirm sends that person.
    if (duration === "perm" && (pressed ? result?.asked !== "perm" : !armed)) {
      setPicked(pressed ?? null);
      setArmed(true);
      return;
    }
    setArmed(false);
    setPicked(null);
    setBusy(true);
    setResult(null);
    try {
      const payload: Record<string, unknown> = { ...chosenTarget(choice, name), override, purge: alsoRemove };
      if (duration !== "perm") payload.durationMinutes = Number(duration);
      if (reason.trim()) payload.reason = reason.trim();
      const res = await postJson("/api/mod/ban", payload);
      if (!res.ok) {
        const r = await readRefusal(res, `The ban was refused (${res.status}).`);
        setResult({ text: r.error, failed: true, choices: r.choices, asked: duration });
        load();
        return;
      }
      const d = await res.json().catch(() => ({} as { applied?: boolean; kept?: string; identitiesKeepBan?: number; target?: string; who?: string; accountIds?: string[] } & FanOut));
      const purged = typeof d.purged === "number" ? d.purged : null;
      const matrixId = typeof d.target === "string" ? d.target : name;
      if (d.applied === false) {
        setResult({ failed: true, text: d.kept === "permanent"
          ? "Kept the existing permanent ban — check Override to downgrade deliberately."
          : "Kept the existing longer timeout — check Override to shorten deliberately." });
      } else {
        const keep = d.identitiesKeepBan ?? 0;
        // Who the server acted on, in words that tell them from a namesake (modWho.ts): the server's
        // own (the typed name's person; every account when it reached several), else the choice pressed.
        const who = d.who ?? choice?.label ?? (matrixId.startsWith("@") ? shortName(matrixId) : name);
        const done = `${actionDone(duration === "perm" ? null : Number(duration))} · ${who}.` +
          (purged ? ` Removed ${purged} recent ${purged === 1 ? "message" : "messages"}.` : "") +
          (d.purgeFailed ? " Their messages couldn't be removed. Purge them by hand." : "") +
          (keep > 0 ? ` ${keep} linked ${keep === 1 ? "identity keeps its" : "identities keep their"} own ban — Unban lifts it.` : "");
        setResult({ text: done, failed: false });
        trackPropagation(actedOn(actionDone(duration === "perm" ? null : Number(duration)), who, name), d);
        siteBansChanged();
        const window = duration === "perm" ? history : "none";
        setTarget("");
        setReason("");
        setOverride(false);
        setAlsoRemove(true);
        setHistory(banFormDefaults.history);
        // Then their community lines, from this moderator's own client (the ban stands either way):
        // every account the ban reached (a person found by a shared identity has several; the
        // canonical id itself is nobody in the community).
        const accounts = Array.isArray(d.accountIds) ? d.accountIds.filter((a: unknown): a is string => typeof a === "string") : matrixId.startsWith("@") ? [matrixId] : [];
        if (window !== "none") {
          for (const account of accounts) {
            const line = await deleteCommunityHistory({
              targetId: account, window, reason: reason.trim() || undefined,
              siteRemoved: purged, batchId: typeof d.batchId === "string" ? d.batchId : null,
              onProgress: (p) => { if (p) setResult({ text: `${done} ${p}`, failed: false }); },
            });
            if (line) setResult({ text: `${done} ${line}`, failed: false });
          }
        }
      }
      load();
    } catch {
      setResult({ text: "The site could not be reached. Try again.", failed: true });
    } finally {
      setBusy(false);
    }
  }

  async function unban(matrixId: string) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await postJson("/api/mod/ban", { targetId: matrixId }, "DELETE");
      note(res.ok ? `Unbanned ${shortName(matrixId)}.` : (await readRefusal(res, `The unban was refused (${res.status}).`)).error);
      if (res.ok) { trackPropagation("Unban", (await res.json().catch(() => ({}))) as FanOut); siteBansChanged(); }
      load();
    } catch {
      note("The site could not be reached. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Bans" data-repeats-place="">

      <div className="flex flex-wrap items-center gap-2 mb-2">
        <input
          value={target}
          onChange={(e) => {
            setTarget(e.target.value); setArmed(false);
            // The choices were for the name that was there: a new name asks again.
            setResult((r) => (r?.choices ? null : r));
          }}
          placeholder={`username or @user:${matrixServerName()}`}
          aria-label="Who"
          className="flex-1 min-w-40 rounded-lg bg-surface-1 border border-edge px-3 py-1.5 text-sm text-body placeholder:text-muted outline-none focus:border-edge-strong"
        />
        <select
          value={duration}
          onChange={(e) => { setDuration(e.target.value as BanDuration); setArmed(false); }}
          aria-label="How long"
          className="rounded-lg bg-surface-1 border border-edge px-2 py-1.5 text-xs text-body outline-none focus:border-edge-strong"
        >
          <option value="10">10m timeout</option>
          <option value="60">1h timeout</option>
          <option value="1440">24h timeout</option>
          <option value="10080">7d timeout</option>
          <option value="perm">Permanent ban</option>
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <input
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          maxLength={500}
          placeholder="Reason (optional)"
          aria-label="Reason"
          className="flex-1 min-w-40 rounded-lg bg-surface-1 border border-edge px-3 py-1.5 text-sm text-body placeholder:text-muted outline-none focus:border-edge-strong"
        />
        <label className="flex items-center gap-1.5 text-xs text-secondary select-none">
          <input type="checkbox" checked={alsoRemove} onChange={(e) => setAlsoRemove(e.target.checked)} />
          Also remove their recent messages
        </label>
        {duration === "perm" && (
          <label className="flex items-center gap-1.5 text-xs text-secondary select-none">
            Community history
            <select value={history} onChange={(e) => { setHistory(e.target.value as HistoryWindow); setArmed(false); }}
              aria-label="Delete message history"
              className="rounded-lg bg-surface-1 border border-edge px-2 py-1 text-xs text-body outline-none focus:border-edge-strong">
              {HISTORY_WINDOWS.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
            </select>
          </label>
        )}
        <label className="flex items-center gap-1.5 text-xs text-secondary select-none">
          <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} />
          Override
        </label>
        <button
          ref={armRef}
          className={`${btn} ${armed ? "!bg-red-900/60 !text-red-100 !border-red-500/40" : "hover:!bg-red-900/50"}`}
          disabled={busy || !target.trim()}
          onClick={() => void applyBan()}
        >
          {busy ? "Working…" : armed ? "Confirm permanent ban?" : label}
        </button>
        {armed && (
          <button className={btn} onClick={() => setArmed(false)}>Cancel</button>
        )}
      </div>
      {result && (
        <div className="mb-4">
          <Notice tone={result.failed ? "bad" : "plain"} data-ban-result="">
            <div className={`flex flex-wrap items-center gap-2 text-sm ${result.failed ? "text-red-200" : "text-body"}`}>
              <span className="flex-1 min-w-40">{result.text}</span>
              {result.choices?.map((c) => (
                <button key={c.id} aria-pressed={picked?.id === c.id}
                  className={`${btn} ${picked?.id === c.id ? "!border-red-500/40 !bg-red-900/60 !text-red-100" : ""}`}
                  disabled={busy} onClick={() => void applyBan(c)}>{c.label}</button>
              ))}
              <button aria-label="Dismiss" title="Dismiss" className="text-xs text-muted hover:text-strong"
                onClick={() => {
                  setResult(null);
                  // A pick waiting on the confirm goes with its choices: nothing the screen no longer shows is sent.
                  if (pickedId) { setPicked(null); setArmed(false); }
                }}>✕</button>
            </div>
          </Notice>
        </div>
      )}

      {bans === null ? (
        <LoadingState />
      ) : bans.length === 0 ? (
        <p className="text-xs text-muted">No active bans</p>
      ) : (
        <ul className="space-y-1.5">
          {(() => { const names = distinctNames(bans.map((x) => ({ id: x.matrixId, name: shortName(x.matrixId, x.targetName) }))); return bans.map((b) => (
            <Tile as="li" key={b.matrixId} trailing={
              <button className={`${btn} hover:!bg-emerald-900/50`} disabled={busy} onClick={() => unban(b.matrixId)}>
                Unban
              </button>
            }>
              {/* A long name or reason wraps inside the row's own space; Unban keeps its place. */}
              <div className="text-sm break-words">
                <span className="text-body font-medium">{names.get(b.matrixId)}</span>
                <span className={`ml-2 text-xs ${b.expiresAt ? "text-yellow-400/90" : "text-red-400/90"}`}>
                  {b.expiresAt ? `timeout · ${timeLeft(b.expiresAt)}` : "permanent"}
                </span>
                {!!b.failedPlatforms?.length && (
                  <span className="ml-2 text-xs text-red-400" title={`Failed on ${b.failedPlatforms.map(platformLabel).join(", ")}`}>
                    ✗ {b.failedPlatforms.map(platformLabel).join(", ")} · retry in Mod history
                  </span>
                )}
                {b.reason && <span className="ml-2 text-xs text-muted">“{b.reason}”</span>}
                <span className="ml-2 text-xs text-muted">by {shortName(b.bannedBy, b.modName)} · {timeAgo(b.createdAt)}</span>
              </div>
            </Tile>
          )); })()}
        </ul>
      )}
      {roomBans.length > 0 && (
        <div className="mt-3" data-kept-room-bans>
          <h3 className="text-xs font-medium text-secondary">Community bans</h3>
          <ul className="mt-1.5 space-y-1.5">
            {roomBans.map((b) => (
              <Tile as="li" key={b.userId}>
                <div className="text-sm">
                  <span className="text-body font-medium break-all">{shortName(b.userId, null)}</span>
                  <span className="ml-2 text-xs text-red-400/90">permanent</span>
                  <span className="ml-2 text-xs text-muted">in {b.rooms.map((r) => r.label).join(", ")}</span>
                </div>
              </Tile>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
