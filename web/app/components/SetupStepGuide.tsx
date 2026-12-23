"use client";

// One step of a setup list, as read: its title, the provider's own pages and the values to paste
// there, computed for this install (app/lib/setup/setupPages.ts). The setup pages draw it above the
// step's fields; the Admin Panel draws it above the same keys' cards. How to do a step is the
// wiki's: a guide links its page once, at its head (GuideLink).

import { useState } from "react";
import type { SetupPage, SetupStepView } from "@/app/lib/setup/setupPages";

// Opaque, not a translucent surface: a browser theme that makes the page see-through (Zen's) left
// translucent buttons invisible.
const btn = "h-6 shrink-0 px-2.5 rounded-md border border-edge-strong bg-raised hover:bg-control text-xs font-medium text-body transition-colors outline-none focus-visible:ring-1 focus-visible:ring-edge-bright";
const hint = "text-2xs text-muted";

/** Copy, and say so: a paste value is copied into another site's form, so the press must be seen. */
function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState<"copied" | "failed" | null>(null);
  const copy = () => {
    const p = navigator.clipboard?.writeText(value);
    if (!p) { setDone("failed"); return; }
    p.then(() => setDone("copied"), () => setDone("failed"))
      .finally(() => setTimeout(() => setDone(null), 1800));
  };
  return (
    <button type="button" className={`${btn} w-20`} onClick={copy} aria-label={`Copy ${label}`} aria-live="polite">
      {done === "copied" ? "Copied" : done === "failed" ? "Not copied" : "Copy"}
    </button>
  );
}

export function PasteLine({ label, value, copy }: { label: string; value: string; copy: boolean }) {
  return (
    <div className="space-y-0.5">
      <p className={hint}>{label}</p>
      <div className="flex gap-2">
        <code className="min-w-0 flex-1 rounded-md border border-edge bg-raised px-2 py-0.5 text-xs text-strong break-all select-all">{value}</code>
        {copy && <CopyButton value={value} label={label} />}
      </div>
    </div>
  );
}

/** A guide's one link to its wiki page, at the guide's head. */
export function GuideLink({ page }: { page: Pick<SetupPage, "label" | "docs"> }) {
  return (
    <a href={page.docs} target="_blank" rel="noopener noreferrer" className="inline-block text-xs text-body underline hover:text-strong" data-guide-docs>
      {page.label} setup guide ↗
    </a>
  );
}

export default function SetupStepGuide({ step }: { step: SetupStepView }) {
  const help = step.help;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-body">{step.title}</h3>
        <span className="text-2xs text-muted">{step.need}</span>
      </div>
      {help?.note && <p className="text-xs text-body" data-step-warning>{help.note}</p>}
      {step.links.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {step.links.map((l) => <a key={l.url} href={l.url} target="_blank" rel="noreferrer" className="text-xs text-body underline">{l.label} ↗</a>)}
        </div>
      )}
      {step.paste.map((p) => {
        const info = help?.info?.[p.label];
        return <PasteLine key={p.label} label={info ?? p.label} value={p.value} copy={!info} />;
      })}
      {help?.extraPaste?.map((p) => <PasteLine key={p.label} label={p.label} value={p.value} copy />)}
    </div>
  );
}
