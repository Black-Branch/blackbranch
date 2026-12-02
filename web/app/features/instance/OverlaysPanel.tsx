"use client";

// The overlay pages stream-api serves (the overlay directory's stream-api entries), each with its
// address on this install's API host and a copy button. Utility → OBS lists them with how OBS takes
// them; an overlay with a settings page of its own (the support bar, the alerts) is listed there
// instead, beside its settings.
// No settings: an overlay page reads the live socket and draws nothing until something happens.

import { useState } from "react";
import { OVERLAY_SOURCES, sourceHref, type OverlaySource } from "@/app/lib/overlayDirectory";
import { SettingRow, CardTitle } from "@/app/components/SettingRows";
import { card, btn } from "./parts";

/** Overlays listed on their own settings page, by place: the support bar's, the alerts' (Effects). */
const OVERLAY_HOME: Readonly<Record<string, string>> = { "support-bar": "utility/bar", alert: "utility/effects" };
/** The overlays the product lists: the directory's stream-api pages, in its order. */
const API_OVERLAYS: readonly OverlaySource[] = OVERLAY_SOURCES.filter((s) => s.served === "stream-api");

function CopyAddress({ text, name }: { text: string; name: string }) {
  const [copied, setCopied] = useState<"copied" | "failed" | null>(null);
  const copy = () => {
    const p = navigator.clipboard?.writeText(text);
    if (!p) { setCopied("failed"); return; }
    p.then(() => setCopied("copied"), () => setCopied("failed")).finally(() => setTimeout(() => setCopied(null), 1800));
  };
  return (
    <button type="button" className={`${btn} w-20`} onClick={copy} aria-live="polite" aria-label={`Copy the ${name} address`}>
      {copied === "copied" ? "Copied" : copied === "failed" ? "Not copied" : "Copy"}
    </button>
  );
}


/** One or more overlays' addresses, as a card: on the page whose settings they draw. */
export function OverlayAddresses({ ids, title = "In OBS" }: { ids: readonly string[]; title?: string }) {
  const rows = API_OVERLAYS.filter((s) => ids.includes(s.id));
  if (!rows.length) return null;
  return (
    <section className={card} aria-label="Overlay address">
      <CardTitle title={title} />
      <OverlayList rows={rows} />
    </section>
  );
}

/** Each overlay on one line (the row rules): its name, its address and Copy. */
function OverlayList({ rows }: { rows: readonly OverlaySource[] }) {
  return (
    <ul className="mt-2 divide-y divide-edge">
      {rows.map((s) => {
        const href = sourceHref(s, "");
        return (
          <li key={s.id} className="py-1.5" data-overlay={s.id}>
            <SettingRow layout="line" name={s.name} control={
              <>
                <code className="min-w-0 rounded-md border border-edge bg-surface-2 px-2 py-0.5 text-xs text-strong break-all" data-overlay-url>{href}</code>
                <CopyAddress text={href} name={s.name} />
              </>
            } />
          </li>
        );
      })}
    </ul>
  );
}

/** Utility → OBS's overlays: one card listing every overlay without a page of its own. */
export default function OverlaysPanel() {
  return (
    <section className={card} aria-label="Overlay addresses">
      {/* The chat overlay and the credit line have their own page, the overlay directory. */}
      <div className="flex items-center justify-between gap-2">
        <CardTitle title="Overlays" />
        <a href="/overlay" className="text-2xs text-muted underline hover:text-strong" data-overlay-directory>Chat and credit overlays</a>
      </div>
      <OverlayList rows={API_OVERLAYS.filter((o) => !(o.id in OVERLAY_HOME))} />
    </section>
  );
}
