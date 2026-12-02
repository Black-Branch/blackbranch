"use client";

// The Admin Panel's Support tickets: what the help desk escalated, and forwarding them to the
// Black Branch project (a switch, Send per ticket, Send all skipping what was sent). Reports about
// people are the Mod Panel's (ReportsSection), where every mod can see them.
// Every ticket shows its number (#261 = site.support_tickets.id, task 87): selectable, named in the
// notes, and the list finds one by number or words — a number not in the list is asked for, so a
// resolved ticket is found too. Open / Resolved switches the list.

import { Fold } from "@/app/components/chrome";
import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import { LoadingState } from "@/app/components/Spinner";
import { Toggle } from "@/app/components/SettingsControls";
import { SettingRow, StateLabel } from "@/app/components/SettingRows";
import { useBotName } from "@/app/lib/useBotName";
import { parseTicketNo, ticketMatches, ticketNo, numericId } from "@/app/lib/support/ticketNumber";
import { card, h2, btn, input, timeAgo } from "../shared";

type Ticket = {
  id: number; kind: "bug" | "other"; body: string;
  transcript: { role: "bot" | "user"; text: string }[] | null;
  created_at: string; who: string;
  status?: "open" | "resolved"; resolved_at?: string | null;
};
type Forwarding = { available: boolean; on: boolean; sent: number[] };

