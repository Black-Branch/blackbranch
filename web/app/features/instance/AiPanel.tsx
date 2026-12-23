"use client";

// The Admin Panel's AI section: which connection and model every AI task runs on, in each
// service, whether it is working, what it did today, and the memory store — split into the
// sub-tabs of adminLayout.ts (AI_SUBS).
//
// Status only. A connection's key shows as set / `…abcd` / not set — the view this renders is
// built without any credential value (aiAdminView.ts). A key typed here travels browser → server
// once and the input is cleared; nothing is read back into it. Every route behind this checks
// is_admin itself; this component being admin-only is not the guard.
//
// Edits go through the same write path as the key cards (PUT /api/admin/instance/<key>);
// stream-api, the one writer, decides what an edit MEANS — an unknown task or connection, a
// connection still in use, a task the connection cannot do — and answers with the reason.

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { getJson, postJson } from "@/app/lib/http";
import type { AiView, AiTask, AiCustomConnection, RouteSummary, SlotHealth } from "@/app/lib/aiAdminView";
import type { InstanceView } from "@/app/lib/instanceAdminView";
import { Toggle, Choice } from "@/app/components/SettingsControls";
import { SettingRow, CardSave, StateLabel, LockMark, boxClass, SECRET_BOX } from "@/app/components/SettingRows";
import { Card, Inset, Notice } from "@/app/components/chrome";
import { h3, btn, input, chip, ago, Fold } from "./parts";
import { aiSubOf, keyGroupsFor, serviceName, type AiSub } from "./adminLayout";
import KeyCards from "./KeyCards";
import HelpdeskPicture, { botMatrixId } from "./HelpdeskPicture";
import { parseBotBehavior, renderBotBehavior } from "@/app/lib/instanceSchema.generated.mjs";

type Ctx = {
  view: AiView;
  note: (m: string) => void;
  reload: () => void;
  models: Record<string, string[]>;
  detect: (connection: string) => Promise<void>;
};
const PanelCtx = createContext<Ctx | null>(null);
function usePanel(): Ctx {
  const c = useContext(PanelCtx);
  if (!c) throw new Error("AiPanel context missing");
  return c;
}

/** Save (value) or clear (undefined) one settings key through the admin route. Resolves the
 *  error text, or null when it was saved. */
async function saveKey(key: string, value: unknown): Promise<string | null> {
  try {
    const res = value === undefined
      ? await postJson(`/api/admin/instance/${encodeURIComponent(key)}`, undefined, "DELETE")
      : await postJson(`/api/admin/instance/${encodeURIComponent(key)}`, { value }, "PUT");
    if (res.ok) return null;
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    return j.error ?? `not saved (HTTP ${res.status})`;
  } catch { return "not saved (network)"; }
}

type CheckAnswer = { package?: string; ok?: boolean; code?: string; latencyMs?: number; dim?: number; models?: string[]; unanswered?: boolean; error?: string };
async function runCheck(op: "detect" | "test", id: string): Promise<CheckAnswer> {
  try {
    const res = await postJson(`/api/admin/ai/${op}/${encodeURIComponent(id)}`, undefined, "POST", { timeoutMs: 35_000 });
    const j = (await res.json().catch(() => ({}))) as CheckAnswer;
    return res.ok ? j : { error: j.error ?? `HTTP ${res.status}` };
  } catch { return { error: "network" }; }
}

type Slot = AiView["slots"][number];
type Conn = AiView["connections"][number];

const REASON: Record<string, string> = {
  off: "off",
  not_configured: "no model set",
  needs_unmet: "this connection cannot do this task",
  unknown_slot: "not running in this service",
};
const SOURCE: Record<string, string> = { env: "set on the server", db: "saved here", default: "default" };
const CODE: Record<string, string> = {
  key_rejected: "key rejected — check the key", key_missing: "no key set", quota: "provider says the account is out of credit",
  model_not_found: "model not found at this endpoint", rate_limited: "rate limited", server_error: "provider error",
  timeout: "timed out", network: "network error", bad_response: "unreadable answer (or a redirect)", bad_request: "request refused",
  unsupported: "not supported by this endpoint", http_error: "HTTP error",
};

function routeText(r: RouteSummary | null): string {
  if (!r) return "not reporting";
  if (!r.enabled) return REASON[r.reason] ?? r.reason;
  return `${r.connection} · ${r.model}`;
}

function HealthChip({ h }: { h: SlotHealth | null }) {
  if (!h || h.status === "ok") return null;
  const failing = h.status === "failing";
  return (
    <span className={`${chip} ${failing ? "text-red-300" : "text-amber-300"}`}>
      {failing ? `failing since ${ago(h.failingSince)}` : `${h.consecutive} recent failure${h.consecutive === 1 ? "" : "s"}`}
      {h.lastCode && <span>· {CODE[h.lastCode] ?? h.lastCode}</span>}
    </span>
  );
}

const SLUG = /^[a-z0-9-]{1,24}$/;

/** A connection + model picker: the connection list, and a model box fed by Detect (free text
 *  allowed — a server may serve a model it does not list). */
function RoutePicker({ connection, model, onChange, allowDefault, label, embedOnly }: {
  connection: string; model: string; onChange: (c: string, m: string) => void; allowDefault?: boolean; label: string; embedOnly?: boolean;
}) {
  const { view, models, detect } = usePanel();
  const listId = `models-${label.replace(/[^a-z0-9]/gi, "-")}`;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select className={`${input} basis-36 flex-none`} value={connection} onChange={(e) => onChange(e.target.value, model)} aria-label={`Connection for ${label}`}>
        {allowDefault && <option value="">default model</option>}
        {!allowDefault && <option value="">Connection…</option>}
        {view.connections.filter((c) => !embedOnly || c.kind === "openai-compatible").map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
      </select>
      {connection && (
        <>
          <input className={input} list={listId} value={model} onChange={(e) => onChange(connection, e.target.value.trim())}
            placeholder="model id" spellCheck={false} autoComplete="off" aria-label={`Model for ${label}`} />
          <datalist id={listId}>{(models[connection] ?? []).map((m) => <option key={m} value={m} />)}</datalist>
          {view.mode.value === "advanced" && <button type="button" className={btn} onClick={() => void detect(connection)}>Detect</button>}
        </>
      )}
    </div>
  );
}

