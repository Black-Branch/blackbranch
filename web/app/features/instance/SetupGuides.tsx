"use client";

// The setup guides: each setup list's steps — the provider's pages, the values to paste there for
// THIS install — and one link to the guide's wiki page, where the how-to lives. The fields
// themselves are the rows below; their Check buttons run the same checks.
//
// Rule 6 of the panels redesign (2026-11-11): the switch first, the steps second, the boxes third.
// A guide sits inside the card that holds its switch (KeyCards places it, keyRowText's guideCard);
// one whose switch is a card of its own follows that card (this list). Its steps are OPEN until its
// connection's check passes (guideDone), then fold to one line that still opens them.

import { Card, Fold } from "@/app/components/chrome";
import SetupStepGuide, { GuideLink } from "@/app/components/SetupStepGuide";
import { StateLabel } from "@/app/components/SettingRows";
import type { InstanceView } from "@/app/lib/instanceAdminView";
import { guideDone } from "./keyRowText";

export type Guide = NonNullable<InstanceView["guides"]>[number];

/** One guide: "How to set up X · N steps", its state as a word, and the steps. */
export function SetupGuide({ guide, keys, inCard = false }: { guide: Guide; keys: InstanceView["keys"]; inCard?: boolean }) {
  const page = guide.page;
  if (!page) return null;
  const done = guideDone(page, keys);
  const n = page.steps.length;
  // The one fold (components/chrome). Remounted when the check's verdict changes, so it is open
  // until the check passes and folds to its one line when it does.
  const fold = (
    <Fold key={done ? "done" : "todo"} defaultOpen={!done} size="sm"
      summary={<span className="flex flex-wrap items-center gap-2">
        <span className="font-medium">How to set up {page.label} · {n} step{n === 1 ? "" : "s"}</span>
        {done ? <StateLabel tone="good">Working</StateLabel> : guide.on === false ? <StateLabel>Off</StateLabel> : <StateLabel>Not set up</StateLabel>}
      </span>}>
      <div className="space-y-4 pt-2">
        <p className="text-xs text-secondary">{page.description}</p>
        <GuideLink page={page} />
        {page.steps.map((s) => (
          <div key={s.id} className="space-y-1 border-t border-edge pt-3">
            <SetupStepGuide step={s} />
            {s.fields.length > 0 && <p className="text-2xs text-muted">Fill in below: {s.fields.map((f) => f.label).join(", ")}.</p>}
          </div>
        ))}
      </div>
    </Fold>
  );
  return inCard
    ? <div className="mt-3 border-t border-edge pt-2" data-guide={guide.list}>{fold}</div>
    : <Card data-guide={guide.list}>{fold}</Card>;
}

export default function SetupGuides({ guides, keys }: { guides: Guide[]; keys: InstanceView["keys"] }) {
  return <>{guides.map((g) => <SetupGuide key={g.list} guide={g} keys={keys} />)}</>;
}
