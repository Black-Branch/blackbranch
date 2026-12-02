"use client";

// Admin Panel → Platforms → Emotes: where the site's emotes come from (the global 7TV, BTTV and FFZ
// sets, and each platform channel's own), which channel id each channel set is looked up by, how
// many each set gave at the last check, and Refresh. The emote list rebuilds itself every half
// hour; Refresh is for an emote added mid-stream.
//
// What this release does not have (switching one set off, approving an emote before it shows) is
// neither offered nor announced on the page (task 103: no "not in this release" card).

import { useState } from "react";
import { postJson } from "@/app/lib/http";
import type { InstanceView } from "@/app/lib/instanceAdminView";
import { SettingRow, StateLabel } from "@/app/components/SettingRows";
import { card, h2, btn, chip } from "./parts";

type Slice = { id: string; fresh: number; prev: number; kept: "fresh" | "last-good" };

/** Every set the site reads, by where it comes from (task 103 fix 1: a missing channel is said once
 *  per platform, the sets that need it listed under it). `short` is the set's name inside its group;
 *  `needs` the channel id it is looked up by (null = a global set, needs none). */
type Group = "global" | "twitch" | "kick";
const SETS: readonly { id: string; group: Group; short: string; needs: string | null }[] = [
  { id: "7tv:global", group: "global", short: "7TV", needs: null },
  { id: "bttv:global", group: "global", short: "BTTV", needs: null },
  { id: "ffz:global", group: "global", short: "FFZ", needs: null },
  { id: "twitch:channel", group: "twitch", short: "Twitch", needs: "platform.twitch.broadcasterId" },
  { id: "7tv:channel", group: "twitch", short: "7TV", needs: "platform.twitch.broadcasterId" },
  { id: "bttv:channel", group: "twitch", short: "BTTV", needs: "platform.twitch.broadcasterId" },
  { id: "ffz:channel", group: "twitch", short: "FFZ", needs: "platform.twitch.channel" },
  { id: "7tv:kick", group: "kick", short: "7TV", needs: "platform.kick.userId" },
];
const GROUPS: readonly { id: Group; label: string; place: string | null; setOn: string | null }[] = [
  { id: "global", label: "Global sets", place: null, setOn: null },
  { id: "twitch", label: "Your Twitch channel", place: "platforms/twitch", setOn: "Set on Twitch" },
  { id: "kick", label: "Your Kick channel", place: "platforms/kick", setOn: "Set on Kick" },
];

function held(view: InstanceView, key: string): string {
  const k = view.keys.find((x) => x.key === key);
  const v = (k?.packages.find((p) => p.package === "web") ?? k?.packages[0])?.display;
  return typeof v === "string" ? v : "";
}

export default function EmotesPanel({ inst, note, go }: {
  inst: InstanceView; note: (m: string) => void;
  /** Opens another Admin Panel place (where a channel is set). */
  go: (id: string) => void;
}) {
  const [slices, setSlices] = useState<Slice[] | null>(null);
  const [busy, setBusy] = useState(false);

  async function ask(action: "check" | "refresh") {
    setBusy(true);
    try {
      const res = await postJson("/api/mod/emotes", { action });
      const j = (await res.json().catch(() => ({}))) as { error?: string; slices?: Slice[]; count?: number; wouldLoad?: number };
      if (!res.ok) { note(`Emotes: ${j.error ?? "not answered"}`); return; }
      setSlices(j.slices ?? []);
      note(action === "refresh" ? `Emotes refreshed: ${j.count ?? 0} in chat now.` : `Emotes checked: a refresh would load ${j.wouldLoad ?? 0}.`);
    } catch { note("Emotes: not answered (network)"); }
    finally { setBusy(false); }
  }

  return (
    <>
      <section className={card} aria-label="Emote sets">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className={h2}>Emote sets</h2>
          <span className="flex gap-2">
            <button type="button" className={btn} disabled={busy} onClick={() => void ask("check")} data-emotes-check>Check</button>
            <button type="button" className={btn} disabled={busy} onClick={() => void ask("refresh")} data-emotes-refresh>Refresh now</button>
          </span>
        </div>
        <ul className="mt-2">
          {GROUPS.map((g) => {
            const sets = SETS.filter((x) => x.group === g.id);
            const looked = sets.map((x) => ({ ...x, missing: !!x.needs && !held(inst, x.needs) }));
            // ANY set without its channel id says so: Twitch's sets are looked up by two ids, and one can
            // be held without the other. Grey alone would be the only cue for the sets left out.
            const missing = looked.some((x) => x.missing);
            return (
              <li key={g.id} className="border-t border-edge py-1.5 first:border-t-0" data-emote-group={g.id} data-missing={missing ? "" : undefined}>
                {/* One line per source: its sets as values (with their counts once checked), or, with no
                    channel to look them up by, that state once and the place that sets it. */}
                <SettingRow layout="line" name={g.label} control={
                  <>
                    {looked.map((x) => {
                      const got = slices?.find((y) => y.id === x.id);
                      return (
                        <span key={x.id} className={`${chip} ${x.missing ? "text-muted" : "text-secondary"}`} data-set={x.id} data-set-missing={x.missing ? "" : undefined}>
                          {x.short}{got ? ` ${got.fresh}${got.kept === "last-good" ? `, keeping the last ${got.prev}` : ""}` : ""}
                        </span>
                      );
                    })}
                  </>
                } state={missing && g.place && (
                  <>
                    <StateLabel>No channel</StateLabel>
                    <button type="button" className={btn} onClick={() => go(g.place!)}>{g.setOn}</button>
                  </>
                )} />
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}