function ConnectionEditor({ c }: { c: Conn }) {
  const { view, note, reload } = usePanel();
  const [label, setLabel] = useState(c.label);
  const [baseUrl, setBaseUrl] = useState(c.baseUrl);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const custom = view.connections.filter((x) => !x.builtin).map((x) => ({ id: x.id, kind: "openai-compatible" as const, label: x.label, baseUrl: x.baseUrl }));
  const moved = (() => { try { return new URL(baseUrl).origin !== new URL(c.baseUrl).origin; } catch { return false; } })();

  async function save() {
    setBusy(true);
    const next = custom.map((x) => (x.id === c.id ? { ...x, label: label.trim(), baseUrl: baseUrl.trim() } : x));
    const err = await saveKey("ai.connections", next);
    note(err ? `${c.label}: ${err}` : `${c.label}: saved${moved && c.key.stored ? "; key cleared" : ""}.`);
    setBusy(false);
    if (!err) reload();
  }
  async function remove() {
    if (!window.confirm(`Remove the connection "${c.label}"? Its saved key is deleted with it.`)) return;
    setBusy(true);
    const err = await saveKey("ai.connections", custom.filter((x) => x.id !== c.id));
    note(err ? `${c.label}: ${err}` : `${c.label}: removed.`);
    setBusy(false);
    if (!err) reload();
  }
  async function saveSecret(clear: boolean) {
    setBusy(true);
    const err = await saveKey(c.keyName, clear ? undefined : key.trim());
    if (!err) setKey("");
    note(err ? `${c.label} key: ${err}` : `${c.label} key: ${clear ? "removed" : "saved"}.`);
    setBusy(false);
    if (!err) reload();
  }

  return (
    <div className="mt-2 space-y-2">
      <form className="flex flex-wrap items-center gap-2" onSubmit={(ev) => { ev.preventDefault(); void save(); }}>
        <input className={`${input} basis-32`} value={label} onChange={(e) => setLabel(e.target.value)} aria-label={`Label for ${c.id}`} placeholder="label" />
        <input className={input} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} aria-label={`Address for ${c.id}`} placeholder="https://…/v1" spellCheck={false} />
        <span className="flex gap-2">
          <button type="submit" className={btn} disabled={busy || (label.trim() === c.label && baseUrl.trim() === c.baseUrl)}>Save</button>
          <button type="button" className={btn} disabled={busy} onClick={remove}>Remove</button>
        </span>
      </form>
      {/* What Save is about to lose: the one line a person needs (task 103). */}
      {moved && c.key.stored && <p className="text-xs text-amber-300" data-key-clears>Saving this address clears the saved key.</p>}
      <form className="flex flex-wrap items-center gap-2" onSubmit={(ev) => { ev.preventDefault(); if (key.trim()) void saveSecret(false); }}>
        <input className={input} {...SECRET_BOX} name={`ai-connection-key-${c.id}`} value={key} onChange={(e) => setKey(e.target.value)}
          placeholder={c.key.stored ? `saved ${c.key.stored.display}` : "key (optional)"}
          aria-label={`Key for ${c.label}`} />
        <button type="submit" className={btn} disabled={busy || !key.trim()}>Save key</button>
        {c.key.stored && <button type="button" className={btn} disabled={busy} onClick={() => void saveSecret(true)}>Clear key</button>}
      </form>
    </div>
  );
}

function AddConnection() {
  const { view, note, reload } = usePanel();
  const [open, setOpen] = useState(false);
  const [id, setId] = useState("");
  const [label, setLabel] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  if (!open) return <button type="button" className={`${btn} mt-3`} onClick={() => setOpen(true)}>Add connection</button>;
  const custom: AiCustomConnection[] = view.connections.filter((x) => !x.builtin).map((x) => ({ id: x.id, kind: "openai-compatible", label: x.label, baseUrl: x.baseUrl }));
  async function add() {
    setBusy(true);
    const err = await saveKey("ai.connections", [...custom, { id, kind: "openai-compatible", label: label.trim(), baseUrl: baseUrl.trim() }]);
    let keyErr: string | null = null;
    if (!err && key.trim()) keyErr = await saveKey(`ai.connection.${id}.apiKey`, key.trim());
    setKey("");
    setBusy(false);
    if (err) { note(`New connection: ${err}`); return; }
    note(keyErr ? `${label}: added, but the key was not saved: ${keyErr}` : `${label}: added.`);
    setOpen(false); setId(""); setLabel(""); setBaseUrl("");
    reload();
  }
  return (
    <form className="mt-3" onSubmit={(ev) => { ev.preventDefault(); void add(); }} aria-label="Add a connection">
      <Inset>
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            <input className={`${input} basis-28`} value={id} onChange={(e) => setId(e.target.value.toLowerCase())} placeholder="id (a-z 0-9 -)" aria-label="Connection id" spellCheck={false} />
            <input className={`${input} basis-32`} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="label" aria-label="Connection label" />
          </div>
          <input className={`${input} w-full`} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://10.0.0.5:11434/v1" aria-label="Connection address" spellCheck={false} />
          <input className={`${input} w-full`} {...SECRET_BOX} name="ai-new-connection-key" value={key} onChange={(e) => setKey(e.target.value)} placeholder="key (optional)" aria-label="Connection key" />
          <div className="flex gap-2">
            <button type="submit" className={btn} disabled={busy || !SLUG.test(id) || !label.trim() || !baseUrl.trim()}>Add</button>
            <button type="button" className={btn} disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      </Inset>
    </form>
  );
}

const kindWord = (kind: string) => (kind === "anthropic" ? "Anthropic" : "OpenAI-compatible");

function ConnectionRow({ c }: { c: Conn }) {
  const { view, models, detect } = usePanel();
  const [busy, setBusy] = useState(false);
  const found = models[c.id];
  const advanced = view.mode.value === "advanced";
  const keySet = !!c.key.stored || c.key.packages.some((p) => p.known && p.source !== "unset");
  return (
    <li className="border-t border-edge pt-3 first:border-t-0 first:pt-0" data-connection={c.id}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-sm font-medium text-body">{c.label}</span>
        {/* The id and the kind only when they add something to the name ("Anthropic anthropic ·
            Anthropic" said one thing three times). */}
        {c.id.toLowerCase() !== c.label.toLowerCase() && <span className="font-mono text-2xs text-muted">{c.id}</span>}
        <span className="text-2xs text-muted">{[kindWord(c.kind) !== c.label ? kindWord(c.kind) : null, c.builtin ? "built in" : null].filter(Boolean).join(" · ")}</span>
      </div>
      <p className="mt-0.5 font-mono text-xs text-secondary break-all">{c.baseUrl}</p>
      {!advanced && <p className="mt-1" data-key-summary><StateLabel tone={keySet ? "good" : "plain"}>{keySet ? "Key set" : "No key"}</StateLabel></p>}
      {advanced && <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Key, per service">
        {c.key.packages.length === 0 && (
          <li className={`${chip} ${c.key.stored ? "text-secondary" : "text-muted"}`}>
            key {c.key.stored ? `saved ${c.key.stored.display}` : "not set"}
          </li>
        )}
        {c.key.packages.map((p) => (
          <li key={p.package} className={`${chip} ${p.error ? "text-red-300" : p.source === "unset" ? "text-muted" : "text-secondary"}`}>
            <span className="font-medium text-body">{serviceName(p.package)}</span>
            {!p.known ? "not reporting" : p.source === "unset" ? "no key" : (
              <>key {p.source === "env" ? `set on the server (${p.envName})` : "saved here"} {p.display && <span className="font-mono">{p.display}</span>}</>
            )}
            {p.error && <span>· {p.error}</span>}
          </li>
        ))}
      </ul>}
      {advanced && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" className={btn} disabled={busy} onClick={() => { setBusy(true); void detect(c.id).finally(() => setBusy(false)); }}>Detect models</button>
          {found && <span className="text-2xs text-muted">{found.length} model{found.length === 1 ? "" : "s"} found</span>}
        </div>
      )}
      {!c.builtin && <ConnectionEditor c={c} />}
    </li>
  );
}

