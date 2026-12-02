"use client";
import { useEffect, useState } from "react";
import { getJson } from "@/app/lib/http";

// Here now: how many people are on the site right now, and how many of them are in Community
// (`community`). Signed-in only — the same counts the Community member list heads its list with
// (GET /api/presence, which asks for an account; invisible people are never counted). Asked when
// the pane is on screen, then every minute while it stays there. A failed ask keeps the last
// answer.
const POLL_MS = 60_000;
type Counts = { onSite: number; inCommunity: number };

export function HereWidget({ active, community = true }: { active: boolean; community?: boolean }) {
  const [counts, setCounts] = useState<Counts | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!active) return;
    let gone = false;
    const load = () => {
      getJson<{ counts?: Counts }>("/api/presence")
        .then((d) => { if (!gone && d.counts) { setCounts(d.counts); setFailed(false); } })
        .catch(() => { if (!gone) setFailed(true); });
    };
    load();
    const id = setInterval(() => { if (!document.hidden) load(); }, POLL_MS);
    return () => { gone = true; clearInterval(id); };
  }, [active]);
  if (!counts) return <p>{failed ? "Couldn't load right now." : "Loading…"}</p>;
  return (
    <p className="flex flex-wrap gap-x-3">
      <span><span className="text-strong font-semibold tabular-nums">{counts.onSite}</span> on the site</span>
      {community && <span><span className="text-strong font-semibold tabular-nums">{counts.inCommunity}</span> in Community</span>}
    </p>
  );
}
