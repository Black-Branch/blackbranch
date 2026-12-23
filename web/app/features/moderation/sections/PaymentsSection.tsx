"use client";
// The Admin Panel's Payment history: every payment received — on this
// site and from each platform — and every failed payment, refund and dispute, newest first, with
// filters. The real gate is the route's requireAdmin(); the panel being admin-only is
// defense-in-depth.
import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import { LoadingState } from "@/app/components/Spinner";
import EmptyState from "@/app/components/EmptyState";
import { Card, Chips, Notice, Tile } from "@/app/components/chrome";
import { platformLabel } from "@/app/lib/platforms";
import { formatPrice, SITE_CURRENCY } from "@/app/lib/moneyFormat";
import { siteName } from "@/app/lib/siteName";
import type { PaymentRow } from "@/app/lib/paymentHistory";
import type { OwedRow, CreditState } from "@/app/lib/ledgerCredits";
import type { UnmatchedPayment } from "@/app/lib/unmatchedPayments";
import { btn, timeAgo } from "../shared";
import { StateLabel } from "@/app/components/SettingRows";

// The stored outcome codes, in the words a reader uses (the codes stay the filter's values).
const OUTCOMES = [
  { key: "received", label: "Received" },
  { key: "failed", label: "Failed" }, { key: "refunded", label: "Refunded" }, { key: "refund_updated", label: "Refund changed" },
  { key: "dispute_opened", label: "Dispute opened" }, { key: "dispute_closed", label: "Dispute closed" }, { key: "renewal_failed", label: "Renewal failed" },
  { key: "unmatched", label: "No account" },
] as const;
const FILTERS = [{ key: "all", label: "All" }, ...OUTCOMES] as const;
// A refused credit an admin settled by hand (task 108): a row of the history, not a filter of its own.
const SETTLED = [{ key: "settled", label: "Settled by hand" }, { key: "settled_delivered", label: "Settled by hand, then delivered" }] as const;
const SOURCES = ["", "site", "twitch", "youtube", "kick", "kofi", "patreon", "streamlabs"] as const;
const outcomeWord = (o: string) => [...OUTCOMES, ...SETTLED].find((x) => x.key === o)?.label ?? o;
const sourceWord = (s: string) => (s === "" ? "every source" : s === "site" ? siteName() : s === "kofi" ? "Ko-fi" : s === "streamlabs" ? "Streamlabs" : s === "patreon" ? "Patreon" : platformLabel(s));
// In the payment's own currency and minor units, by the site's one money formatter.
const money = (cents: number | null, currency: string | null) =>
  cents == null ? "—" : formatPrice(cents, (currency || SITE_CURRENCY).toLowerCase(), "minor");

type Reply = { rows: PaymentRow[]; nextBefore: string | null; last30: { count: number; cents: number } | null; owed?: OwedRow[]; unmatched?: UnmatchedPayment[] };
const PROVIDER_WORD: Record<string, string> = { stripe: "Stripe", paypal: "PayPal" };

// A payment the site recorded whose support-ledger credit the stream server has not taken yet
// (ledgerCredits.ts): what it is, and where it stands, as a state label (task 104). Only a refused
// one asks for something: it is not sent again, so it is checked by hand.
const KIND_WORD: Record<string, string> = { donation: "tip", gift: "gifted sub", sub: "subscription" };
const refusedWords = (outcome: string | null | undefined) => {
  const status = /^refused_(\d{3})$/.exec(outcome ?? "")?.[1];
  return status ? `Refused (${status})` : "Refused";
};
function owedState(o: OwedRow): { tone: "warn" | "bad"; words: string } {
  // What the stream server answered (its status), so a second refusal reads as one.
  if (o.state === "refused") return { tone: "bad", words: refusedWords(o.lastOutcome) };
  if (o.lastOutcome === "paypal_redelivers") return { tone: "warn", words: "PayPal resends it" };
  if (o.lastOutcome === "undelivered") return { tone: "warn", words: "Retrying: stream server unreachable" };
  if (o.lastOutcome === "ledger_unavailable") return { tone: "warn", words: "Retrying: ledger unavailable" };
  return { tone: "warn", words: "Retrying" };
}