/** One task's editor: on/off, and in Advanced mode its own connection, model and token cap. */
/** A task's switch (`part: "switch"`, on its row's line) or its route editor (Advanced, under it). */
function TaskEditor({ s, part }: { s: Slot; part: "switch" | "route" }) {
  const { view, note, reload } = usePanel();
  const t: AiTask = s.task ?? {};
  const productOn = t.enabled === true;
  const on = s.group === "product" ? productOn : t.enabled !== false;
  const [conn, setConn] = useState(t.connection ?? "");
  const [model, setModel] = useState(t.model ?? "");
  const [maxTokens, setMaxTokens] = useState(t.maxTokens ? String(t.maxTokens) : "");
  const [busy, setBusy] = useState(false);
  const advanced = view.mode.value === "advanced";

  async function write(next: AiTask | null) {
    setBusy(true);
    const all: Record<string, AiTask> = {};
    for (const x of view.slots) if (x.task) all[x.id] = x.task;
    if (next && Object.keys(next).length) all[s.id] = next; else delete all[s.id];
    const err = await saveKey("ai.tasks", all);
    note(err ? `${s.label}: ${err}` : `${s.label}: saved.`);
    setBusy(false);
    if (!err) reload();
  }
  const base = (): AiTask => {
    const n: AiTask = {};
    if (t.enabled !== undefined) n.enabled = t.enabled;
    if (t.connection && t.model) { n.connection = t.connection; n.model = t.model; }
    if (t.maxTokens) n.maxTokens = t.maxTokens;
    return n;
  };
  function toggle() {
    const n = base();
    if (s.group === "product") n.enabled = !productOn;
    else if (on) n.enabled = false; else delete n.enabled;
    void write(n);
  }
  function saveRoute() {
    const n = base();
    delete n.connection; delete n.model; delete n.maxTokens;
    if (conn && model) { n.connection = conn; n.model = model; }
    const mt = Number(maxTokens);
    if (maxTokens.trim() && Number.isInteger(mt) && mt > 0) n.maxTokens = mt;
    void write(n);
  }
  const dirty = conn !== (t.connection ?? "") || model !== (t.model ?? "") || maxTokens !== (t.maxTokens ? String(t.maxTokens) : "");

  if (part === "switch") return (
    <>
      <Toggle on={on} onToggle={toggle} disabled={busy} label={`${s.label}: on`} />
      <span className="w-6 text-xs text-secondary">{on ? "On" : "Off"}</span>
    </>
  );
  return advanced ? (
    <form className="space-y-2" onSubmit={(ev) => { ev.preventDefault(); saveRoute(); }}>
      <RoutePicker label={s.id} connection={conn} model={model} allowDefault onChange={(c, m) => { setConn(c); setModel(c ? m : ""); }} />
      <div className="flex flex-wrap items-center gap-2">
        <input className={`${input} basis-48 flex-none`} inputMode="numeric" value={maxTokens} onChange={(e) => setMaxTokens(e.target.value.replace(/\D/g, ""))} placeholder="max tokens (default)" aria-label={`Max tokens for ${s.label}`} />
        <button type="submit" className={btn} disabled={busy || !dirty || (!!conn && !model)}>Save</button>
      </div>
    </form>
  ) : null;
}

function SlotRow({ s }: { s: Slot }) {
  const { view, note } = usePanel();
  const [busy, setBusy] = useState(false);
  const u = s.usage;
  const editable = s.kind === "chat" && !s.envPinned && !s.lockedBy;
  const advanced = view.mode.value === "advanced";
  const runsOn = s.routes.find((r) => r.route?.enabled)?.route ?? s.routes[0]?.route ?? null;
  async function test() {
    setBusy(true);
    const r = await runCheck("test", s.id);
    setBusy(false);
    if (r.error) { note(`${s.label}: test failed — ${r.error}`); return; }
    const where = r.package ? ` (${serviceName(r.package)})` : "";
    const budget = Number(view.automod["automod.holdBudgetMs"]?.value) || 1200;
    const slow = s.id === "automod.classify" && r.ok && typeof r.latencyMs === "number" && r.latencyMs > budget / 2
      ? ` — over half its ${budget} ms budget` : "";
    note(`${s.label}${where}: ${r.ok ? `answered in ${r.latencyMs ?? "?"} ms${r.dim ? ` · ${r.dim} dims` : ""}${slow}` : r.unanswered ? "the service did not answer in time" : CODE[r.code ?? ""] ?? REASON[r.code ?? ""] ?? r.code}`);
  }
  // The task's prompts (and the help desk's reference text) sit in its own fold, with Advanced's
  // per-service list, Detect and token cap beside them: one task is edited in one place.
  const prompts = view.prompts.filter((p) => p.task === s.id);
  const facts = s.id === "helpdesk.answer";
  const editors = prompts.length + (facts ? 1 : 0);
  const edited = prompts.some(promptEdited);
  // One line (the row rules): its name, its switch and Test; today's use as a value; a problem
  // stays in the open (task 101: no "?").
  return (
    <li className="border-t border-edge py-1.5 first:border-t-0" data-slot={s.id}>
      <SettingRow layout="line" name={s.label} control={
        <>
          {editable && <TaskEditor s={s} part="switch" />}
          {/* Set by the server's environment, or held by a plugin: the lock, not a paragraph (task 103). */}
          {(s.envPinned || s.lockedBy) && <LockMark />}
          <button type="button" className={btn} disabled={busy} onClick={test}>Test</button>
        </>
      } state={(!s.running || (s.kind === "embed" && !s.lockedBy) || edited) && (
        <>
          {!s.running && <StateLabel tone="warn">Not running</StateLabel>}
          {/* No switch here: the embedder is the Memory card's (task 103 fix 1). */}
          {s.kind === "embed" && !s.lockedBy && <StateLabel>Follows Memory</StateLabel>}
          {edited && <span data-prompt-edited><StateLabel>Edited</StateLabel></span>}
        </>
      )}>
        {u && u.calls > 0 && <p className="text-xs text-secondary tabular-nums" data-usage>Today: {u.calls} call{u.calls === 1 ? "" : "s"} · {u.errors} error{u.errors === 1 ? "" : "s"}</p>}
        {!advanced && <p className="text-xs text-secondary" data-runs-on>Runs on: <span className="font-mono text-body-dim break-all">{routeText(runsOn)}</span></p>}
        <ul className="mt-1 flex flex-wrap gap-1.5 empty:hidden" aria-label="Problems">
          {s.routes.map((r) => <HealthChip key={`h-${r.package}`} h={r.health} />)}
        </ul>
        {(editors > 0 || advanced) && (
          <Fold id={`ai.task.${s.id}`} summary={editors > 0 ? (advanced ? "Prompt and advanced" : "Edit prompt") : "Advanced"}>
            {prompts.map((p) => (
              <ContentEditor key={`${p.slot}:${p.own?.updatedAt ?? "d"}`} contentKey={`prompt.${p.slot}`} label={p.label} defaultText={p.defaultPrompt} own={p.own} maxLength={16000} named={editors > 1} />
            ))}
            {facts && (
              <ContentEditor key={`facts:${view.facts?.updatedAt ?? "d"}`} contentKey="helpdesk.facts" label="Help desk reference" defaultText={null} own={view.facts} maxLength={32768} named />
            )}
            {/* Advanced's own controls, after a hairline when a prompt sits above them. */}
            {advanced && (
            <div className={`space-y-1.5 ${editors > 0 ? "border-t border-edge pt-2" : ""}`}>
              <ul className="flex flex-wrap gap-1.5" aria-label="Per service">
                {s.routes.map((r) => (
                  <li key={r.package} className={`${chip} min-w-0 max-w-full flex-wrap ${r.route?.enabled ? "text-secondary" : "text-muted"}`}>
                    <span className="font-medium text-body">{serviceName(r.package)}</span>
                    <span className={r.route?.enabled ? "min-w-0 font-mono text-body-dim break-all" : ""}>{routeText(r.route)}</span>
                    {r.route?.enabled && (
                      <span>({SOURCE[r.route.source] ?? r.route.source}{r.route.source === "env" && r.route.envName ? `: ${r.route.envName}` : ""})</span>
                    )}
                  </li>
                ))}
              </ul>
              {editable && <TaskEditor s={s} part="route" />}
            </div>
            )}
          </Fold>
        )}
      </SettingRow>
    </li>
  );
}

