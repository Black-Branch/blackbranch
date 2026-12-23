"use client";

// Admin Panel → Doctor: the same list, verdicts and fix lines as `blackbranch doctor`, grouped by
// area. Every check is read-only; "Check again" asks the box for fresh facts and makes the list
// again.

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle, WarningCircle, XCircle, MinusCircle } from "@phosphor-icons/react/dist/ssr";
import { getJson, postJsonOrThrow } from "@/app/lib/http";
import type { DoctorView } from "@/app/lib/doctor/doctorServer";
import { DOCTOR } from "@/app/lib/doctor.generated.mjs";
import { StateLabel } from "@/app/components/SettingRows";
import { Card } from "@/app/components/chrome";
import { btn, chip, ago } from "./parts";

type Row = DoctorView["rows"][number];
const STALE_MS = 10 * 60_000;

const LOOK: Record<Row["status"], { icon: typeof CheckCircle; cls: string; label: string }> = {
  ok: { icon: CheckCircle, cls: "text-emerald-400", label: "ok" },
  warn: { icon: WarningCircle, cls: "text-amber-300", label: "to look at" },
  fail: { icon: XCircle, cls: "text-red-300", label: "failing" },
  grey: { icon: MinusCircle, cls: "text-muted", label: "not checked" },
};

/** Opens an Admin Panel address from a fix line: `can` says whether this install has the place, so
 *  a button never links nowhere. */
export type Opener = { can: (address: string) => boolean; open: (address: string) => void };

/** One check: its mark, title, detail and (when it fails or is amber) its fix line — with an
 *  "Open it" for the place the fix names (the row's `open`, config/doctor.mjs), or a line saying
 *  that place is not on this install. The words stay as the command prints them. Shared with the
 *  Updates section, which shows the same rows. */
export function DoctorRowItem({ r, opener }: { r: Row; opener?: Opener }) {
  const L = LOOK[r.status];
  const Icon = L.icon;
  const needs = (r.status === "fail" || r.status === "warn") && !!r.fix;
  const place = needs && opener && r.open ? r.open : null;
  return (
    <li className="flex gap-2 rounded-md outline-none focus-visible:ring-1 focus-visible:ring-edge-bright" data-check={r.id} data-status={r.status} tabIndex={-1}>
      <Icon size={16} weight="fill" className={`mt-px shrink-0 ${L.cls}`} aria-label={L.label} />
      <div className="min-w-0">
        <p className={`text-sm ${r.status === "grey" ? "text-muted" : "text-body"}`}>{r.title}</p>
        {r.detail && <p className={`text-xs break-words ${r.status === "fail" ? "text-red-300" : r.status === "warn" ? "text-amber-300" : "text-muted"}`}>{r.detail}</p>}
        {needs && (
          <p className="mt-0.5 text-xs text-body-dim break-words"><span className="font-medium text-body">Fix:</span> {r.fix}</p>
        )}
        {place && (opener!.can(place)
          ? <button type="button" className="mt-1.5 inline-flex h-8 items-center rounded-md border border-edge bg-surface-2 px-3 text-xs font-medium text-body transition-colors outline-none hover:bg-surface-3 focus-visible:ring-1 focus-visible:ring-edge-bright" onClick={() => opener!.open(place)} data-open-place={place} aria-label={`Open it: ${r.title}`}>Open it</button>
          : <p className="mt-1" data-open-missing={place}><StateLabel>Not on this install</StateLabel></p>)}
      </div>
    </li>
  );
}

type Group = { status: Row["status"]; words: string; meaning: string; n: number };

/** The header's three lines' words: "Failing", "To look at", "OK" (the ok line carries the
 *  not-checked count in brackets). */
const HEAD: Record<string, string> = { fail: "Failing", warn: "To look at", ok: "OK" };

/** One line of the header: the group's words and count (task 103: the words are enough; what each
 *  group asks is the wiki's). A count with rows behind it that need something (failing, to look at)
 *  jumps to the first of them: on a phone the list is long. The OK line carries the not-checked count. */
