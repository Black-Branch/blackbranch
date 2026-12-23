"use client";

// Admin Panel › Site › Community › Last applied: what the server's last run did, in the sentences
// the run itself wrote (each entry's `said`), and the last check if it is newer (spec 2026-10-23
// §4.1). A change made outside the panel and undone is "Put back:". The lines are a log, so they sit
// behind one control that opens them (task 103, k: "who cares about growing a list here?"); where
// the run stands stays in the open, as labels on the title row: Done or Stopped, when, and how many
// changes the homeserver refused. Each refused channel is marked on its own row in Channels and
// categories (refusedRooms), so the reconciler's sentence naming them all is not repeated here.
// When the runs are off, that is a state label on this card.

import type { RunView } from "@/app/lib/community/communityAdmin";
import { RUN_LIMIT_MS } from "@/app/lib/community/runLimit";
import { StateLabel } from "@/app/components/SettingRows";
import { Card } from "@/app/components/chrome";
import { ago, btn, Fold, h3 } from "./parts";

type Entry = { op?: string; kind?: string; code?: string; said?: string; message?: string; label?: string; putBack?: boolean };

/** A ban made outside the site or a room not in the panel: listed, with its actions, in the Made
 *  outside the site card (OutsideCard.tsx), not here. */
const isOutside = (e: Entry) => (e.kind === "ban" && e.op === undefined) || (e.op === "warn" && e.code === "not_in_panel");
const outsideOf = (run: RunView | null) => (run ? (run.drift as Entry[]).filter(isOutside).length : 0);

const SHOWN = 50;
const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** An unfinished apply run. A run writes its row when it starts and fills it when it ends; a row
 *  still unfinished past the run limit is a run that crashed, not one still going. */
function unfinishedStatus(run: RunView): string {
  return Date.now() - Date.parse(run.startedAt) < RUN_LIMIT_MS
    ? `Running since ${clock(run.startedAt)}.`
    : `Started at ${clock(run.startedAt)} and did not finish.`;
}

/** The sentence an entry carries; an older run's entry without one falls back to its label. */
function said(e: Entry): string {
  return e.said ?? e.message ?? `${e.op ?? e.kind ?? "change"} ${e.label ?? ""}`.trim();
}

/** The changes the homeserver refused in a finished apply run: the reconciler records each as an
 *  `op_failed` warn among the run's drift, with the room it was for (`roomId`, the parent space's
 *  for a link or an order) and the channel's label (`#name`). */
const refusedOf = (run: RunView | null): (Entry & { roomId?: string | null })[] =>
  run?.finishedAt ? (run.drift as (Entry & { roomId?: string | null })[]).filter((e) => e.code === "op_failed") : [];

/** The channels the last apply run could not change, each with its line(s) of the run, by row id.
 *  A refused change is matched to its row by the room id when it names one of the panel's channels,
 *  otherwise by the channel's label. */
export function refusedRooms(run: RunView | null, rooms: readonly { id: number; name: string; matrixRoomId: string | null }[]): Map<number, string> {
  const out = new Map<number, string[]>();
  for (const e of refusedOf(run)) {
    const r = rooms.find((x) => !!e.roomId && x.matrixRoomId === e.roomId) ?? rooms.find((x) => e.label === `#${x.name}`);
    if (r) out.set(r.id, [...(out.get(r.id) ?? []), cap1(said(e))]);
  }
  return new Map([...out].map(([id, lines]) => [id, lines.join("\n")]));
}

/** An apply run's lines: what it did (put back or not), then what it left. */
function applyLines(run: RunView): string[] {
  const done = (run.applied as Entry[]).map((e) => (e.putBack ? `Put back: ${said(e)}` : cap1(said(e))));
  const left = (run.drift as Entry[]).filter((e) => !isOutside(e)).map((e) => (e.op && e.op !== "warn" ? `Left as it is: ${said(e)}` : cap1(said(e))));
  return [...done, ...left];
}

/** The run's lines, folded under "Changes (n)", in a box that scrolls once opened. `id` keeps the
 *  fold's open state apart for the last apply and the last check. */