type MemoryAnswer = { ok?: boolean; error?: string; code?: string; dim?: number; reduced?: boolean; retyped?: boolean; cleared?: number; count?: number; oldest?: string; needConfirm?: boolean; needsStartFresh?: boolean; lockedBy?: string; already?: boolean };
async function memoryAction(action: "enable" | "start-fresh" | "resume", body: Record<string, unknown> = {}): Promise<{ status: number; j: MemoryAnswer }> {
  try {
    const res = await postJson(`/api/admin/ai/memory/${action}`, body, "POST", { timeoutMs: 70_000 });
    return { status: res.status, j: (await res.json().catch(() => ({}))) as MemoryAnswer };
  } catch { return { status: 0, j: { error: "network" } }; }
}

const RETENTION: { value: number | null; key: string; label: string }[] = [
  { value: 30, key: "30", label: "30 days" }, { value: 90, key: "90", label: "90 days" }, { value: 365, key: "365", label: "1 year" }, { value: null, key: "forever", label: "forever" },
];

function MemoryPanel({ m }: { m: AiView["memory"] }) {
  const { view, note, reload } = usePanel();
  const st = m && !("error" in m) ? m.state : null;
  const [conn, setConn] = useState(st?.connection ?? "");
  const [model, setModel] = useState(st?.model ?? "");
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!m) return <MemoryCard status={null}><p className="text-xs text-muted">The chat service did not report the memory store.</p></MemoryCard>;
  if ("error" in m) return <MemoryCard status={null}><p className="text-xs text-red-300">{m.error}</p></MemoryCard>;
  const status = !m.enabled || !st ? "off" : st.status;
  const lockedBy = view.slots.find((x) => x.id === "embeddings")?.lockedBy ?? null;

  const say = (what: string, r: { status: number; j: MemoryAnswer }) => {
    if (r.j.lockedBy) return note(`${what}: locked — ${r.j.lockedBy}`);
    if (!r.j.ok) return note(`${what}: ${r.j.error ?? `HTTP ${r.status}`}${r.j.code && r.j.code !== r.j.error ? ` (${r.j.code})` : ""}`);
  };
  async function turnOn() {
    setBusy(true);
    const r = await memoryAction("enable", { connection: conn, model });
    setBusy(false);
    if (!r.j.ok) return say("Turn on memory", r);
    note(r.j.already ? "Memory: already on." : `Memory: on, ${conn} · ${model}, ${r.j.dim} dimensions${r.j.reduced ? " (reduced)" : ""}.`);
    reload();
  }
  async function startFresh() {
    setBusy(true);
    const ask = await memoryAction("start-fresh", { connection: conn, model });
    if (!ask.j.needConfirm || typeof ask.j.count !== "number") { setBusy(false); return say("Start fresh", ask); }
    const n = ask.j.count;
    const oldest = ask.j.oldest ? ` (oldest from ${new Date(ask.j.oldest).toLocaleDateString()})` : "";
    if (!window.confirm(`This clears all ${n.toLocaleString()} stored memor${n === 1 ? "y" : "ies"}${oldest}. Memory restarts from now with ${model}. This cannot be undone.`)) { setBusy(false); return; }
    note("Starting fresh…");
    const r = await memoryAction("start-fresh", { connection: conn, model, confirm: n });
    setBusy(false);
    if (!r.j.ok) return say("Start fresh", r);
    note(`Started fresh: ${r.j.cleared?.toLocaleString() ?? 0} memories cleared; now ${conn} · ${model}, ${r.j.dim} dimensions.`);
    setChanging(false);
    reload();
  }
  async function resume() {
    setBusy(true);
    const r = await memoryAction("resume");
    setBusy(false);
    if (!r.j.ok) return say("Resume (probed the embedder first)", r);
    note("Memory: resumed.");
    reload();
  }
  async function setRetention(v: number | null) {
    const removes = v === null ? 0 : m && !("error" in m) ? m.olderThan?.[String(v)] ?? null : null;
    if (removes && !window.confirm(`Keep memories for ${v} days? The next daily run deletes ${removes.toLocaleString()} older one${removes === 1 ? "" : "s"}. This cannot be undone.`)) return;
    setBusy(true);
    const err = await saveKey("memory.retentionDays", v);
    setBusy(false);
    note(err ? `Retention: ${err}` : `Retention: ${v === null ? "forever" : `${v} days`}.`);
    if (!err) reload();
  }

  const picker = (
    <RoutePicker label="memory" embedOnly connection={conn} model={model} onChange={(c, mm) => { setConn(c); setModel(c ? mm : ""); }} />
  );
  const kept = m.rows ? `${m.rows.toLocaleString()} message${m.rows === 1 ? "" : "s"}${m.oldest ? ` since ${new Date(m.oldest).toLocaleDateString()}` : ""}${m.nextPurge ? ` · ${m.nextPurge.toLocaleString()} due for deletion` : ""}` : null;
  // Task 103 fix 1: the card's state is a label in its title row; the embedder is a named row whose
  // control is the picker and its action (Turn on, Start fresh); nothing sits in a box of its own.
  const embedder = lockedBy ? (
    <SettingRow layout="line" name="Embedder" control={<>{st && <span className="text-xs text-body">{st.connection} · {st.model}</span>}<LockMark /></>} />
  ) : status === "off" ? (
    <form onSubmit={(ev) => { ev.preventDefault(); void turnOn(); }} aria-label="Turn on memory">
      <SettingRow layout="line" name="Embedder" control={<>{picker}<button type="submit" className={btn} disabled={busy || !conn || !model}>Turn on memory</button></>} />
    </form>
  ) : changing ? (
    <form onSubmit={(ev) => { ev.preventDefault(); void startFresh(); }} aria-label="Start fresh">
      <SettingRow layout="line" name="Embedder" control={
        <>
          {picker}
          <button type="submit" className={btn} disabled={busy || !conn || !model}>{busy ? "Starting fresh…" : "Start fresh…"}</button>
          <button type="button" className={btn} disabled={busy} onClick={() => setChanging(false)}>Cancel</button>
        </>
      } />
    </form>
  ) : (
    <SettingRow layout="line" name="Embedder" control={
      <>
        {st && <span className="text-xs text-body break-all">{st.connection} · {st.model}</span>}
        {status === "paused" && <button type="button" className={btn} disabled={busy} onClick={() => void resume()}>Resume</button>}
      </>
    } />
  );
  return (
    <MemoryCard status={status}>
      {status === "paused" && st && (
        <p role="alert" className="mt-1 text-xs text-red-300">
          Paused{st.pausedReason ? `: ${st.pausedReason.replace(/_/g, " ")}` : ""}{st.pausedAt ? `, since ${ago(st.pausedAt)}` : ""}
        </p>
      )}
      <ul className="mt-2">
        <li className="py-1.5">{embedder}</li>
        {kept && <li className="border-t border-edge py-1.5"><SettingRow layout="line" name="Kept" control={<span className="text-xs text-body tabular-nums">{kept}</span>} /></li>}
        <li className="border-t border-edge py-1.5">
          <fieldset disabled={busy}>
            <SettingRow layout="line" name="Keep memories for" control={
              <Choice label="Memory retention" value={RETENTION.find((o) => o.value === (m.retentionDays ?? null))?.key ?? ""}
                options={RETENTION.map((o) => ({ value: o.key, label: o.label }))}
                onChange={(k) => { const o = RETENTION.find((x) => x.key === k); if (o && m.retentionDays !== o.value) void setRetention(o.value); }} />
            } />
          </fieldset>
        </li>
      </ul>
      {!lockedBy && (status !== "off" || changing) && (
        <Fold id="ai.memory.advanced" summary="Advanced">
          {!changing && <button type="button" className={btn} disabled={busy || status === "switching"} onClick={() => setChanging(true)}>Change embedder…</button>}
          <SettingRow layout="line" name="Vector size" control={<span className="text-xs text-body tabular-nums" data-vector-size>{m.columnDim ?? "unknown"}{st && st.dim !== m.columnDim ? ` (${st.dim} from this embedder)` : ""}</span>} />
          <WordFloor />
        </Fold>
      )}
    </MemoryCard>
  );
}

