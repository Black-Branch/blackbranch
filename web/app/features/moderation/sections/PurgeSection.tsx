"use client";

// The Purge section of the mod panel, extracted from ModPanel.tsx.
// Internal to the `moderation` feature — nothing outside can import it.

import { useState } from "react";
import { postJson } from "@/app/lib/http";
import { Card, Notice } from "@/app/components/chrome";
import { btn, shortName } from "../shared";
import { matrixServerName } from "@/app/lib/matrixConfig";
import { purgeRequest } from "@/app/lib/modRequests";
import { readRefusal, purgeDone, actedOn, chosenTarget, type ModChoice } from "@/app/lib/modQuickActions";
import { trackPropagation } from "@/app/lib/modPropagation";
import { useArm } from "@/app/lib/useArm";

// ─── Purge ────────────────────────────────────────────────────────────────────

export default function PurgeSection({ initialTarget }: { note?: (m: string) => void; initialTarget?: string }) {
  const [target, setTarget] = useState(initialTarget ?? "");
  const [hours, setHours] = useState("24");
  // The confirm is not lost by moving off the button (useArm).
  const { armed, arm: armIt, disarm, ref: armRef } = useArm();
  const setArmed = (on: boolean) => (on ? armIt() : disarm());
  const [busy, setBusy] = useState(false);
  // What the last press came to, said here until the next press (a purge of nobody is never "done").
  const [result, setResult] = useState<{ text: string; failed: boolean; choices?: ModChoice[] } | null>(null);

  // What was typed (the server finds the person, modTargetName.ts), or the choice pressed, sent
  // back as its id and matched exactly.
  async function purge(choice?: ModChoice) {
    const name = choice ? choice.id : target.trim();
    if (!name || busy) return;
    setBusy(true);
    setArmed(false);
    setResult(null);
    try {
      const res = await postJson("/api/mod/purge", purgeRequest(chosenTarget(choice, name), Number(hours) * 60));
      if (!res.ok) {
        const r = await readRefusal(res, `The purge was refused (${res.status}).`);
        setResult({ text: r.error, failed: true, choices: r.choices });
        return;
      }
      const d = await res.json().catch(() => ({} as { purged?: number; batchId?: string; target?: string; who?: string }));
      const who = d.who ?? choice?.label ?? (d.target?.startsWith("@") ? shortName(d.target) : name);
      setResult({ text: actedOn(purgeDone(d.purged), who, name), failed: false });
      trackPropagation(actedOn(purgeDone(d.purged), who, name), { batchId: d.batchId, platforms: [], purged: d.purged ?? 0 });
      setTarget("");
    } catch {
      setResult({ text: "The site could not be reached. Try again.", failed: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Purge messages">
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={target}
          onChange={(e) => {
            setTarget(e.target.value); setArmed(false);
            // The choices were for the name that was there: a new name asks again.
            setResult((r) => (r?.choices ? null : r));
          }}
          placeholder={`username or @user:${matrixServerName()}`}
          aria-label="Whose messages"
          className="flex-1 min-w-40 rounded-lg bg-surface-1 border border-edge px-3 py-1.5 text-sm text-body placeholder:text-muted outline-none focus:border-edge-strong"
        />
        <select
          value={hours}
          onChange={(e) => setHours(e.target.value)}
          className="rounded-lg bg-surface-1 border border-edge px-2 py-1.5 text-xs text-body outline-none focus:border-edge-strong"
        >
          <option value="1">last 1h</option>
          <option value="6">last 6h</option>
          <option value="24">last 24h</option>
        </select>
        <button
          ref={armRef}
          className={`${btn} ${armed ? "!bg-red-900/60 !text-red-100 !border-red-500/40" : "hover:!bg-red-900/50"}`}
          disabled={busy || !target.trim()}
          onClick={() => (armed ? void purge() : setArmed(true))}
        >
          {busy ? "Working…" : armed ? "Confirm purge?" : "Purge"}
        </button>
        {armed && <button className={btn} onClick={() => setArmed(false)}>Cancel</button>}
      </div>
      {result && (
        <div className="mt-2">
          <Notice tone={result.failed ? "bad" : "plain"} data-purge-result="">
            <div className={`flex flex-wrap items-center gap-2 text-sm ${result.failed ? "text-red-200" : "text-body"}`}>
              <span className="flex-1 min-w-40">{result.text}</span>
              {result.choices?.map((c) => (
                <button key={c.id} className={btn} disabled={busy} onClick={() => void purge(c)}>{c.label}</button>
              ))}
              <button aria-label="Dismiss" title="Dismiss" className="text-xs text-muted hover:text-strong" onClick={() => setResult(null)}>✕</button>
            </div>
          </Notice>
        </div>
      )}
      {/* The side effect a person sees on Twitch, said at the confirm step (task 104 fix 1): where the
          purge reaches Twitch (the person has an account there and the moderator's link can act), their
          messages are cleared by a one-second timeout (platformMod/index.ts). It says HOW, not that it
          will: this page cannot know whether it applies to this person. */}
      {armed && <p className="mt-2 text-xs text-secondary" data-purge-twitch="">On Twitch, a purge is a 1-second timeout.</p>}
    </Card>
  );
}
