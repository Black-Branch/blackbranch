"use client";

import { Fold, Tile } from "@/app/components/chrome";
import { useState } from "react";
import { Toggle } from "./SettingsControls";
import { SettingRow, StateLabel } from "./SettingRows";
import type { PushView } from "@/app/lib/push/pushServer";
import type { PushKind } from "@/app/lib/push/pushSender";
import type { AddressView } from "@/app/lib/push/pushAddresses";

// The two parts of the Notifications card that belong to the PERSON, not to this browser: quiet
// hours, and "Send to my own push address" (an ntfy topic, for a phone without Google's push).
// NotificationsSettings.tsx renders them under its device switches.

const BUTTON = "rounded-lg border border-edge px-3 py-1.5 text-sm text-body hover:bg-surface-1 disabled:opacity-40";
const INPUT = "block w-full rounded-lg border border-edge bg-surface-1 px-3 py-1.5 text-sm text-body outline-none focus:border-edge-strong";

export type Post = (body: Record<string, unknown>) => Promise<{ ok: boolean; data: Record<string, unknown> | null }>;

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const minutes = (v: string) => { const [h, m] = v.split(":").map(Number); return Number.isInteger(h) && Number.isInteger(m) ? h! * 60 + m! : null; };
function browserZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

export function QuietHours({ view, post, reload, busy }: { view: PushView; post: Post; reload: () => Promise<void>; busy: boolean }) {
  const q = view.quiet;
  const [start, setStart] = useState(hhmm(q?.start ?? 22 * 60));
  const [end, setEnd] = useState(hhmm(q?.end ?? 7 * 60));
  const [note, setNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const here = browserZone();
  const zone = q?.zone ?? here;

  async function save(off: boolean) {
    setSaving(true);
    setNote(null);
    const s = minutes(start), e = minutes(end);
    const r = await post(off ? { action: "quiet", off: true } : { action: "quiet", zone: here, start: s, end: e });
    setSaving(false);
    if (!r.ok) { setNote(typeof r.data?.error === "string" ? `Not saved: ${r.data.error}.` : "Couldn't save — try again."); return; }
    setNote(off ? "Quiet hours are off." : `Saved: quiet from ${start} to ${end}.`);
    await reload();
  }

  return (
    <section aria-labelledby="push-quiet" className="space-y-2 px-1">
      <SettingRow layout="line" name={<span id="push-quiet">Quiet hours</span>} control={
        <Toggle on={!!q} label="Quiet hours" disabled={busy || saving} onToggle={() => void save(!!q)} />
      } />
      {q && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs text-muted">From
              <input type="time" className={`${INPUT} mt-1 w-32`} value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
            <label className="text-xs text-muted">To
              <input type="time" className={`${INPUT} mt-1 w-32`} value={end} onChange={(e) => setEnd(e.target.value)} />
            </label>
            <button type="button" className={BUTTON} disabled={busy || saving || start === end} onClick={() => void save(false)}>Save</button>
          </div>
          <p className="flex flex-wrap items-center gap-2 text-2xs text-muted">
            <span>{zone}</span>
            {zone !== here && <StateLabel>{`This browser: ${here}`}</StateLabel>}
          </p>
        </>
      )}
      {note && <p role="status" className="text-xs text-secondary">{note}</p>}
    </section>
  );
}

const STATE_LABEL: Record<AddressView["state"], string> = {
  unconfirmed: "Waiting for its code",
  on: "On",
  stopped: "Stopped",
};