const MEMORY_WORD: Record<string, string> = { on: "On", off: "Off", paused: "Paused", switching: "Switching" };
/** The Memory card: its state is a label beside its title (as Announcements' Room card). */
function MemoryCard({ status, children }: { status: string | null; children: ReactNode }) {
  return (
    <Card title="Memory" aria-label="Memory" state={status ? (
      <span role="status" data-memory-status>
        <StateLabel tone={status === "on" ? "good" : status === "paused" ? "bad" : "plain"}>{MEMORY_WORD[status] ?? status}</StateLabel>
      </span>
    ) : undefined}>
      {children}
    </Card>
  );
}

/** The fewest words a message needs to be remembered. */
function WordFloor() {
  const { view, note, reload } = usePanel();
  const [v, setV] = useState(String(view.memoryMinWords.value));
  const [busy, setBusy] = useState(false);
  const env = view.memoryMinWords.envName;
  async function save() {
    setBusy(true);
    const err = await saveKey("memory.minWords", Number(v));
    note(err ? `Word floor: ${err}` : "Word floor: saved.");
    setBusy(false);
    if (!err) reload();
  }
  return (
    <form onSubmit={(ev) => { ev.preventDefault(); void save(); }} data-word-floor>
      <SettingRow layout="line" name="Fewest words to remember" labelFor="memory-word-floor" control={
        <>
          <input id="memory-word-floor" className={boxClass("number")} inputMode="numeric" value={v} disabled={!!env} onChange={(e) => setV(e.target.value.replace(/\D/g, ""))} aria-label="Memory word floor" />
          {env ? <LockMark /> : <button type="submit" className={btn} disabled={busy || !v || v === String(view.memoryMinWords.value)}>Save</button>}
        </>
      } />
    </form>
  );
}

/** Save (string) or revert (null) one content row. Resolves the error text, or null. */
async function saveContent(key: string, body: string | null): Promise<string | null> {
  try {
    const res = await postJson(`/api/admin/ai/content/${encodeURIComponent(key)}`, body === null ? undefined : { body }, body === null ? "DELETE" : "PUT");
    if (res.ok) return null;
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    return j.error ?? `not saved (HTTP ${res.status})`;
  } catch { return "not saved (network)"; }
}

const textarea = "w-full rounded-lg border border-edge bg-surface-1 px-3 py-2 font-mono text-xs leading-5 text-body placeholder:text-muted outline-none focus:border-edge-strong";

/** A prompt this install changed: its own text, and not the shipped default's. */
const promptEdited = (p: AiView["prompts"][number]) => !!p.own && p.own.body !== p.defaultPrompt;

/** One content body inside a task's fold: the shipped default (or nothing), this install's own
 *  text, edit, revert. `named`: the fold holds more than one, so each carries its name. */
function ContentEditor({ contentKey, label, defaultText, own, maxLength, named }: {
  contentKey: string; label: string; defaultText: string | null; own: { body: string; updatedBy: string; updatedAt: string } | null; maxLength: number; named: boolean;
}) {
  const { note, reload } = usePanel();
  const [text, setText] = useState(own?.body ?? defaultText ?? "");
  const [busy, setBusy] = useState(false);
  const [showDefault, setShowDefault] = useState(false);
  const dirty = text !== (own?.body ?? defaultText ?? "");
  async function save() {
    setBusy(true);
    const err = await saveContent(contentKey, text);
    note(err ? `${label}: ${err}` : `${label}: saved.`);
    setBusy(false);
    if (!err) reload();
  }
  async function revert() {
    if (!window.confirm(defaultText ? `Revert ${label} to the default?` : `Clear ${label}?`)) return;
    setBusy(true);
    const err = await saveContent(contentKey, null);
    note(err ? `${label}: ${err}` : `${label}: ${defaultText ? "back to the default" : "cleared"}.`);
    setBusy(false);
    if (!err) { setText(defaultText ?? ""); reload(); }
  }
  return (
    <div className="space-y-1" data-content={contentKey}>
      {named && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-secondary">{label}</span>
          {own && own.body !== defaultText && <StateLabel>Edited</StateLabel>}
        </div>
      )}
      <form className="space-y-2" onSubmit={(ev) => { ev.preventDefault(); void save(); }}>
        <textarea className={`${textarea} min-h-40`} value={text} maxLength={maxLength} onChange={(e) => setText(e.target.value)} aria-label={label} spellCheck />
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className={btn} disabled={busy || !dirty || (!!defaultText && !text.trim())}>Save</button>
          {own && <button type="button" className={btn} disabled={busy} onClick={() => void revert()}>{defaultText ? "Revert to default" : "Clear"}</button>}
          {own && defaultText && <button type="button" className={btn} onClick={() => setShowDefault((v) => !v)}>{showDefault ? "Hide default" : "Show default"}</button>}
          <span className="text-2xs text-muted">{text.length.toLocaleString()} / {maxLength.toLocaleString()}</span>
        </div>
      </form>
      {showDefault && defaultText && <pre className="mt-2 whitespace-pre-wrap rounded-lg border border-edge p-2 text-2xs text-secondary">{defaultText}</pre>}
    </div>
  );
}

type Behavior = Extract<ReturnType<typeof parseBotBehavior>, { ok: true }>["value"];
/** The shipped default behavior file (parseBotBehavior of nothing). */
function defaultBehavior(): Behavior {
  const d = parseBotBehavior(null);
  if (!d.ok) throw new Error("the default behavior file does not parse");
  return d.value;
}
const FACT_TAGS = ["schedule", "rules", "links", "jokes", "other"] as const;

/** The chat bot: its name, its switch, where it can speak, and its behavior file with the
 *  render-time meter (the same renderBotBehavior the bot runs). */
