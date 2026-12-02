"use client";

// Admin Panel → Utility → Webhooks: the endpoints the site sends its alerts to (stream-api
// webhook-out.js). Each one: a name, its https address, an on/off switch, the events it takes (the
// list stream-api sends — never a copy here), Send a test, a new signing secret, its last 50
// deliveries, Remove. A new endpoint's secret, and a rotated one, is shown ONCE, here.

import { Fold } from "@/app/components/chrome";
import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import type { WebhooksView, WebhookEndpoint, WebhookEvent, WebhookDelivery } from "@/app/lib/webhooks/webhooksAdmin";
import { Toggle } from "@/app/components/SettingsControls";
import { StateLabel } from "@/app/components/SettingRows";
import { card, h2, h3, btn, input, chip } from "./parts";
import { endpointState, deliveryWords } from "./webhooksWords";

const POLL_MS = 10_000;
/** What a new endpoint takes until the admin changes it: the alerts that are money. */
const DEFAULT_EVENTS = ["sub", "gift", "tip", "cheer"];
const TONE: Record<ReturnType<typeof endpointState>["tone"], string> = {
  off: "text-muted", fail: "text-red-300", ok: "text-emerald-300", idle: "text-secondary",
};

type Answer = Record<string, unknown>;
const errorOf = (b: Answer, status: number) => (typeof b.error === "string" ? b.error : `the site answered ${status}`);

export default function WebhooksPanel({ note }: { note: (m: string) => void }) {
  const [view, setView] = useState<WebhooksView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);

  const load = useCallback(() => {
    getJson<WebhooksView>("/api/admin/webhooks", { cache: "no-store" })
      .then((v) => { setView(v); setError(null); })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "could not load"));
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  /** POST, then say what happened and reload. Returns the answer when it was ok. */
  const send = async (what: string, path: string, body: Answer): Promise<Answer | null> => {
    setBusy(what);
    try {
      const res = await postJson(path, body);
      const b = ((await res.json().catch(() => ({}))) ?? {}) as Answer;
      if (!res.ok) { note(`Not done: ${errorOf(b, res.status)}.`); return null; }
      return b;
    } catch { note("Not done: the site did not answer."); return null; }
    finally { setBusy(null); load(); }
  };

  if (error) return <section className={card}><p className="text-sm text-red-300">Could not read the webhooks: {error}</p></section>;
  if (!view) return <section className={card}><p role="status" className="text-sm text-muted">Loading the webhooks…</p></section>;
  if (!view.on) {
    return (
      // Off is the label: the switch and its restart state are the card at the top (task 103).
      <section className={`${card} space-y-1`} data-webhooks-panel="off">
        <div className="flex flex-wrap items-center gap-2"><h2 className={h2}>Endpoints</h2><StateLabel>{view.error ? "Not available" : "Off"}</StateLabel></div>
        {view.error && <p className="text-xs text-secondary">Not available: {view.error}.</p>}
      </section>
    );
  }

  return (
    <div className="space-y-4" data-webhooks-panel="on">
      {secret && (
        <section className={`${card} space-y-2 border-amber-400/60`} data-webhook-secret>
          <h2 className={h2}>Signing secret for {secret.name}</h2>
          <p className="text-xs text-amber-300" data-secret-once>Shown once: copy it now.</p>
          <div className="flex flex-wrap gap-2">
            <code className="min-w-0 flex-1 basis-64 rounded-md border border-edge bg-surface-2 px-2 py-0.5 text-xs text-strong break-all">{secret.value}</code>
            <button type="button" className={btn} onClick={() => { void navigator.clipboard?.writeText(secret.value).then(() => note("Secret copied."), () => note("Not copied: select it and copy by hand.")); }}>Copy</button>
            <button type="button" className={btn} onClick={() => setSecret(null)}>Done</button>
          </div>
        </section>
      )}

      {view.endpoints.length === 0 && (
        <section className={card}><p className="text-xs text-secondary">No endpoints yet</p></section>
      )}
      {view.endpoints.map((e) => (
        <Endpoint key={e.id} e={e} events={view.events} busy={busy} send={send} onSecret={(value) => setSecret({ name: e.name, value })} note={note} />
      ))}

      <AddEndpoint events={view.events} busy={busy} disabled={view.endpoints.length >= 20}
        add={async (b) => {
          const r = await send("add", "/api/admin/webhooks", b);
          if (r && typeof r.secret === "string") { setSecret({ name: String(b.name), value: r.secret }); note("Endpoint added."); return true; }
          return false;
        }} />
    </div>
  );
}

type Send = (what: string, path: string, body: Answer) => Promise<Answer | null>;

function Events({ events, chosen, onChange, disabled, name }: { events: WebhookEvent[]; chosen: string[]; onChange: (next: string[]) => void; disabled: boolean; name: string }) {
  return (
    <fieldset className="flex flex-wrap gap-x-3 gap-y-1" disabled={disabled}>
      <legend className="sr-only">Events {name} takes</legend>
      {events.map((ev) => (
        <label key={ev.id} className="inline-flex items-center gap-1.5 text-xs text-body">
          <input type="checkbox" checked={chosen.includes(ev.id)}
            onChange={(x) => onChange(x.target.checked ? [...chosen, ev.id] : chosen.filter((c) => c !== ev.id))} />
          {ev.label}
        </label>
      ))}
    </fieldset>
  );
}

