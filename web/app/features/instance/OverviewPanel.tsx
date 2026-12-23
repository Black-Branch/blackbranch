"use client";

// Admin Panel → Overview, where the panel opens on a first visit: state and links, never a switch
// or a field (each switch lives with its feature, ADR 0122). Top: the Doctor's failing and amber
// rows (its own answer, the rows its page draws), each opening the place its fix names. Below: every
// group's places as links, with one state word where the place has something to be on or connected
// (adminLayout OVERVIEW_STATE), read from the settings view the panel already holds.

import { WarningCircle, XCircle } from "@phosphor-icons/react/dist/ssr";
import type { DoctorView } from "@/app/lib/doctor/doctorServer";
import type { InstanceView } from "@/app/lib/instanceAdminView";
import { StateLabel } from "@/app/components/SettingRows";
import { OVERVIEW_STATE, type AdminRailItem } from "./adminLayout";
import { desiredSwitch, guideDone, switchShownOn } from "./keyRowText";
import { useDoctor, type Opener } from "./DoctorPanel";
import { Card } from "@/app/components/chrome";

type Row = DoctorView["rows"][number];

const link = "inline-flex min-h-8 items-center gap-2 rounded-md px-2 text-left text-xs text-body underline-offset-2 outline-none hover:bg-surface-2 hover:underline focus-visible:ring-1 focus-visible:ring-edge-bright";

/** A place's state word, or null where it has none (or the view does not say). */
function stateWord(id: string, inst: InstanceView | null): { word: string; good: boolean } | null {
  const src = OVERVIEW_STATE[id];
  if (!src || !inst) return null;
  if ("switch" in src) {
    const k = inst.keys.find((x) => x.key === src.switch);
    if (!k) return null;
    const on = switchShownOn(k.key, desiredSwitch(k));
    return { word: on ? "On" : "Off", good: on };
  }
  const page = inst.guides?.find((g) => g.list === src.list)?.page;
  if (!page) return null;
  const done = guideDone(page, inst.keys);
  return { word: done ? "Connected" : "Not set up", good: done };
}

/** The Doctor's rows that need something: failing first, then the amber ones. */
function Attention({ opener, go }: { opener: Opener; go: (id: string) => void }) {
  // The Doctor page's own load: on a bundle with no or old box facts it waits for the fresh check,
  // so the box's rows are judged before anything says all is well.
  const { view, error, busy } = useDoctor();
  const failed = !!error;
  const rows: Row[] | null = view && !busy ? [...view.rows.filter((r) => r.status === "fail"), ...view.rows.filter((r) => r.status === "warn")] : null;

  const toDoctor = <button type="button" className={link} onClick={() => go("doctor")} data-overview-doctor>Doctor</button>;
  return (
    <Card title="Needs attention" aria-label="Needs attention" data-overview-attention>
      {failed ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-red-300" data-overview-doctor-failed>Doctor not reachable {toDoctor}</p>
      ) : !rows ? (
        <p role="status" className="text-xs text-muted">Checking…</p>
      ) : rows.length === 0 ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-emerald-400" data-overview-clear>Nothing needs attention {toDoctor}</p>
      ) : (
        <ul className="space-y-0.5">
          {rows.map((r) => {
            const at = r.open && opener.can(r.open) ? r.open : null;
            const Icon = r.status === "fail" ? XCircle : WarningCircle;
            return (
              <li key={r.id} data-overview-row={r.id} data-status={r.status}>
                <button type="button" className={`${link} w-full`} onClick={() => (at ? opener.open(at) : go("doctor"))} data-open={at ?? "doctor"}>
                  <Icon size={16} weight="fill" className={`shrink-0 ${r.status === "fail" ? "text-red-300" : "text-amber-300"}`} aria-label={r.status === "fail" ? "failing" : "to look at"} />
                  <span className="min-w-0 break-words">{r.title}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

export default function OverviewPanel({ rail, inst, opener, go }: {
  rail: readonly AdminRailItem[]; inst: InstanceView | null; opener: Opener;
  /** Opens a place. */
  go: (id: string) => void;
}) {
  const groups: { section: string; label: string; items: AdminRailItem[] }[] = [];
  for (const it of rail) {
    if (it.section === "overview") continue;
    const last = groups[groups.length - 1];
    if (last?.section === it.section) last.items.push(it);
    else groups.push({ section: it.section, label: it.group, items: [it] });
  }
  return (
    <>
      <Attention opener={opener} go={go} />
      <Card aria-label="Places" data-overview-places>
        <ul className="space-y-2">
          {groups.map((g) => (
            <li key={g.section} data-overview-group={g.section} className="border-t border-edge pt-2 first:border-t-0 first:pt-0">
              <h3 className="px-2 text-2xs font-semibold uppercase tracking-wide text-muted">{g.label}</h3>
              <div className="mt-0.5 flex flex-wrap gap-x-1">
                {g.items.map((it) => {
                  const s = stateWord(it.id, inst);
                  return (
                    <button key={it.id} type="button" className={link} onClick={() => go(it.id)} data-overview-place={it.id} data-state={s?.word}>
                      <span>{it.label}</span>
                      {s && <StateLabel tone={s.good ? "good" : "plain"}>{s.word}</StateLabel>}
                    </button>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