function OwnAddress({ a, view, post, reload, busy }: { a: AddressView; view: PushView; post: Post; reload: () => Promise<void>; busy: boolean }) {
  const [code, setCode] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const run = async (body: Record<string, unknown>, done: string) => {
    setWorking(true);
    setNote(null);
    const r = await post({ ...body, id: a.id });
    setWorking(false);
    setNote(r.ok ? done : typeof r.data?.error === "string" ? `${r.data.error[0]!.toUpperCase()}${r.data.error.slice(1)}.` : "Couldn't do that — try again.");
    if (r.ok) { setCode(""); await reload(); }
  };
  const off = busy || working;
  return (
    <Tile as="li">
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm text-body">{a.label}</span>
            <StateLabel tone={a.state === "stopped" ? "bad" : a.state === "on" ? "good" : "plain"}>{STATE_LABEL[a.state]}</StateLabel>
          </span>
          <span className="block text-2xs text-muted truncate">{a.where}{a.hasToken ? " · with an access token" : ""}</span>
        </span>
        <button type="button" className={BUTTON} disabled={off} onClick={() => void run({ action: "address-stop" }, "Stopped.")}>Stop</button>
      </div>
      {/* Why it stopped, in the server's words: the error; "Send a new test" below is the way back. */}
      {a.state === "stopped" && <p className="text-xs text-red-300">{a.lastError ? `${a.lastError[0]!.toUpperCase()}${a.lastError.slice(1)}` : "The address refused the last notifications."}</p>}
      {a.state !== "on" && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-muted">Code from the test
            <input inputMode="numeric" autoComplete="one-time-code" maxLength={8} className={`${INPUT} mt-1 w-32`} value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
          <button type="button" className={BUTTON} disabled={off || code.replace(/\s/g, "").length !== 6} onClick={() => void run({ action: "address-confirm", code }, "Confirmed: notifications will arrive at this address.")}>Confirm</button>
        </div>
      )}
      {a.state === "on" && (
        <ul className="space-y-2">
          {view.kinds.map((k) => {
            const on = a.kinds.includes(k.id);
            const next: PushKind[] = on ? a.kinds.filter((x) => x !== k.id) : [...a.kinds, k.id];
            return (
              <li key={k.id}>
                <SettingRow layout="line" name={k.label} control={
                  <Toggle on={on} label={`${k.label} (your address)`} disabled={off} onToggle={() => void run({ action: "address-kinds", kinds: next }, "Saved.")} />
                } />
              </li>
            );
          })}
        </ul>
      )}
      <button type="button" className={BUTTON} disabled={off} onClick={() => void run({ action: "address-test" }, a.state === "on" ? "Test sent: check your ntfy app." : "Test sent: type the code it shows.")}>
        {a.state === "on" ? "Send a test" : "Send a new test"}
      </button>
      {note && <p role="status" className="text-xs text-secondary">{note}</p>}
    </div>
    </Tile>
  );
}

export function OwnAddresses({ view, post, reload, busy }: { view: PushView; post: Post; reload: () => Promise<void>; busy: boolean }) {
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  if (!view.ownAddress) {
    return view.addresses.length ? <p className="px-1 text-xs text-muted">Sending to your own push address is switched off on this site.</p> : null;
  }
  async function add() {
    setWorking(true);
    setNote(null);
    const r = await post({ action: "address-add", url, token });
    setWorking(false);
    const err = typeof r.data?.error === "string" ? r.data.error : null;
    if (!r.ok) { setNote(err ? `Not added: ${err}.` : "Couldn't add it — try again."); return; }
    setNote(r.data?.sent ? "Test sent: open ntfy, then type the code it shows below." : `Added, but the test did not arrive: ${err ?? "try Send a new test"}.`);
    setUrl(""); setToken("");
    await reload();
  }
  const full = view.addresses.length >= 2;
  return (
    <div className="px-1">
    <Fold size="sm" defaultOpen={view.addresses.length > 0} summary="Send to my own push address">
      <div className="space-y-2">
        {/* What leaves the site, at the moment a person adds an address (task 104 "stays"). */}
        <p className="text-xs text-secondary" data-ntfy-privacy="">Anyone who knows the topic&apos;s name can read these.</p>
        {view.addresses.length > 0 && (
          <ul className="space-y-2">
            {view.addresses.map((a) => <OwnAddress key={a.id} a={a} view={view} post={post} reload={reload} busy={busy} />)}
          </ul>
        )}
        {!full && (
          <div className="space-y-2">
            <label className="block text-xs text-muted">Topic address
              <input type="url" inputMode="url" autoCapitalize="none" spellCheck={false} placeholder="https://ntfy.sh/your-topic" className={`${INPUT} mt-1`} value={url} onChange={(e) => setUrl(e.target.value)} />
            </label>
            <label className="block text-xs text-muted">Access token (optional)
              <input type="password" autoComplete="off" placeholder="tk_…" className={`${INPUT} mt-1`} value={token} onChange={(e) => setToken(e.target.value)} />
            </label>
            <button type="button" className={BUTTON} disabled={busy || working || url.trim().length < 5} onClick={() => void add()}>{working ? "Sending…" : "Send a test"}</button>
          </div>
        )}
        {note && <p role="status" className="text-xs text-secondary">{note}</p>}
      </div>
    </Fold>
    </div>
  );
}