function Endpoint({ e, events, busy, send, onSecret, note }: { e: WebhookEndpoint; events: WebhookEvent[]; busy: string | null; send: Send; onSecret: (v: string) => void; note: (m: string) => void }) {
  const [log, setLog] = useState<WebhookDelivery[] | null>(null);
  const [showLog, setShowLog] = useState(false);
  const state = endpointState(e);
  const path = `/api/admin/webhooks/${encodeURIComponent(e.id)}`;
  const loadLog = useCallback(() => {
    getJson<{ deliveries: WebhookDelivery[] }>(`${path}/log`, { cache: "no-store" })
      .then((b) => setLog(Array.isArray(b.deliveries) ? b.deliveries : []))
      .catch(() => setLog([]));
  }, [path]);
  useEffect(() => { if (showLog) loadLog(); }, [showLog, loadLog, e]);
  const working = busy !== null;
  return (
    <section className={`${card} space-y-3`} data-webhook-endpoint={e.id}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={h2}>{e.name}</h2>
        {/* The guide's switch: it applies at once (the row rules' rule 3). */}
        <span className="inline-flex items-center gap-2">
          <Toggle on={e.enabled} disabled={working} label={e.name}
            onToggle={() => { const on = !e.enabled; void send(`switch:${e.id}`, path, { action: "update", enabled: on }).then((r) => { if (r) note(on ? `${e.name} switched on.` : `${e.name} switched off; waiting deliveries dropped.`); }); }} />
          <span className="w-6 text-xs text-secondary">{e.enabled ? "On" : "Off"}</span>
        </span>
      </div>
      <p className="text-xs text-strong break-all">{e.url}</p>
      {/* Off is said once, by the switch (the row rules' rule 7: nothing said twice). */}
      {state.tone !== "off" && <p className={`text-xs ${TONE[state.tone]}`} data-webhook-state={state.tone}>{state.words}</p>}
      <div className="space-y-1">
        <h3 className={h3}>Events</h3>
        <Events events={events} chosen={e.events} disabled={working} name={e.name}
          onChange={(next) => void send(`events:${e.id}`, path, { action: "update", events: next }).then((r) => { if (r) note(`${e.name}: events saved.`); })} />
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={btn} disabled={working || !e.enabled}
          onClick={() => void send(`test:${e.id}`, path, { action: "test" }).then((r) => { if (r) { note(`Test sent to ${e.name}.`); setShowLog(true); } })}>Send a test</button>
        <button type="button" className={btn} disabled={working}
          onClick={() => { if (window.confirm(`Make a new signing secret for ${e.name}? The current one stops working at once.`)) void send(`rotate:${e.id}`, path, { action: "rotate" }).then((r) => { if (r && typeof r.secret === "string") onSecret(r.secret); }); }}>New secret</button>
        <button type="button" className={btn} disabled={working}
          onClick={() => { if (window.confirm(`Remove ${e.name}? Its deliveries go with it.`)) void send(`remove:${e.id}`, path, { action: "remove" }).then((r) => { if (r) note(`${e.name} removed.`); }); }}>Remove</button>
      </div>
      <Fold size="xs" open={showLog} onOpenChange={setShowLog} lazy summary="Deliveries — the last 50">
        <div className="space-y-1" data-webhook-log>
          {log === null ? <p role="status" className="text-2xs text-muted">Loading…</p>
            : log.length === 0 ? <p className="text-2xs text-muted">None yet.</p>
              : (
                <ul className="space-y-0.5">
                  {log.map((d) => {
                    const w = deliveryWords(d);
                    return (
                      <li key={d.id} className="flex flex-wrap gap-x-2 text-2xs text-secondary">
                        <span className="text-muted">{w.when}</span>
                        <span className="text-body">{w.event}</span>
                        <span className={`${chip} ${d.status === "delivered" ? "text-emerald-300" : d.status === "failed" ? "text-red-300" : "text-secondary"}`}>{w.status}</span>
                        <span>{w.detail}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
        </div>
      </Fold>
    </section>
  );
}

function AddEndpoint({ events, busy, disabled, add }: { events: WebhookEvent[]; busy: string | null; disabled: boolean; add: (b: Answer) => Promise<boolean> }) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [chosen, setChosen] = useState<string[]>(DEFAULT_EVENTS);
  return (
    <section className={`${card} space-y-3`} data-webhook-add>
      <h2 className={h2}>Add an endpoint</h2>
      <div className="flex flex-wrap gap-2">
        <input className={input} placeholder="Name" maxLength={40} value={name} onChange={(x) => setName(x.target.value)} aria-label="Endpoint name" />
        <input className={`${input} basis-64`} placeholder="https://…" maxLength={500} value={url} onChange={(x) => setUrl(x.target.value)} aria-label="Endpoint address" inputMode="url" />
      </div>
      <Events events={events} chosen={chosen} onChange={setChosen} disabled={busy !== null} name="the new endpoint" />
      <button type="button" className={btn} disabled={busy !== null || disabled || !name.trim() || !url.trim()}
        onClick={() => void add({ name: name.trim(), url: url.trim(), events: chosen }).then((ok) => { if (ok) { setName(""); setUrl(""); setChosen(DEFAULT_EVENTS); } })}>
        Add
      </button>
      {disabled && <p className="text-2xs text-muted">At most 20 endpoints.</p>}
    </section>
  );
}