function BotSection() {
  const { view, note, reload } = usePanel();
  const [name, setName] = useState(view.botName.stored ?? "");
  const stored = parseBotBehavior(view.botBehavior?.body ?? null);
  const base = stored.ok ? stored.value : defaultBehavior();
  const [b, setB] = useState<Behavior>(base);
  const [avoidText, setAvoidText] = useState(b.avoid.join("\n"));
  const [busy, setBusy] = useState(false);
  const nameEnv = view.botName.sources.find((x) => x.source === "env");
  const enabledEnv = view.botEnabled.sources.find((x) => x.source === "env");
  const task = view.slots.find((x) => x.id === "bot.reply");
  const taskOn = !!task?.routes.some((r) => r.route?.enabled);
  const current: Behavior = { ...b, avoid: avoidText.split("\n").map((x) => x.trim()).filter(Boolean) };
  const json = JSON.stringify(current);
  const check = parseBotBehavior(json);
  const meter = check.ok ? renderBotBehavior(check.value, 6000) : null;
  const dirty = json !== JSON.stringify(base);

  const nameChanged = !nameEnv && !!name.trim() && name.trim() !== (view.botName.stored ?? "");

  async function saveName(clear: boolean): Promise<boolean> {
    setBusy(true);
    const err = await saveKey("bot.name", clear ? undefined : name.trim());
    note(err ? `Bot name: ${err}` : `Bot name: ${clear ? "cleared" : "saved"}.`);
    setBusy(false);
    if (!err && clear) setName("");
    return !err;
  }
  async function toggle() {
    setBusy(true);
    const err = await saveKey("bot.enabled", !view.botEnabled.value);
    note(err ? `Chat bot: ${err}` : `Chat bot: ${view.botEnabled.value ? "off" : "on"}.`);
    setBusy(false);
    if (!err) reload();
  }
  async function saveBehavior(): Promise<boolean> {
    setBusy(true);
    const err = await saveContent("bot.behavior", json);
    note(err ? `Behavior file: ${err}` : "Behavior file: saved.");
    setBusy(false);
    return !err;
  }
  // The card's one Save (the row rules' rule 3): the name and the behavior file, whichever changed.
  async function saveAll() {
    let ok = false;
    if (nameChanged) ok = (await saveName(false)) || ok;
    if (dirty && check.ok) ok = (await saveBehavior()) || ok;
    if (ok) reload();
  }
  async function resetBehavior() {
    if (!window.confirm("Revert the behavior file to the default?")) return;
    setBusy(true);
    const err = await saveContent("bot.behavior", null);
    note(err ? `Behavior file: ${err}` : "Behavior file: back to the default.");
    setBusy(false);
    if (!err) { setB(defaultBehavior()); setAvoidText(""); reload(); }
  }
  const setFact = (i: number, f: Partial<Behavior["facts"][number]>) => setB((x) => ({ ...x, facts: x.facts.map((y, j) => (j === i ? { ...y, ...f } : y)) }));
  const changes = (nameChanged ? 1 : 0) + (dirty ? 1 : 0);

  return (
    <Card title="Chat bot" aria-label="Chat bot">
      <form onSubmit={(ev) => { ev.preventDefault(); void saveAll(); }} aria-label="Chat bot settings">
        <ul>
          {/* The switch first: it applies at once (rule 3). */}
          <li className="py-1.5">
            {view.providesBot ? (
              // A plugin's bot answers chat on this install: who answers is the label (task 103).
              <SettingRow layout="line" name="Answer mentions" control={<StateLabel>Off: {view.providesBot} answers</StateLabel>} />
            ) : (
              <SettingRow layout="line" name="Answer mentions" control={
                <>
                  <Toggle on={view.botEnabled.value} onToggle={() => void toggle()} disabled={busy || !!enabledEnv} label="Answer mentions" />
                  <span className="w-6 text-xs text-secondary">{view.botEnabled.value ? "On" : "Off"}</span>
                  {enabledEnv && <LockMark />}
                </>
              } state={!taskOn && !enabledEnv && <StateLabel tone="warn">Replies task off</StateLabel>} />
            )}
          </li>
          <li className="border-t border-edge py-1.5">
            <SettingRow layout="stack" name="Name" labelFor="bot-name"
              control={<>
                <input id="bot-name" className={boxClass("short")} value={name} maxLength={32} onChange={(e) => setName(e.target.value)} disabled={!!nameEnv} placeholder="Bot" aria-label="Bot name" />
                {nameEnv && <LockMark />}
                {view.botName.stored && !nameEnv && <button type="button" className={btn} disabled={busy} onClick={() => void saveName(true).then((ok) => { if (ok) reload(); })}>Clear</button>}
              </>} />
          </li>
          <li className="border-t border-edge py-1.5 space-y-2" aria-label="Behavior file">
            <SettingRow layout="line" name="Behavior file" control={view.botBehavior ? <button type="button" className={btn} disabled={busy} onClick={() => void resetBehavior()}>Revert to default</button> : <StateLabel>Default</StateLabel>} />
            {!stored.ok && <p className="text-xs text-amber-300">The stored file does not parse ({stored.error}) — the bot is using the default.</p>}
            <label className="block text-xs text-secondary">Persona
              <textarea className={`${textarea} mt-1 min-h-24`} value={b.persona} maxLength={2000} onChange={(e) => setB((x) => ({ ...x, persona: e.target.value }))} aria-label="Persona" />
            </label>
            <label className="block text-xs text-secondary">Never discuss
              <textarea className={`${textarea} mt-1 min-h-16`} value={avoidText} onChange={(e) => setAvoidText(e.target.value)} aria-label="Topics to avoid" />
            </label>
            <div className="space-y-2">
              <p className="text-xs text-secondary">Facts</p>
              {b.facts.map((f, i) => (
                <div key={i} className={`flex flex-wrap items-start gap-2 ${meter?.omitted.includes(i) ? "opacity-60" : ""}`}>
                  <select className={`${input} basis-28 flex-none`} value={f.tag} onChange={(e) => setFact(i, { tag: e.target.value as Behavior["facts"][number]["tag"] })} aria-label={`Tag of fact ${i + 1}`}>
                    {FACT_TAGS.map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                  <input className={input} value={f.text} maxLength={300} onChange={(e) => setFact(i, { text: e.target.value })} aria-label={`Fact ${i + 1}`} />
                  <button type="button" className={btn} onClick={() => setB((x) => ({ ...x, facts: x.facts.filter((_, j) => j !== i) }))} aria-label={`Remove fact ${i + 1}`}>Remove</button>
                  {meter?.omitted.includes(i) && <StateLabel tone="warn">Left out</StateLabel>}
                </div>
              ))}
              <button type="button" className={`${btn} block`} disabled={b.facts.length >= 60} onClick={() => setB((x) => ({ ...x, facts: [...x.facts, { text: "", tag: "other" }] }))}>Add fact</button>
            </div>
            {/* A choice is one line (rule 1). */}
            {([
              ["replyLength", "Reply length", [["short", "short"], ["medium", "medium"]]],
              ["swearing", "Swearing", [["avoid", "avoid"], ["allow", "allow"]]],
              ["emoji", "Emoji", [["allow", "allow"], ["avoid", "avoid"]]],
            ] as const).map(([k, label, opts]) => (
              <SettingRow key={k} layout="line" name={label} control={
                <Choice label={label} value={b.settings[k] as string} options={opts.map(([v, t]) => ({ value: v as string, label: t }))}
                  onChange={(v) => setB((x) => ({ ...x, settings: { ...x.settings, [k]: v } }))} />
              } />
            ))}
            <p role="status" className={`text-2xs ${!check.ok || (meter && meter.omitted.length) ? "text-amber-300" : "text-muted"}`}>
              {!check.ok ? `Not valid yet: ${check.error}`
                : `${meter!.used.toLocaleString()} / ${meter!.cap.toLocaleString()} characters${meter!.omitted.length ? ` · ${meter!.omitted.length} left out` : ""}`}
            </p>
          </li>
        </ul>
        <CardSave changes={changes} busy={busy || (dirty && !check.ok)} what="Chat bot" />
      </form>
    </Card>
  );
}

/** The numbers, each a name and its box (the row rules); what each means is the wiki's (task 103). */
const AUTOMOD_NUMBERS: { key: string; label: string }[] = [
  { key: "automod.holdBudgetMs", label: "Time budget (ms)" },
  { key: "automod.minConfidence", label: "Confidence floor (0–1)" },
  { key: "automod.holdExpiry", label: "Drop unreviewed holds after (s)" },
  { key: "automod.markAfterCount", label: "Mark after (messages)" },
  { key: "automod.markAfterHours", label: "Mark window (hours)" },
];

function AutomodSettings() {
  const { view, note, reload } = usePanel();
  const a = view.automod;
  const [busy, setBusy] = useState(false);
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(AUTOMOD_NUMBERS.map((n) => [n.key, String(a[n.key]?.value ?? "")])));
  const task = view.slots.find((x) => x.id === "automod.classify");
  const taskOn = !!task?.routes.some((r) => r.route?.enabled);
  const on = a["automod.enabled"]?.value === true;
  async function put(key: string, value: unknown, label: string) {
    setBusy(true);
    const err = await saveKey(key, value);
    note(err ? `${label}: ${err}` : `${label}: saved.`);
    setBusy(false);
    if (!err) reload();
  }
  return (
    <Card title="Automod" aria-label="Automod">
      <ul>
        <li className="py-1.5">
          <SettingRow layout="line" name="Check chat messages" control={
            <>
              <Toggle on={on} onToggle={() => void put("automod.enabled", !on, "Automod")} disabled={busy || !!a["automod.enabled"]?.envName} label="Check chat messages" />
              <span className="w-6 text-xs text-secondary">{on ? "On" : "Off"}</span>
              {a["automod.enabled"]?.envName && <LockMark />}
            </>
          } state={!taskOn && <StateLabel tone="warn">Check task off</StateLabel>} />
        </li>
        <li className="border-t border-edge py-1.5">
          <SettingRow layout="line" name="Skip paying supporters" control={
            <>
              <Toggle on={a["automod.skipSupporters"]?.value === true} disabled={busy || !!a["automod.skipSupporters"]?.envName} label="Skip paying supporters"
                onToggle={() => void put("automod.skipSupporters", a["automod.skipSupporters"]?.value !== true, "Skip supporters")} />
              <span className="w-6 text-xs text-secondary">{a["automod.skipSupporters"]?.value === true ? "On" : "Off"}</span>
              {a["automod.skipSupporters"]?.envName && <LockMark />}
            </>
          } />
        </li>
      </ul>
      <Fold id="ai.automod.advanced" summary="Advanced">
      <form onSubmit={(ev) => ev.preventDefault()} data-automod-numbers>
        <ul>
        {AUTOMOD_NUMBERS.map((n) => {
          const env = a[n.key]?.envName;
          const id = `automod-${n.key.split(".")[1]}`;
          return (
            <li key={n.key} className="border-t border-edge py-1.5 first:border-t-0">
              <SettingRow layout="line" name={n.label} labelFor={id} control={
                <>
                  <input id={id} className={boxClass("number")} inputMode="decimal" value={vals[n.key] ?? ""} disabled={!!env}
                    onChange={(e) => setVals((v) => ({ ...v, [n.key]: e.target.value }))} aria-label={n.label} />
                  {env ? <LockMark /> : (
                    <button type="button" className={btn} disabled={busy || vals[n.key] === String(a[n.key]?.value ?? "") || !vals[n.key]?.trim()}
                      onClick={() => void put(n.key, Number(vals[n.key]), n.label)}>Save</button>
                  )}
                </>
              } />
            </li>
          );
        })}
        </ul>
      </form>
      </Fold>
    </Card>
  );
}

