"use client";

// The Live subtitles card's figures: this stream's subtitle translation cost against its cap, and
// the last stream's after-stream text cost against its own (stream-api captions.js and
// after-stream-text.js, through /api/admin/captions), with a state word when translation cannot run
// because a price is unset, when the cap stopped it, or when the after-stream text reached its cap.
// Nothing while the module is off or the figures cannot be read; no after-stream line before a
// transcript.

import { useEffect, useState } from "react";
import { getJson } from "@/app/lib/http";
import { StateLabel } from "@/app/components/SettingRows";

type Cost = { spentUsd: number; capUsd: number };
type Spend = { on: false } | ({ on: true; capped: boolean; priced: boolean; after: Cost | null } & Cost);

const usd = (n: number) => `$${n.toFixed(2)}`;

export function CaptionsSpend() {
  const [spend, setSpend] = useState<Spend | null>(null);
  useEffect(() => {
    let live = true;
    getJson<Spend>("/api/admin/captions").then((s) => { if (live) setSpend(s); }, () => {});
    return () => { live = false; };
  }, []);
  if (!spend?.on) return null;
  const after = spend.after;
  return (
    <div className="mt-2 space-y-1 border-t border-edge pt-2 text-sm">
      <p className="flex items-center gap-2" data-captions-spend>
        <span className="mr-auto text-secondary">Translation this stream</span>
        <span className="tabular-nums text-strong">{usd(spend.spentUsd)} / {usd(spend.capUsd)}</span>
        {!spend.priced ? <StateLabel tone="warn">Set both prices to translate</StateLabel>
          : spend.capped && <StateLabel tone="warn">Stopped</StateLabel>}
      </p>
      {after && (
        <p className="flex items-center gap-2" data-captions-after-spend>
          <span className="mr-auto text-secondary">After-stream text, last stream</span>
          <span className="tabular-nums text-strong">{usd(after.spentUsd)} / {usd(after.capUsd)}</span>
          {after.spentUsd >= after.capUsd && <StateLabel tone="warn">Stopped</StateLabel>}
        </p>
      )}
    </div>
  );
}