function Lines({ id, lines }: { id: string; lines: readonly string[] }) {
  return (
    <Fold id={id} summary={`Changes (${lines.length})`}>
    <ul className="mt-1.5 max-h-[min(16rem,50dvh)] overflow-y-auto overscroll-contain space-y-0.5 pr-1 text-xs text-body" data-run-lines>
      {lines.slice(0, SHOWN).map((l, i) => <li key={i} data-line>{l}</li>)}
      {lines.length > SHOWN && <li className="text-muted">and {lines.length - SHOWN} more</li>}
    </ul>
    </Fold>
  );
}

export default function RunsCard({ lastApply, lastReport, reconciler, canAsk, waiting, notice, onRun }: {
  lastApply: RunView | null; lastReport: RunView | null;
  reconciler: boolean; canAsk: boolean;
  /** A run the page asked for and is waiting on. */
  waiting: "report" | "apply" | null;
  /** What became of it when it did not run (the host refused, or the wait ran out). */
  notice: string | null;
  onRun: (mode: "report" | "apply") => void;
}) {
  const reportNewer = lastReport && (!lastApply || lastReport.id > lastApply.id);
  const finished = lastApply?.finishedAt ? lastApply : null;
  const refused = refusedOf(lastApply).length;
  return (
    <Card title="Last applied" aria-label="Last applied"
      state={!reconciler || finished ? <>
        {!reconciler && <StateLabel tone="warn">Runs off</StateLabel>}
        {finished && (
          <span data-run-status className="flex flex-wrap items-center gap-2">
            <StateLabel tone={finished.ok === false ? "warn" : "plain"}>{finished.ok === false ? "Stopped" : "Done"}</StateLabel>
            <span className="text-xs text-secondary">{ago(finished.startedAt)}</span>
            {refused > 0 && <StateLabel tone="warn">{`${refused} refused`}</StateLabel>}
          </span>
        )}
      </> : undefined}
      action={canAsk ? <>
        <button type="button" className={btn} disabled={!!waiting} onClick={() => onRun("report")}>Check now</button>
        {reconciler && <button type="button" className={btn} disabled={!!waiting} onClick={() => onRun("apply")}>Apply now</button>}
      </> : undefined}>
      {waiting && <p role="status" className="mt-1 text-xs text-secondary">{waiting === "report" ? "Checking…" : "Applying…"}</p>}
      {notice && <p role="status" className="mt-1 text-xs text-secondary">{notice}</p>}
      {!lastApply && <p className="mt-1 text-xs text-muted">Never</p>}
      {lastApply && (
        <>
          {!lastApply.finishedAt && <p data-run-status className="mt-1 text-xs text-secondary">{unfinishedStatus(lastApply)}</p>}
          {/* A run stopped for a reason of its own says it. One stopped only by refused changes does not repeat
              the reconciler's sentence naming them ("12 changes the homeserver refused (…)"): its count is a label
              and each channel is marked on its own row. */}
          {lastApply.finishedAt && lastApply.ok === false && lastApply.error && !(refused && lastApply.error.startsWith(`${refused} change`))
            && <p className="mt-1 text-xs text-secondary">{cap1(lastApply.error)}</p>}
          {applyLines(lastApply).length
            ? <Lines id="community.runs.apply" lines={applyLines(lastApply)} />
            : lastApply.finishedAt && <p className="mt-1 text-xs text-muted">{outsideOf(lastApply) ? "Everything else already matched." : "Everything already matched."}</p>}
        </>
      )}
      {reportNewer && lastReport && (
        <div className="mt-3 border-t border-edge pt-2">
          <h3 className={h3}>Last check, {ago(lastReport.startedAt)}</h3>
          {lastReport.ok === false
            ? <p className="mt-1 text-xs text-secondary">It stopped. {lastReport.error ?? ""}</p>
            : (lastReport.drift as Entry[]).some((e) => !isOutside(e))
              ? <Lines id="community.runs.check" lines={(lastReport.drift as Entry[]).filter((e) => !isOutside(e)).map((e) => (e.op && e.op !== "warn" ? `Would change: ${said(e)}` : cap1(said(e))))} />
              : <p className="mt-1 text-xs text-muted">{outsideOf(lastReport) ? "Everything else matches." : "Everything matches."}</p>}
        </div>
      )}
    </Card>
  );
}