/** What the check may call risky: added to the policy prompt for you. */
function AutomodCategories() {
  const { view, note, reload } = usePanel();
  const a = view.automod;
  const [busy, setBusy] = useState(false);
  const [cats, setCats] = useState(((a["automod.categories"]?.value as string[] | undefined) ?? []).join(", "));
  const env = a["automod.categories"]?.envName;
  async function save() {
    setBusy(true);
    const err = await saveKey("automod.categories", cats.split(",").map((c) => c.trim().toLowerCase()).filter(Boolean));
    note(err ? `Categories: ${err}` : "Categories: saved.");
    setBusy(false);
    if (!err) reload();
  }
  return (
    <Card title="Categories" aria-label="Categories">
      <form className="flex flex-wrap items-center gap-2" onSubmit={(ev) => { ev.preventDefault(); void save(); }}>
        <input className={boxClass("long")} value={cats} onChange={(e) => setCats(e.target.value)} aria-label="Automod categories" placeholder="spam, threats" disabled={!!env} />
        {env ? <LockMark /> : <button type="submit" className={btn} disabled={busy}>Save</button>}
      </form>
    </Card>
  );
}

function ModeSection() {
  const { view, note, reload } = usePanel();
  const [conn, setConn] = useState(view.defaultRoute?.connection ?? "");
  const [model, setModel] = useState(view.defaultRoute?.model ?? "");
  const [busy, setBusy] = useState(false);
  const modeEnv = view.mode.sources.find((s) => s.source === "env");
  const simple = view.mode.value === "simple";
  // In Simple mode the default runs every chat task that no env pins — plugins' tasks included.
  const affected = view.slots.filter((s) => s.kind === "chat" && !s.envPinned && (s.group === "plugin" ? s.task?.enabled !== false : s.task?.enabled === true));

  async function put(key: string, value: unknown, done: string) {
    setBusy(true);
    const err = await saveKey(key, value);
    note(err ? `${done}: ${err}` : `${done}: saved.`);
    setBusy(false);
    if (!err) reload();
  }
  function saveDefault() {
    if (conn && model && simple && affected.length &&
      !window.confirm(`In Simple mode this model runs ${affected.length} task${affected.length === 1 ? "" : "s"}: ${affected.map((s) => s.label).join(", ")}. Save it?`)) return;
    void put("ai.default", conn && model ? { connection: conn, model } : undefined, "Default model");
  }
  const dirty = conn !== (view.defaultRoute?.connection ?? "") || model !== (view.defaultRoute?.model ?? "");

  return (
    <Card title="Mode" aria-label="Mode">
      <fieldset disabled={busy || !!modeEnv} className="flex flex-wrap items-center gap-2">
        <Choice label="AI mode" value={view.mode.value}
          options={[{ value: "simple", label: "Simple" }, { value: "advanced", label: "Advanced" }] as const}
          onChange={(m) => { if (view.mode.value !== m) void put("ai.mode", m, "Mode"); }} />
        {modeEnv && <LockMark />}
      </fieldset>

      <h3 className={`mt-4 ${h3}`}>Default model</h3>
      <form className="mt-1 space-y-2" onSubmit={(ev) => { ev.preventDefault(); saveDefault(); }}>
        <RoutePicker label="default" connection={conn} model={model} onChange={(c, m) => { setConn(c); setModel(c ? m : ""); }} />
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" className={btn} disabled={busy || !dirty || (!!conn && !model)}>Save</button>
          {view.defaultRoute && <button type="button" className={btn} disabled={busy} onClick={() => { setConn(""); setModel(""); void put("ai.default", undefined, "Default model"); }}>Clear</button>}
          {simple && !affected.length && <StateLabel>No task on</StateLabel>}
        </div>
      </form>
      {/* What the default runs, as a value; none yet is a state (task 103). */}
      {simple && affected.length > 0 && <p className="mt-1 text-2xs text-muted" data-default-runs>Runs: {affected.map((s) => s.label).join(", ")}</p>}
    </Card>
  );
}

