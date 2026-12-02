"use client";

import { useCallback, useEffect, useState } from "react";
import { Toggle } from "./SettingsControls";
import { SettingRow, StateLabel } from "./SettingRows";
import {
  browserFacts, supportOf, cardState, localSubscription, turnOnHere, turnOffHere, pushApi,
  type CardState, type LocalSub, type Support,
} from "@/app/lib/push/pushClient";
import type { PushView } from "@/app/lib/push/pushServer";
import type { PushKind } from "@/app/lib/push/pushSender";
import { MATRIX_MARK } from "@/app/lib/push/pushRoomBridge";
import { QuietHours, OwnAddresses, type Post } from "./NotificationsPerson";

// The account card's Notifications page: "Notifications on this device". The browser asks for
// permission only when the person presses the button. Per device, so the choices live with the
// device on the server (/api/push), never in the synced settings.

const BUTTON = "rounded-lg border border-edge px-3 py-1.5 text-sm text-body hover:bg-surface-1 disabled:opacity-40";

/** This device takes a DM or a mention: the page then reports its room on screen (pushRoomBridge.ts). */
function markMatrix(on: boolean) {
  try { if (on) localStorage.setItem(MATRIX_MARK, "1"); else localStorage.removeItem(MATRIX_MARK); } catch { /* private mode */ }
}
const takesMatrix = (kinds: readonly string[]) => kinds.includes("dm") || kinds.includes("mention");

/** The card's state where it has no switches: a state label, and for a state the person can change,
 *  one line that says what to do (task 104: an error that says what to do, nothing more). */
const LABEL: Partial<Record<CardState["kind"], string>> = {
  off: "Off on this site",
  unavailable: "Not available yet",
  "ios-install": "Needs the Home Screen app",
  unsupported: "Not in this browser",
  denied: "Blocked in this browser",
  stopped: "Stopped",
};
const WORDS: Partial<Record<CardState["kind"], string>> = {
  unavailable: "This site can't send notifications yet. Try again in a few minutes.",
  "ios-install": "Tap Share, then Add to Home Screen, and open the site from that icon.",
  unsupported: "Open the site in Chrome, Firefox, Edge or Safari to turn them on.",
  denied: "Allow notifications in this site's settings in your browser, then come back here.",
};

