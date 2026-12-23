"use client";

// The Admin Panel's first screen (and every place but Updates itself): one line when the last update
// did not end as "updated" — it could not run (no room on the disk, a feed it refused), it went back,
// going back did not finish, or it stopped half-way. Before (task 72), that was on the Updates page
// alone, so a nightly security release that could not run stayed unseen unless the owner had set up
// phone or email alerts. Reads the same view the Updates page reads; a site that is not a bundle
// install shows nothing.

import { useEffect, useState } from "react";
import { getJson } from "@/app/lib/http";
import type { UpdatesView } from "@/app/lib/updates/updatesServer";
import { Notice } from "@/app/components/chrome";
import { btn } from "./parts";

type Last = NonNullable<UpdatesView["last"]>;

/** The line for the last update's result, or null when there is nothing to say. Plain words; the
 *  host's own message (fixed sentences it writes) after them.
 *  @test-only exported for updateNotice.render.test.ts; UpdateNotice (this file) is its caller. */
export function updateNoticeText(last: Last | null): { tone: "amber" | "red"; text: string } | null {
  if (!last) return null;
  const msg = last.message ? ` ${last.message.replace(/\s+$/, "").replace(/([^.])$/, "$1.")}` : "";
  switch (last.result) {
    case "not-applied":
      return { tone: "amber", text: `The last update (to ${last.to}) could not run, so nothing was changed.${msg}` };
    case "rolled-back":
      return { tone: "amber", text: `The update to ${last.to} failed its check, and the site went back to ${last.from} with its data from just before it.${msg}` };
    case "rollback-failed":
      return { tone: "red", text: `The update to ${last.to} failed, and going back to ${last.from} did not finish cleanly — the site may still show "Updating".${msg}` };
    case "interrupted":
      return { tone: "red", text: `The update to ${last.to} stopped before it finished.${msg}` };
    default:
      return null;
  }
}

export default function UpdateNotice({ onOpen }: { onOpen: () => void }) {
  const [last, setLast] = useState<Last | null>(null);
  useEffect(() => {
    let live = true;
    getJson<UpdatesView>("/api/admin/updates", { cache: "no-store" })
      .then((v) => { if (live && v.bundle && v.state?.state !== "running") setLast(v.last); })
      .catch(() => { /* the Updates page says why it cannot read; nothing to add here */ });
    return () => { live = false; };
  }, []);
  const n = updateNoticeText(last);
  if (!n) return null;
  return (
    <Notice tone={n.tone === "red" ? "bad" : "warn"} data-update-notice={n.tone}>
      <div className={`text-sm flex flex-wrap items-start gap-2 ${n.tone === "red" ? "text-red-200" : "text-amber-200"}`}>
        <p className="min-w-0 flex-1 basis-60">{n.text}</p>
        {/* "Open it", as beside every Doctor fix line: it opens the Updates place by its address. */}
        <button type="button" className={btn} onClick={onOpen} aria-label="Open it: Updates" data-open-place="updates">Open it</button>
      </div>
    </Notice>
  );
}