/** The Help Desk tab's one card: its switch and its picture, a row each. */
function HelpdeskCard({ botId }: { botId: string | null }) {
  const { view, note, reload } = usePanel();
  const [busy, setBusy] = useState(false);
  const helpEnv = view.helpdeskEnabled.sources.find((s) => s.source === "env");
  async function toggle() {
    setBusy(true);
    const err = await saveKey("helpdesk.enabled", !view.helpdeskEnabled.value);
    note(err ? `Help desk: ${err}` : "Help desk: saved.");
    setBusy(false);
    if (!err) reload();
  }
  return (
    <Card title="Help desk" aria-label="Help desk">
      <ul>
        <li className="py-1.5">
          <SettingRow layout="line" name="Answer with the AI" control={
            <>
              <Toggle on={view.helpdeskEnabled.value} onToggle={() => void toggle()} disabled={busy || !!helpEnv} label="Answer with the AI" />
              <span className="w-6 text-xs text-secondary">{view.helpdeskEnabled.value ? "On" : "Off"}</span>
              {helpEnv && <LockMark />}
            </>
          } />
        </li>
        <li className="border-t border-edge py-1.5"><HelpdeskPicture botId={botId} /></li>
      </ul>
    </Card>
  );
}

/** The tasks that belong to one sub-tab, with what each runs on right now. */
function TasksCard({ sub, title = "Tasks" }: { sub: AiSub; title?: string }) {
  const { view } = usePanel();
  const mine = view.slots.filter((s) => aiSubOf(s.id, s.group) === sub);
  const product = mine.filter((s) => s.group === "product");
  const plugin = mine.filter((s) => s.group === "plugin");
  if (!mine.length) return null;
  const withPrompts = mine.some((s) => s.id === "helpdesk.answer" || view.prompts.some((p) => p.task === s.id));
  return (
    <Card title={title} aria-label={title}>
      {withPrompts && !view.contentReachable && <p className="mb-2 text-xs text-amber-300" data-prompts-unread>Could not read this install&apos;s prompts: showing the defaults.</p>}
      {product.length > 0 && <ul className="space-y-3">{product.map((s) => <SlotRow key={s.id} s={s} />)}</ul>}
      {plugin.length > 0 && (
        <>
          <h3 className={`${product.length ? "mt-5" : ""} mb-2 ${h3}`}>Plugins on this install</h3>
          <ul className="space-y-3">{plugin.map((s) => <SlotRow key={s.id} s={s} />)}</ul>
        </>
      )}
    </Card>
  );
}

/** The AI section of the Admin Panel: one sub-tab's cards (the rail is the panel's). */
export default function AiPanel({ sub, inst, reloadInst, note }: {
  sub: AiSub; inst: InstanceView; reloadInst: () => void; note: (m: string) => void;
}) {
  const [view, setView] = useState<AiView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<Record<string, string[]>>({});
  const detect = useCallback(async (connection: string) => {
    const r = await runCheck("detect", connection);
    if (r.error) { note(`Detect ${connection}: ${r.error}`); return; }
    if (!r.ok) { note(`Detect ${connection} (${r.package ? serviceName(r.package) : "?"}): ${r.unanswered ? "the service did not answer in time" : CODE[r.code ?? ""] ?? r.code}`); return; }
    setModels((m) => ({ ...m, [connection]: r.models ?? [] }));
    note(`Detect ${connection} (${serviceName(r.package ?? "?")}): ${(r.models ?? []).length} model(s).`);
  }, [note]);

  const load = useCallback(() => {
    getJson<AiView>("/api/admin/ai", { cache: "no-store" })
      .then((v) => { setView(v); setError(null); })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "could not load"));
  }, []);
  useEffect(() => { load(); }, [load]);
  const reloadBoth = useCallback(() => { load(); reloadInst(); }, [load, reloadInst]);

  if (error) return <p className="text-sm text-red-300">Could not load the AI settings: {error}</p>;
  if (!view) return <p role="status" className="text-sm text-muted">Loading AI settings…</p>;

  return (
    <PanelCtx.Provider value={{ view, note, reload: load, models, detect }}>
    <div className="space-y-4">
      {!view.routesReachable && (
        <Notice><p className="text-xs text-amber-300">The chat service is not answering. Restart it from the server, then reload this page.</p></Notice>
      )}

      {sub === "models" && (
        <>
          <ModeSection />
          <Card title="Connections" aria-label="Connections">
            <ul className="space-y-3">{view.connections.map((c) => <ConnectionRow key={c.id} c={c} />)}</ul>
            <AddConnection />
          </Card>
          <KeyCards view={inst} groups={keyGroupsFor("models")} onChanged={reloadBoth} note={note} />
          <TasksCard sub="models" title="Other tasks" />
        </>
      )}

      {sub === "bot" && (
        <>
          <BotSection />
          <KeyCards view={inst} groups={keyGroupsFor("bot").filter((g) => !g.advanced)} onChanged={reloadBoth} note={note} />
          <Card aria-label="Advanced">
            <Fold id="ai.bot.advanced" summary="Advanced">
              <KeyCards view={inst} groups={keyGroupsFor("bot").filter((g) => g.advanced)} onChanged={reloadBoth} note={note} />
            </Fold>
          </Card>
          <TasksCard sub="bot" />
        </>
      )}

      {sub === "scoring" && (
        view.slots.some((s) => aiSubOf(s.id, s.group) === "scoring")
          ? <TasksCard sub="scoring" />
          : <Card><p className="text-xs text-muted">No scoring tasks</p></Card>
      )}

      {sub === "automod" && (
        <>
          <AutomodSettings />
          {/* The check's task (its policy prompt in its fold), then the categories added to it. */}
          <TasksCard sub="automod" />
          <AutomodCategories />
        </>
      )}

      {sub === "helpdesk" && (
        <>
          <HelpdeskCard botId={botMatrixId(inst)} />
          <TasksCard sub="helpdesk" />
        </>
      )}

      {sub === "embeddings" && (
        <>
          <TasksCard sub="embeddings" />
          <MemoryPanel m={view.memory} />
        </>
      )}
    </div>
    </PanelCtx.Provider>
  );
}