function GroupLine({ g, grey }: { g: Group; grey?: Group }) {
  const cls = LOOK[g.status].cls;
  const jump = () => {
    const el = document.querySelector<HTMLElement>(`[data-check][data-status="${g.status}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
    el?.focus({ preventScroll: true });
  };
  const count = <>{HEAD[g.status]} <span className="tabular-nums">{g.n}</span>{grey ? <> ({grey.n} not checked)</> : null}</>;
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 text-xs" data-group={g.status} data-n={g.n} data-grey={grey?.n}>
      {g.n > 0 && (g.status === "fail" || g.status === "warn") ? (
        <button type="button" onClick={jump} className={`${chip} ${cls} hover:bg-surface-2 outline-none focus-visible:ring-1 focus-visible:ring-edge-bright`}>
          {count} ↓
        </button>
      ) : (
        <span className={`${chip} ${g.n ? cls : "text-muted"}`}>{count}</span>
      )}
    </li>
  );
}

/** The Doctor's answer, as the Doctor page and the Overview both read it: the last answer, then —
 *  when the box's facts are missing or old on a bundle install — the one fresh check (`busy` while
 *  it runs), and "Check again". */
export function useDoctor(): { view: DoctorView | null; error: string | null; busy: boolean; recheck: () => void } {
  const [view, setView] = useState<DoctorView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asked = useRef(false);

  const recheck = useCallback(() => {
    setBusy(true);
    postJsonOrThrow<DoctorView>("/api/admin/doctor", {}, "POST", { timeoutMs: 90_000 })
      .then((v) => { setView(v); setError(null); })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "could not check"))
      .finally(() => setBusy(false));
  }, []);

  useEffect(() => {
    getJson<DoctorView>("/api/admin/doctor", { cache: "no-store" })
      .then((v) => {
        if (!Array.isArray(v?.rows)) throw new Error("no rows in the answer");
        setView(v); setError(null);
        // The box's facts are made on demand: fetch fresh ones when there are none or they are old.
        const stale = v.bundle && (!v.hostAt || Date.now() - new Date(v.hostAt).getTime() > STALE_MS);
        if (stale && !asked.current) { asked.current = true; recheck(); }
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "could not load"));
  }, [recheck]);
  return { view, error, busy, recheck };
}

export default function DoctorPanel({ opener }: { opener?: Opener }) {
  const { view, error, busy, recheck } = useDoctor();

  if (error && !view) return <p className="text-sm text-red-300">Could not run the doctor: {error}</p>;
  if (!view) return <p role="status" className="text-sm text-muted">Running the checks…</p>;

  const areas = [...new Set(view.rows.map((r) => r.area))];
  const groups = DOCTOR.summary(view.rows) as Group[];
  const grey = groups.find((g) => g.status === "grey");
  return (
    <>
      <Card title="Doctor" action={<button type="button" className={btn} disabled={busy} onClick={recheck}>{busy ? "Checking…" : "Check again"}</button>}>
        {/* Where to get help: two links, no sentence (task 103; the report to attach is the wiki's). */}
        <p data-help className="flex flex-wrap gap-x-3 text-xs text-muted">
          <a className="underline hover:text-strong" href={DOCTOR.HELP.docs} target="_blank" rel="noreferrer">Guides ↗</a>
          <a className="underline hover:text-strong" href={DOCTOR.HELP.discord} target="_blank" rel="noreferrer">Discord ↗</a>
        </p>
        <ul className="mt-3 space-y-1" role="status" aria-label="Summary">
          {groups.filter((g) => g.status !== "grey").map((g) => <GroupLine key={g.status} g={g} grey={g.status === "ok" ? grey : undefined} />)}
        </ul>
        <p className="mt-2 text-2xs text-muted">
          {view.bundle
            ? <>The box: checked {ago(view.hostAt)}. The site: checked {ago(view.siteAt)}.</>
            : <StateLabel>Not a bundle install</StateLabel>}
        </p>
        {view.hostNote && <p className="mt-1 text-xs text-amber-300 break-words">{view.hostNote}</p>}
        {error && <p className="mt-1 text-xs text-red-300 break-words">Could not check again: {error}</p>}
      </Card>
      {areas.map((a) => (
        <Card key={a} title={a}>
          <ul className="space-y-2.5">
            {view.rows.filter((r) => r.area === a).map((r) => <DoctorRowItem key={r.id} r={r} opener={opener} />)}
          </ul>
        </Card>
      ))}
    </>
  );
}