export default function SupportSection({ note }: { note: (m: string) => void }) {
  const [tickets, setTickets] = useState<Ticket[] | null>(null);
  const [busy, setBusy] = useState(false);
  // The help desk speaks as the install's bot.name; unset = "Help".
  const deskName = useBotName("");

  const [fwd, setFwd] = useState<Forwarding | null>(null);
  const [view, setView] = useState<"open" | "resolved">("open");
  const [find, setFind] = useState("");
  // A number not in the list, asked for by itself (null ticket = there is none).
  const [lookup, setLookup] = useState<{ no: number; ticket: Ticket | null } | undefined>(undefined);
  const asking = useRef(0);

  const load = useCallback(() => {
    getJson<{ tickets: Ticket[] }>(view === "resolved" ? "/api/mod/support?status=resolved" : "/api/mod/support")
      .then((d) => setTickets(d.tickets.map(numericId)))
      .catch(() => {});
    getJson<Forwarding>("/api/admin/support/forward")
      .then((f) => setFwd({ ...f, sent: (f.sent ?? []).map(Number) }))
      .catch(() => setFwd(null));
  }, [view]);

  async function forward(body: { ids: number[] } | { all: true }) {
    setBusy(true);
    try {
      const res = await postJson("/api/admin/support/forward", body);
      const j = (await res.json().catch(() => ({}))) as { error?: string; sent?: number[]; skipped?: number[] };
      const which = "ids" in body && body.ids.length === 1 ? ticketNo(body.ids[0]!) : `${j.sent?.length ?? 0} ticket(s)`;
      note(res.ok ? `Sent ${which} to Black Branch${j.skipped?.length ? `; ${j.skipped.length} already sent` : ""}.` : j.error ?? "Not sent.");
      load();
    } catch {
      note("Not sent (network).");
    } finally {
      setBusy(false);
    }
  }
  const canSend = !!fwd?.available;
  const unsent = (tickets ?? []).filter((t) => !fwd?.sent.includes(t.id));
  useEffect(load, [load]);

  // A typed number that is not in the list is asked for on its own (it may be resolved, or the
  // other view's): the list never says "nothing" about a ticket that exists.
  const no = parseTicketNo(find);
  const inList = no !== null && (tickets ?? []).some((t) => t.id === no);
  useEffect(() => {
    if (no === null || inList || tickets === null) return;
    const mine = ++asking.current;
    getJson<{ ticket: Ticket | null }>(`/api/mod/support?ticket=${no}`)
      .then((d) => { if (mine === asking.current) setLookup({ no, ticket: d.ticket ? numericId(d.ticket) : null }); })
      .catch(() => { if (mine === asking.current) setLookup({ no, ticket: null }); });
  }, [no, inList, tickets]);
  const found = lookup && lookup.no === no && !inList ? lookup : undefined;
  const shown = found ? (found.ticket ? [found.ticket] : []) : (tickets ?? []).filter((t) => ticketMatches(t, find));

  async function resolve(kind: "ticket", id: number) {
    setBusy(true);
    try {
      const res = await postJson("/api/mod/support", { kind, id });
      note(res.ok ? `Resolved ${ticketNo(id)}.` : `Couldn't resolve ${ticketNo(id)} — try again.`);
      load();
    } catch {
      note(`Couldn't resolve ${ticketNo(id)} — try again.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section className={card} aria-label="Forward to Black Branch" data-forwarding={canSend ? "available" : "later"}>
        <h2 className={h2}>Forward to Black Branch</h2>
        <div className="mt-2">
          <SettingRow layout="line" name="Forward tickets" control={<>
            <Toggle on={!!fwd?.on} onToggle={() => {}} disabled={!canSend || busy} label="Forward tickets to Black Branch" />
            <button type="button" className={btn} disabled={!canSend || busy || unsent.length === 0} onClick={() => void forward({ all: true })} data-send-all>
              Send all
            </button>
          </>} state={canSend ? undefined : <StateLabel>In a later release</StateLabel>} />
        </div>
      </section>
      <section className={card}>
        <h2 className={h2}>Support tickets</h2>
        <div className="mb-3 mt-2 flex flex-wrap items-center gap-2">
          <input className={`${input} min-w-0 flex-1 basis-40`} type="search" value={find} onChange={(e) => setFind(e.target.value)}
            placeholder="Find #261 or words" aria-label="Find a ticket by number or words" data-ticket-find />
          {(["open", "resolved"] as const).map((v) => (
            <button key={v} type="button" className={`${btn} ${view === v ? "bg-surface-3 border-edge-bright" : ""}`}
              aria-pressed={view === v} onClick={() => { setView(v); setTickets(null); }} data-view={v}>
              {v === "open" ? "Open" : "Resolved"}
            </button>
          ))}
        </div>
        {tickets === null ? (
          <LoadingState label="Loading tickets…" />
        ) : find.trim() && shown.length === 0 ? (
          <p className="text-sm text-muted" data-ticket-none>
            {no !== null ? (found ? `No ticket ${ticketNo(no)}.` : `Looking for ${ticketNo(no)}…`) : "No ticket matches that."}
          </p>
        ) : tickets.length === 0 && view === "resolved" ? (
          <p className="text-sm text-muted">No resolved tickets yet.</p>
        ) : tickets.length === 0 ? (
          <p className="text-sm text-muted">Nothing open.</p>
        ) : (
          <ul className="space-y-3">
            {shown.map((t) => (
              <li key={t.id} className="rounded-lg border border-edge p-3" data-ticket={t.id}>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                  <span className="select-all font-semibold tabular-nums text-body" data-ticket-no title="The ticket's number">{ticketNo(t.id)}</span>
                  <span className="rounded bg-surface-2 px-1.5 py-0.5 uppercase">{t.kind}</span>
                  <span>{t.who}</span>
                  <span>· {timeAgo(t.created_at)}</span>
                  {t.status === "resolved" && <span className="text-secondary" data-ticket-resolved>· Resolved{t.resolved_at ? ` ${timeAgo(t.resolved_at)}` : ""}</span>}
                  {t.status !== "resolved" && <span className="ml-auto flex shrink-0 gap-2">
                  <button
                    type="button" disabled={!canSend || busy || !!fwd?.sent.includes(t.id)}
                    onClick={() => void forward({ ids: [t.id] })}
                    className={btn} data-send={t.id}
                  >
                    {fwd?.sent.includes(t.id) ? "Sent" : "Send"}
                  </button>
                  <button
                    type="button" disabled={busy}
                    onClick={() => resolve("ticket", t.id)}
                    className={btn} data-resolve={t.id}
                  >
                    Resolve
                  </button>
                  </span>}
                </div>
                <p className="mt-1.5 text-sm text-body">{t.body}</p>
                {t.transcript && t.transcript.length > 0 && (
                  <div className="mt-1.5">
                  <Fold size="xs" summary={`Conversation (${t.transcript.length})`}>
                    <div className="space-y-0.5 border-l-2 border-edge pl-2">
                      {t.transcript.map((m, i) => (
                        <p key={i} className="text-xs text-body-dim">
                          <span className="font-semibold">{m.role === "user" ? t.who : deskName || "Help"}:</span> {m.text}
                        </p>
                      ))}
                    </div>
                  </Fold>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

    </>
  );
}
