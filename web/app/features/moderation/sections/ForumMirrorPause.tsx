"use client";

// Beside the lockdown: a moderator's pause of the forum mirror (the site forum ↔ Discord). While
// paused nothing crosses either way; it waits and goes when resumed. Shown only while an admin has
// the mirror on. The route checks the moderator itself (api/mod/forum-mirror).

import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import { Card } from "@/app/components/chrome";
import { btn, timeAgo, shortName } from "../shared";
import { SettingRow, StateLabel } from "@/app/components/SettingRows";

type State = { enabled: boolean; paused: boolean; pausedAt: string | null; pausedBy: string | null };

export default function ForumMirrorPause({ note }: { note: (m: string) => void }) {
  const [s, setS] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { getJson<State>("/api/mod/forum-mirror", { cache: "no-store" }).then(setS).catch(() => setS(null)); }, []);
  useEffect(() => { load(); }, [load]);
  if (!s?.enabled) return null;
  const press = async (paused: boolean) => {
    setBusy(true);
    try {
      const res = await postJson("/api/mod/forum-mirror", { paused });
      note(res.ok ? (paused ? "Forum mirror paused." : "The forum mirror is running again.") : "Not changed.");
    } catch { note("The site did not answer. Try again."); } finally { setBusy(false); load(); }
  };
  return (
    <Card title="Forum mirror" data-forum-mirror-pause={s.paused ? "paused" : "running"}>
      <div className="space-y-2">
        <SettingRow layout="line" name="Site forum ↔ Discord" control={
          <button type="button" className={btn} disabled={busy} onClick={() => void press(!s.paused)}>{s.paused ? "Resume the mirror" : "Pause the mirror"}</button>
        } state={s.paused
          ? <StateLabel tone="warn">{`Paused${s.pausedAt ? ` ${timeAgo(s.pausedAt)}` : ""}${s.pausedBy ? ` by ${shortName(s.pausedBy)}` : ""}`}</StateLabel>
          : <StateLabel tone="good">Running</StateLabel>} />
        {/* What Resume does, said before it is pressed (task 104 "stays"): it publishes what was held,
            each post checked again (bans, the word filter), and drops what waited over a day. */}
        {s.paused && <p className="text-xs text-secondary" data-resume-consequence="">Resume sends what was held, each post checked again; posts held over a day are dropped.</p>}
      </div>
    </Card>
  );
}