// A refused credit's two ways out (task 108): what the row reads once one was pressed, or once the
// server said the credit had already moved on (a second click, another admin).
type Done = { row: OwedRow; tone: "good" | "warn" | "bad"; words: string };
const NOW_WORD: Record<CreditState, { tone: Done["tone"]; words: string }> = {
  delivered: { tone: "good", words: "Delivered" }, settled: { tone: "good", words: "Settled by hand" },
  owed: { tone: "warn", words: "Sending" }, refused: { tone: "bad", words: "Refused" }, missing: { tone: "warn", words: "Not found" },
};
function doneWords(action: "resend" | "settle", reply: { ok: boolean; outcome?: string; now?: CreditState }): Pick<Done, "tone" | "words"> {
  if (!reply.ok) return NOW_WORD[reply.now ?? "missing"];
  if (action === "settle") return NOW_WORD.settled;
  if (reply.outcome === "delivered" || reply.outcome === "delivered_late") return NOW_WORD.delivered;
  return reply.outcome?.startsWith("refused_") ? { tone: "bad", words: refusedWords(reply.outcome) } : { tone: "warn", words: "Retrying" };
}

export default function PaymentsSection({ onSetup }: { onSetup?: () => void }) {
  const [rows, setRows] = useState<PaymentRow[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [last30, setLast30] = useState<Reply["last30"]>(null);
  const [owed, setOwed] = useState<OwedRow[]>([]);
  const [unmatched, setUnmatched] = useState<UnmatchedPayment[]>([]);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  // "Settled by hand" cannot be undone: its first press only asks (the Mod Panel's Lockdown pattern,
  // "Confirm — …" and Cancel), and the keyboard lands on the confirm.
  const [confirming, setConfirming] = useState<string | null>(null);
  const focusConfirm = useCallback((el: HTMLButtonElement | null) => { el?.focus(); }, []);
  const [done, setDone] = useState<Record<string, Done>>({});
  const [reload, setReload] = useState(0);
  const url = useCallback((before?: string) => {
    const qs = new URLSearchParams();
    if (outcome) qs.set("outcome", outcome);
    if (source) qs.set("source", source);
    if (before) qs.set("before", before);
    return `/api/mod/payments${qs.size ? `?${qs}` : ""}`;
  }, [outcome, source]);
  useEffect(() => {
    getJson<Reply>(url()).then((d) => { setRows(d.rows); setNext(d.nextBefore); setLast30(d.last30); setOwed(d.owed ?? []); setUnmatched(d.unmatched ?? []); }).catch(() => setRows([]));
  }, [url, reload]);
  async function act(o: OwedRow, action: "resend" | "settle") {
    if (acting) return;
    setActing(o.spendId);
    try {
      const res = await postJson("/api/mod/payments/owed", { spendId: o.spendId, action });
      const reply = (await res.json().catch(() => ({ ok: false }))) as { ok: boolean; outcome?: string; now?: CreditState };
      setDone((d) => ({ ...d, [o.spendId]: { row: o, ...doneWords(action, reply) } }));
      setReload((n) => n + 1);
    } finally { setActing(null); }
  }
  // The box: what is owed now, and each row acted on here since, with how it ended.
  const box = [...owed, ...Object.values(done).map((d) => d.row).filter((r) => !owed.some((o) => o.spendId === r.spendId))];
  async function older() {
    if (!next) return;
    setBusy(true);
    try {
      const d = await getJson<Reply>(url(next));
      setRows((prev) => [...(prev ?? []), ...d.rows]);
      setNext(d.nextBefore);
    } finally { setBusy(false); }
  }
  const received = (rows ?? []).filter((r) => r.outcome === "received" && !r.points);
  const receivedCents = received.reduce((a, r) => a + (r.amount ?? 0), 0);

  return (
    <Card title="Payment history" data-repeats-place="">
      {box.length > 0 && (
        <div className="mt-2 mb-3 text-sm">
          <Notice tone="warn" data-owed>
            <p className="text-body">
              Owed to the support bar: {owed.length}
            </p>
            <ul className="mt-2 space-y-1.5">
              {box.map((o) => {
                const listed = owed.find((x) => x.spendId === o.spendId);
                // Listed now: its live state (a second refusal included); gone from the list: how it ended.
                const label = listed ? owedState(listed) : done[o.spendId] ?? owedState(o);
                return (
                  <li key={o.spendId} className="text-xs text-secondary" data-owed-state={listed?.state ?? "done"}>
                    <span className="text-body">{money(o.amountCents, o.currency)}</span>
                    <span> · {KIND_WORD[o.kind] ?? o.kind}</span>
                    <span title={new Date(o.since).toLocaleString()}> · since {timeAgo(o.since)}</span>
                    <span className="ml-1.5 inline-flex align-middle"><StateLabel tone={label.tone}>{label.words}</StateLabel></span>
                    <span className="block font-mono text-2xs text-muted break-all">{o.spendId}</span>
                    {listed?.state === "refused" && (
                      <span className="mt-1.5 flex flex-wrap gap-2" data-owed-actions="">
                        {confirming === listed.spendId ? (
                          <>
                            <button type="button" ref={focusConfirm} className={`${btn} border-amber-500/50 text-amber-300`} disabled={acting !== null}
                              onClick={() => { setConfirming(null); void act(listed, "settle"); }}>Confirm — settled by hand</button>
                            <button type="button" className={btn} disabled={acting !== null} onClick={() => setConfirming(null)}>Cancel</button>
                          </>
                        ) : (
                          <>
                            <button type="button" className={btn} disabled={acting !== null} onClick={() => void act(listed, "resend")}>Send again</button>
                            <button type="button" className={btn} disabled={acting !== null} onClick={() => setConfirming(listed.spendId)}>Settled by hand</button>
                          </>
                        )}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </Notice>
        </div>
      )}
      {unmatched.length > 0 && (
        <div className="mt-2 mb-3 text-sm">
          <Notice tone="bad" data-unmatched>
            <p className="text-body">Paid, no account: {unmatched.length}</p>
            <ul className="mt-2 space-y-1.5">
              {unmatched.map((u) => (
                <li key={`${u.provider}:${u.paymentId}`} className="text-xs text-secondary" data-unmatched-payment={u.paymentId}>
                  <span className="text-body">{money(u.amountCents, u.currency)}</span>
                  <span> · {PROVIDER_WORD[u.provider] ?? u.provider}</span>
                  <span title={new Date(u.paidAt).toLocaleString()}> · {timeAgo(u.paidAt)}</span>
                  {u.email && <span className="break-all"> · {u.email}</span>}
                  <span className="block font-mono text-2xs text-muted break-all">{u.paymentId}</span>
                </li>
              ))}
            </ul>
          </Notice>
        </div>
      )}
      <div className="mt-2 mb-2 -mx-2">
        <Chips items={FILTERS} value={outcome ?? "all"} label="Show payments"
          onChange={(k) => { setRows(null); setOutcome(k === "all" ? null : k); }} />
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-secondary">
        <label className="flex items-center gap-1.5">From
          <select value={source} onChange={(e) => { setRows(null); setSource(e.target.value); }} aria-label="Source"
            className="rounded-lg bg-surface-1 border border-edge px-2 py-1 text-xs text-body">
            {SOURCES.map((s) => <option key={s} value={s}>{sourceWord(s)}</option>)}
          </select>
        </label>
        {last30 && (
          <span className="ml-auto" data-totals>
            Last 30 days: {money(last30.cents, SITE_CURRENCY)} from {last30.count} payment{last30.count === 1 ? "" : "s"}
            {received.length > 0 && <> · shown: {money(receivedCents, SITE_CURRENCY)} received{rows && rows.some((r) => r.points) ? " (points spends not counted)" : ""}</>}
          </span>
        )}
      </div>
      {rows === null ? (
        <LoadingState label="Loading payments…" />
      ) : rows.length === 0 ? (
        <EmptyState>
          {outcome ? `No payment is marked “${outcomeWord(outcome)}”${source ? ` from ${sourceWord(source)}` : ""}.`
            : "No payments yet."}
          {onSetup && !outcome && <> <button type="button" className="underline hover:text-strong" onClick={onSetup}>Set up payments (Payments → Stripe)</button></>}
        </EmptyState>
      ) : (
        <>
          <ul className="space-y-2">
            {rows.map((r) => (
              <Tile as="li" key={r.key} data-outcome={r.outcome}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                  <span className={`rounded px-1.5 py-0.5 ${r.outcome === "received" ? "bg-emerald-500/15 text-emerald-300" : "bg-surface-2 text-body-dim"}`}>{outcomeWord(r.outcome)}</span>
                  <span className="text-body">{money(r.amount, r.currency)}{r.points ? " in points" : ""}</span>
                  <span>· {r.who}</span>
                  <span>· {r.kind ?? "unknown"}</span>
                  <span>· {sourceWord(r.source)}</span>
                  <span title={new Date(r.time).toLocaleString()}>· {timeAgo(r.time)}</span>
                  {r.link && <a href={r.link} target="_blank" rel="noopener" className="ml-auto text-accent hover:underline">Stripe ↗</a>}
                </div>
                {r.reasonText && <p className="mt-1.5 text-sm text-body-dim">{r.reasonText}</p>}
              </Tile>
            ))}
          </ul>
          {next && <button type="button" className={`${btn} mt-3`} disabled={busy} onClick={() => void older()}>Show older</button>}
        </>
      )}
    </Card>
  );
}