export default function NotificationsSettings({ facts }: { facts?: () => ReturnType<typeof browserFacts> }) {
  const [view, setView] = useState<PushView | null>(null);
  const [support, setSupport] = useState<Support | null>(null);
  const [local, setLocal] = useState<LocalSub>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  /** The site's answer and this browser's state, read together. */
  const read = useCallback(async () => {
    const s = supportOf((facts ?? browserFacts)());
    const [res, here] = await Promise.all([
      pushApi(),
      s === "ok" || s === "denied" ? localSubscription().catch(() => null) : Promise.resolve(null),
    ]);
    const v = res?.ok ? ((await res.json().catch(() => null)) as PushView | null) : null;
    return { s, v, local: here?.local ?? null };
  }, [facts]);
  const apply = useCallback((r: Awaited<ReturnType<typeof read>>) => {
    if (!r.v) { setNote("Couldn't load your notification settings."); return; }
    setSupport(r.s);
    setView(r.v);
    setLocal(r.local);
  }, []);
  const load = async () => apply(await read());

  useEffect(() => {
    let cancelled = false;
    read().then((r) => { if (!cancelled) apply(r); }).catch(() => {});
    return () => { cancelled = true; };
  }, [read, apply]);

  async function turnOn() {
    if (!view?.publicKey || busy) return;
    setBusy(true);
    setNote(null);
    const r = await turnOnHere(view.publicKey);
    if (!r.ok) {
      setBusy(false);
      if (r.reason === "denied") setSupport("denied");
      else setNote(r.reason === "dismissed" ? "Nothing changed: the browser's question was closed without an answer." : "This browser couldn't turn notifications on. Try again, or try another browser. On a phone without Google services, use Send to my own push address below.");
      return;
    }
    const res = await pushApi({ action: "subscribe", subscription: r.subscription, serverKey: view.publicKey });
    const d = (await res?.json().catch(() => null)) as { error?: string } | null;
    setBusy(false);
    if (!res?.ok) { setNote(d?.error ? `Not turned on: ${d.error}.` : "Not turned on: try again."); return; }
    setNote("Turned on.");
    await load();
  }

  async function setKinds(id: string, kinds: PushKind[]) {
    setBusy(true);
    setNote(null);
    const res = await pushApi({ action: "kinds", id, kinds });
    const d = (await res?.json().catch(() => null)) as { error?: string } | null;
    setBusy(false);
    if (!res?.ok) { setNote(d?.error ? `Not saved: ${d.error}.` : "Couldn't save — try again."); return; }
    await load();
  }

  async function stopAddress(id: string) {
    setBusy(true);
    setNote(null);
    const r = await post({ action: "address-stop", id });
    setBusy(false);
    setNote(r.ok ? "Stopped sending to that address." : "Couldn't stop it — try again.");
    if (r.ok) await load();
  }

  async function stop(id: string, here: boolean) {
    setBusy(true);
    setNote(null);
    if (here) { await turnOffHere().catch(() => {}); markMatrix(false); }
    const res = await pushApi({ action: "stop", id });
    setBusy(false);
    if (!res?.ok) { setNote("Couldn't stop it — try again."); return; }
    setNote(here ? "Stopped on this device." : "Stopped on that device.");
    await load();
  }

  /** A person-level action (quiet hours, own addresses): the answer and its body. */
  const post: Post = async (body) => {
    const res = await pushApi(body);
    const data = (await res?.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: !!res?.ok, data };
  };

  // Whether THIS device — or one of the person's own addresses — takes a DM or a mention (null
  // while loading): kept in the page's mark (the page then reports the room on screen), and the
  // Matrix pushers checked once each time the card shows them on.
  const loaded = view && support ? cardState(view, support, local) : null;
  const hereMatrix = loaded
    ? (loaded.kind === "on" && takesMatrix(loaded.device.kinds)) || view!.addresses.some((a) => a.state === "on" && takesMatrix(a.kinds))
    : null;
  useEffect(() => {
    if (hereMatrix === null) return;
    markMatrix(hereMatrix);
    if (hereMatrix) void pushApi({ action: "ensure" });
  }, [hereMatrix]);

  if (!view || !support) {
    return <div className="p-3">{note ? <p role="status" className="px-1 text-xs text-secondary">{note}</p> : <p className="px-1 text-xs text-muted">Loading…</p>}</div>;
  }
  const state = cardState(view, support, local);
  const here = state.kind === "on" ? state.device : null;
  const others = view.devices.filter((d) => d.id !== here?.id);

  return (
    <div className="p-3 space-y-3">
      <section aria-labelledby="push-here" className="space-y-2 px-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 id="push-here" className="text-sm text-body">Notifications on this device</h3>
          {LABEL[state.kind] && <span className="inline-flex" data-push-state={state.kind}><StateLabel tone={state.kind === "off" || state.kind === "stopped" ? "plain" : "warn"}>{LABEL[state.kind]}</StateLabel></span>}
        </div>
        {WORDS[state.kind] && <p className="text-xs text-muted leading-relaxed">{WORDS[state.kind]}</p>}
        {(state.kind === "ready" || state.kind === "stopped") && (
          <button type="button" className={BUTTON} disabled={busy} onClick={() => void turnOn()}>
            {busy ? "Turning on…" : state.kind === "stopped" ? "Turn on again" : "Turn on notifications"}
          </button>
        )}
        {here && (
          <>
            <ul className="space-y-1">
              {view.kinds.map((k) => {
                const on = here.kinds.includes(k.id);
                return (
                  <li key={k.id}>
                    <SettingRow layout="line" name={k.label} control={
                      <Toggle
                        on={on}
                        label={k.label}
                        disabled={busy}
                        onToggle={() => void setKinds(here.id, on ? here.kinds.filter((x) => x !== k.id) : [...here.kinds, k.id])}
                      />
                    } />
                  </li>
                );
              })}
            </ul>
            <button type="button" className={BUTTON} disabled={busy} onClick={() => void stop(here.id, true)}>Stop on this device</button>
          </>
        )}
      </section>
      {note && <p role="status" className="px-1 text-xs text-secondary">{note}</p>}
      {view.state !== "off" && <OwnAddresses view={view} post={post} reload={load} busy={busy} />}
      {view.state !== "off" && <QuietHours view={view} post={post} reload={load} busy={busy} />}
      {(others.length > 0 || view.addresses.length > 0) && (
        <section aria-labelledby="push-others" className="space-y-2 px-1">
          <h3 id="push-others" className="text-sm text-body">Your other devices</h3>
          <ul className="space-y-2">
            {others.map((d) => (
              <li key={d.id} className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-body truncate">{d.label}</span>
                  <span className="block text-2xs text-muted">Turned on {new Date(d.createdAt).toLocaleDateString()}</span>
                </span>
                <button type="button" className={BUTTON} disabled={busy} onClick={() => void stop(d.id, false)}>Stop</button>
              </li>
            ))}
            {view.addresses.map((a) => (
              <li key={`a${a.id}`} className="flex items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-body truncate">{a.label}</span>
                  <span className="block text-2xs text-muted truncate">{a.where}{a.state === "on" ? "" : a.state === "stopped" ? " · stopped" : " · waiting for its code"}</span>
                </span>
                <button type="button" className={BUTTON} disabled={busy} onClick={() => void stopAddress(a.id)}>Stop</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
