"use client";

// Instance keys as cards of rows: where each
// service gets a key, and — for credentials — set / not set, `…abcd`, last tested, a Test button
// and a write-only input. Which keys sit in which card is adminLayout.ts.
//
// A plain setting's editor starts from its current value (a choice on it, a text box filled with
// it, a list as its items with add and remove), so a save changes what was meant and nothing else.
// A credential never comes back: its input stays empty and is cleared the moment it is saved.
// Every route behind this checks is_admin itself — this component being admin-only is not the
// guard.

import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { postJson } from "@/app/lib/http";
import { Toggle, FIELD } from "@/app/components/SettingsControls";
import { SettingRow, CardSave, LockedList, StateLabel, boxClass, SECRET_BOX } from "@/app/components/SettingRows";
import type { InstanceView } from "@/app/lib/instanceAdminView";
import { Card } from "@/app/components/chrome";
import { h2, btn, chip, ago } from "./parts";
import {
  pendingRestarts, desiredSwitch, currentList, listAdd, listRemove, draftOf, hostApplyState,
  rowLabel, switchShownOn, storedForShown, boxWidthFor, guideCard,
} from "./keyRowText";
import { lockedByServer, lockedValue } from "@/app/lib/serverLock";
import { SetupGuide, type Guide } from "./SetupGuides";
import { serviceName, shownKeys, adminAtHref, type KeyGroup } from "./adminLayout";
import { keyInstalled } from "@/app/lib/plugins/installed";
import { paymentSwitchWarning } from "@/app/lib/paymentSwitch";
import { DERIVED_IDS } from "@/app/lib/derivedIds";
import { FACES } from "@/app/lib/boardFaces";
import { PasteLine } from "@/app/components/SetupStepGuide";
import { CAPTION_LANGUAGES } from "@/app/lib/captionLanguages.generated.mjs";

type FoundId = { key: string; ok: boolean; id?: string; why?: string };
/** What a save found of the platform ids behind it, in words for the note. */
function foundWords(found: FoundId[] | undefined): string {
  return (found ?? []).map((f) => (f.ok ? ` Its id ${f.id} was found and saved.` : ` Its id was not found: ${f.why}.`)).join("");
}

type KeyView = InstanceView["keys"][number];
type Render = InstanceView["render"];

function shown(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "boolean") return v ? "on" : "off";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "(empty list)";
  return String(v);
}

/** Whether a row's value is empty everywhere it is read. */
function emptyEverywhere(k: KeyView): boolean {
  return k.packages.every((p) => p.display === null || p.display === undefined || p.display === "" || (Array.isArray(p.display) && p.display.length === 0));
}

/** Remove a setting's saved value (back to the default, or to what the server's environment sets).
 *  Clearing a payment switch that is on can switch the provider off: the same confirm as the switch. */
async function clearSaved(k: KeyView, label: string, note: (m: string) => void, done: () => void, confirm?: number): Promise<void> {
  try {
    const res = await postJson(`/api/admin/instance/${encodeURIComponent(k.key)}${confirm === undefined ? "" : `?confirm=${confirm}`}`, undefined, "DELETE");
    const j = (await res.json().catch(() => ({}))) as { error?: string; needConfirm?: boolean; provider?: "stripe" | "paypal"; count?: number };
    if (res.status === 409 && j.needConfirm && j.provider && typeof j.count === "number") {
      if (!window.confirm(paymentSwitchWarning(j.provider, j.count))) { note(`${label}: left as it is.`); return; }
      return clearSaved(k, label, note, done, j.count);
    }
    note(res.ok ? `${label}: saved value removed.` : `${label}: ${j.error ?? "not removed"}`);
    if (res.ok) done();
  } catch { note(`${label}: not removed (network)`); }
}

/** A locked row's one control, only while a saved value sits under the lock (review A3): the day
 *  the server line goes, that saved value would take over without a word — the owner's Patreon
 *  token went wrong that way. One button; the row says nothing else. */
function ClearUnderLock({ k, note, onChanged }: { k: KeyView; note: (m: string) => void; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const label = rowLabel(k);
  const go = async () => {
    setBusy(true);
    try { await clearSaved(k, label, note, () => { onChanged(); window.dispatchEvent(new CustomEvent("bb:instance-changed", { detail: k.key })); }); }
    finally { setBusy(false); }
  };
  return <button type="button" className={btn} disabled={busy} onClick={() => void go()} aria-label={`Clear saved ${label}`} data-clear-under-lock>Clear saved</button>;
}

/** A host-applied setting after a save, as a word (rule 5): applying until the host's render
 *  answers, then applied. While applying it asks for the view again every few seconds, for at most
 *  two minutes. A failed render is a sentence (HostApplyFailed): something needs doing. */
function HostApplyState({ k, render, onChanged }: { k: KeyView; render: Render; onChanged: () => void }) {
  const st = hostApplyState(k, render);
  const reload = useRef(onChanged);
  useEffect(() => { reload.current = onChanged; }, [onChanged]);
  useEffect(() => {
    if (st.state !== "applying") return;
    let n = 0;
    const t = setInterval(() => { n += 1; if (n > 40) clearInterval(t); else reload.current(); }, 3_000);
    return () => clearInterval(t);
  }, [st.state]);
  if (st.state === "applying") return <span role="status" data-host-apply="applying"><StateLabel tone="warn">Applying…</StateLabel></span>;
  if (st.state === "applied") return <span data-host-apply="applied" title={`Applied by the server ${ago(st.at)}`}><StateLabel tone="good">Applied</StateLabel></span>;
  return null;
}
function HostApplyFailed({ k, render }: { k: KeyView; render: Render }) {
  const st = hostApplyState(k, render);
  if (st.state !== "failed") return null;
  return <p className="mt-1 text-xs text-red-300 break-words" data-host-apply="failed">The server could not apply it: {st.message || "no reason given"}</p>;
}

/** Choices a plain text setting is picked from rather than typed (the time zone is a name the
 *  site must know). Read in the browser, which has the same list the server checks against. */
function choicesFor(key: string): string[] | null {
  if (key !== "site.timeZone") return null;
  try { return Intl.supportedValuesOf("timeZone"); } catch { return null; }
}

/** A list of things switched OFF, shown as one switch per thing (on = offered): the words for each. */
const OFF_LISTS: Record<string, Record<string, string>> = {
  "player.embedsOff": { native: "The site's own player", streamplace: "Streamplace", youtube: "YouTube", twitch: "Twitch", kick: "Kick" },
  // Each board by the name Home shows it under.
  "leaderboard.hidden": Object.fromEntries(FACES.map((f) => [f.id, f.label])),
};

/** Each subtitle language by its own name. */
const LANGUAGE_WORDS: Record<string, string> = Object.fromEntries(CAPTION_LANGUAGES.MENU.map((l) => [l.code, l.own]));

/** A list of things switched ON, shown as one switch per thing (on = in the list): the words for each,
 *  and the setting whose value is never one of them (its switch shown off and disabled). */
const ON_LISTS: Record<string, { words: Record<string, string>; except?: string }> = {
  "captions.translateLanguages": { words: LANGUAGE_WORDS, except: "captions.spokenLanguage" },
};

/** Plain words for a choice's stored values, where the value itself reads as jargon. */
/** Whose own name color a platform's chat lines show (the Chat page's Name colors card). */
const OWN_NAME_COLOR_WORDS: Record<string, string> = { everyone: "Everyone", subs: "Subs and members", nobody: "Nobody" };

const VALUE_WORDS: Record<string, Record<string, string>> = {
  "matrix.registration": { open: "Yes", closed: "No" },
  "captions.spokenLanguage": LANGUAGE_WORDS,
  ...Object.fromEntries(["twitch", "kick", "youtube", "streamplace"].map((p) => [`chat.ownNameColor.${p}`, OWN_NAME_COLOR_WORDS])),
};

/** Copies the link to a card or a setting (`/admin?at=<id>`): it opens exactly there, after a
 *  reload, in a new tab, and after the card moves. The link carries the id alone, never a value. */
function CopyLink({ at, label }: { at: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" data-copy-link={at} aria-label={`Copy the link to ${label}`}
      className="inline-flex min-h-6 shrink-0 items-center px-1 text-2xs text-muted hover:text-secondary outline-none focus-visible:ring-1 focus-visible:ring-edge-bright rounded"
      onClick={() => {
        navigator.clipboard?.writeText(`${window.location.origin}${adminAtHref(at)}`).then(() => {
          setDone(true);
          window.setTimeout(() => setDone(false), 1500);
        }).catch(() => {});
      }}>
      {done ? "Copied" : "Copy link"}
      <span role="status" className="sr-only">{done ? "Link copied" : ""}</span>
    </button>
  );
}

/** Hands a card's rows to the card: each box's "changed" and its save, for the card's one Save. */
type CardLink = { dirty: (key: string, on: boolean) => void; savers: Map<string, () => Promise<void>> };

/** One setting (the panels redesign's row rules, app/components/SettingRows.tsx): a switch, a choice
 *  or a number on one line; text to type or paste with its name above a box sized to it; a box's
 *  change waits for the card's Save, a switch applies at once. Its name and its control, a state
 *  word, and a sentence only when something is wrong — no hint, no "?" (task 101). Locked rows are
 *  not drawn here: the card lists them (LockedList). */
function KeyRow({ k, onChanged, note, bundle, render, link, titleOf, managedSaid = false, except }: {
  k: KeyView; onChanged: () => void; note: (m: string) => void; bundle: boolean; render: Render; link: CardLink;
  /** An ON_LISTS row: the item its `except` setting holds now (never on). */
  except?: string;
  /** The card already says its rows are managed outside Black Branch (said once, rule 7). */
  managedSaid?: boolean;
  /** This row is its card (named as the card is): drawn as the card's title. */
  titleOf?: { group: KeyGroup };
}) {
  // A plain setting starts from its value; a credential and a list's "add" box start empty.
  const start = k.secret || k.kind === "list" ? "" : draftOf(k);
  const [draft, setDraft] = useState(start);
  // A new value (a save, a reload) resets the draft here, in place: the row is keyed on its key
  // alone, so it is not remounted and a keyboard user keeps focus on what they just used.
  const [startSeen, setStartSeen] = useState(start);
  if (start !== startSeen) { setStartSeen(start); setDraft(start); }
  const [busy, setBusy] = useState(false);
  const label = rowLabel(k);
  const boxId = useId();
  // A setting the host applies, on a homeserver the bundle does not run: nothing here reaches it.
  const managedOutside = k.hostApplied && !bundle;
  // A platform id the site finds from its channel: shown, never typed.
  const derived = DERIVED_IDS[k.key];
  const editable = k.tier !== "install" && !managedOutside && !derived && !lockedByServer(k) && !k.notYet;
  const choices = k.kind === "string" ? choicesFor(k.key) : null;
  const list = k.kind === "list" ? currentList(k) : [];
  const offWords = OFF_LISTS[k.key];
  // One switch per item: an OFF list's item is on while it is NOT in the list, an ON list's while it is.
  const itemWords = offWords ?? ON_LISTS[k.key]?.words;
  const isBox = editable && k.kind !== "bool" && !itemWords;

  // A switch (bool kind) saves the moment it is flipped — the one-control standard's Toggle, not
  // a text box asking for "true". Its state is what the service that ACTS on it resolves: the
  // website where it reads the switch, else the first service that does (a module switch is the
  // chat service's). A switch no service reads would have no state to show.
  const switchView = k.packages.find((p) => p.package === "web") ?? k.packages[0];
  // The saved state: a service reports a restart-applied switch as what it
  // RUNS, so its report alone would show the old state right after a flip. A switch renamed for
  // what On does (ON_NAMES) shows the opposite of what it stores.
  const switchOn = switchShownOn(k.key, k.kind === "bool" ? desiredSwitch(k) : switchView?.display === true);

  // A saved or cleared key, told to the rest of this page: a live setting something on screen
  // already read (the streamer-highlight switch, useSpotlightSwitch) re-reads it without a reload.
  const announce = () => { window.dispatchEvent(new CustomEvent("bb:instance-changed", { detail: k.key })); };
  async function put(value: unknown, done: string, confirm?: number): Promise<boolean> {
    setBusy(true);
    try {
      const res = await postJson(`/api/admin/instance/${encodeURIComponent(k.key)}`, { value, ...(confirm === undefined ? {} : { confirm }) }, "PUT");
      const j = (await res.json().catch(() => ({}))) as { error?: string; found?: FoundId[]; needConfirm?: boolean; provider?: "stripe" | "paypal"; count?: number };
      if (res.ok) { note(`${label}: ${done}${foundWords(j.found)}`); onChanged(); announce(); return true; }
      // Switching a payment provider off while it has subscribers: ask with the count, then send
      // the count that was shown (the server asks again if it moved).
      if (res.status === 409 && j.needConfirm && j.provider && typeof j.count === "number") {
        setBusy(false);
        if (!window.confirm(paymentSwitchWarning(j.provider, j.count))) { note(`${label}: left on.`); return false; }
        return put(value, done, j.count);
      }
      note(`${label}: ${j.error ?? "not saved"}`);
    } catch { note(`${label}: not saved (network)`); }
    finally { setBusy(false); }
    return false;
  }
  const flip = () => { if (!busy) void put(storedForShown(k.key, !switchOn), `${!switchOn ? "on" : "off"}.`); };

  // The card's Save calls this for each row that changed.
  async function save(): Promise<void> {
    const raw = draft.trim();
    if (!raw) return;
    // A list saves the WHOLE list — the items already there plus what was typed.
    if (k.kind === "list") { if (await put(listAdd(list, raw), "added.")) setDraft(""); return; }
    if (raw === start) return;
    if (await put(raw, "saved.") && k.secret) setDraft("");
  }
  const remove = (item: string) => void put(listRemove(list, item), `${item} removed.`);
  const flipItem = (item: string) => {
    const has = list.includes(item);
    const nowOn = offWords ? has : !has;
    void put(has ? list.filter((x) => x !== item) : [...list, item], `${itemWords?.[item] ?? item} ${nowOn ? "on" : "off"}.`);
  };
  async function clear(): Promise<void> {
    setBusy(true);
    try { await clearSaved(k, label, note, () => { onChanged(); announce(); }); } finally { setBusy(false); }
  }
  async function find() {
    setBusy(true);
    try {
      const res = await postJson(`/api/admin/instance/${encodeURIComponent(k.key)}/find`);
      const j = (await res.json().catch(() => ({}))) as { error?: string; found?: FoundId[] };
      const f = j.found?.[0];
      note(`${label}: ${!res.ok ? j.error ?? "not found" : f?.ok ? `found ${f.id}${f.id === String(k.packages[0]?.display ?? "") ? " (unchanged)" : ", saved"}.` : `not found: ${f?.why ?? "no answer"}.`}`);
      if (res.ok && f?.ok) onChanged();
    } catch { note(`${label}: not found (network)`); }
    finally { setBusy(false); }
  }
  async function test() {
    setBusy(true);
    try {
      const res = await postJson(`/api/admin/instance/${encodeURIComponent(k.key)}/test`);
      const j = (await res.json().catch(() => ({}))) as { results?: { package: string; ok: boolean; detail: string }[]; error?: string };
      if (res.ok && j.results) note(`${label}: ${j.results.map((r) => `${serviceName(r.package)} ${r.ok ? "✓" : "✗"} ${r.detail}`).join(" · ")}`);
      else note(`${label}: ${j.error ?? "test failed"}`);
      onChanged();
    } catch { note(`${label}: test failed (network)`); }
    finally { setBusy(false); }
  }

  const webView = k.packages.find((p) => p.package === "web") ?? k.packages[0];
  // A service still running the old value of this setting (the card's banner says which).
  const pendingHere = pendingRestarts([k]).length > 0;
  const changed = k.secret || k.kind === "list" ? !!draft.trim() : !!draft.trim() && draft.trim() !== start;

  // The card counts this row's change and calls its save (rule 3: one Save per card).
  const { dirty, savers } = link;
  useEffect(() => { if (isBox) dirty(k.key, changed); }, [dirty, k.key, isBox, changed]);
  useEffect(() => () => dirty(k.key, false), [dirty, k.key]);
  useEffect(() => { if (isBox) savers.set(k.key, save); return () => { savers.delete(k.key); }; });

  const layout = isBox && !(k.kind === "number" || k.kind === "enum" || choices) ? "stack" : "line";
  const ownCard = titleOf?.group;
  // A credential's last check, as a word (rule 5): the note says the detail when it is pressed.
  const checked = k.secret && k.tests.length > 0 ? (k.tests.every((t) => t.ok) ? "good" : "bad") : null;

  // The state, as a word beside the control (rule 5).
  const state = (
    <>
      {editable && k.hostApplied && <HostApplyState k={k} render={render} onChanged={onChanged} />}
      {pendingHere && <StateLabel tone="warn">Waiting for a restart</StateLabel>}
      {k.notYet && <StateLabel><span data-not-yet>Can&apos;t change yet</span></StateLabel>}
      {managedOutside && !managedSaid && <StateLabel><span data-managed-outside>Managed outside Black Branch</span></StateLabel>}
      {checked && <StateLabel tone={checked}><span data-last-check={checked}>{checked === "good" ? "Check passed" : "Check failed"}</span></StateLabel>}
      {k.disagree && !pendingHere && !k.hostApplied && <StateLabel tone="warn"><span data-disagree>Not the same everywhere</span></StateLabel>}
    </>
  );

  let control: ReactNode = null;
  if (editable && k.kind === "bool") {
    control = (
      <>
        {/* Not disabled while saving: a control that is disabled under focus drops it. */}
        <Toggle on={switchOn} onToggle={flip} disabled={!switchView?.known} label={label} />
        <span className="w-6 text-xs text-secondary">{switchOn ? "On" : "Off"}</span>
      </>
    );
  } else if (derived) {
    control = (
      <>
        <span className="min-w-0 break-all text-xs text-body" data-locked-value>{emptyEverywhere(k) ? "not found yet" : shown(webView?.display)}</span>
        <button type="button" className={btn} disabled={busy} onClick={() => void find()} data-find-id>Find again</button>
      </>
    );
  } else if (isBox) {
    const width = boxWidthFor(k, start);
    control = (
      <>
        {k.kind === "list" && (
          <ul className="flex basis-full flex-wrap items-center gap-1.5" aria-label={`${label} now`}>
            {list.length === 0 && <li className="text-xs text-muted">None yet.</li>}
            {list.map((item) => (
              <li key={item} className={`${chip} min-w-0 max-w-full text-body`}>
                <span className="min-w-0 font-mono break-all">{item}</span>
                <button type="button" className="text-muted hover:text-body disabled:opacity-40" disabled={busy} onClick={() => remove(item)} aria-label={`Remove ${item}`}>×</button>
              </li>
            ))}
          </ul>
        )}
        {k.kind === "enum" || choices ? (
          <select id={boxId} className={`${FIELD} min-w-0 max-w-full px-2 text-xs`} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={label}>
            {start === "" && <option value="">not set, choose…</option>}
            {(choices ?? k.values ?? []).map((v) => <option key={v} value={v}>{VALUE_WORDS[k.key]?.[v] ?? v}</option>)}
          </select>
        ) : (
          <input
            id={boxId}
            className={boxClass(width)}
            // Never filled from a saved password (SECRET_BOX); a plain box is never autofilled
            // either. The name is the setting's, so no two inputs share one.
            {...(k.secret ? SECRET_BOX : { type: "text", autoComplete: "off", spellCheck: false, "data-1p-ignore": "", "data-lpignore": "true", "data-bwignore": "true", "data-form-type": "other" })}
            inputMode={k.kind === "number" ? "decimal" : undefined}
            name={`setting-${k.key}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={k.secret ? (k.stored ? shown(k.stored.display) : "") : (k.kind === "list" ? "Add" : k.kind === "number" && k.defaultValue !== null && k.defaultValue !== undefined ? String(k.defaultValue) : "")}
            aria-label={k.kind === "list" ? `Add to ${label}` : k.secret ? `New value for ${label}` : undefined}
          />
        )}
        {k.testable && <button type="button" className={btn} disabled={busy} onClick={test} aria-label={`Check ${label}`}>Check</button>}
      </>
    );
  }
  // Back to the default: a saved value can be removed (the box alone cannot save "nothing").
  const clearBtn = k.stored && editable && !derived
    ? <button type="button" className={btn} disabled={busy} onClick={() => void clear()} aria-label={`Clear saved ${label}`} data-clear-saved>Clear</button>
    : null;

  return (
    <li className={ownCard ? "pb-1.5" : "border-t border-edge py-1.5 first:border-t-0"} data-key={k.key}>
      <SettingRow layout={layout} name={label} title={!!ownCard} labelFor={isBox ? boxId : undefined}
        control={<>{control}{clearBtn}{state}</>}>
        {k.paste && <div className="mt-1.5" data-paste><PasteLine label={k.paste.label} value={k.paste.value} copy /></div>}
        {editable && itemWords && (
          <ul className="mt-1 space-y-1.5" aria-label={label} {...(offWords ? { "data-off-list": "" } : { "data-on-list": "" })}>
            {(k.values ?? Object.keys(itemWords)).map((item) => {
              const excepted = !offWords && item === except;
              const itemOn = offWords ? !list.includes(item) : list.includes(item) && !excepted;
              // An OFF list's last one on stays on (switched off, the page that reads it ignores the
              // list): its switch is disabled. So is an ON list's item its other setting holds.
              const last = !!offWords && itemOn && (k.values ?? []).every((v) => v === item || list.includes(v));
              return (
                <li key={item} className="flex items-center gap-2 text-xs text-body" data-item={item}>
                  <Toggle on={itemOn} onToggle={() => flipItem(item)} disabled={busy || last || excepted} label={itemWords[item] ?? item} />
                  <span>{itemWords[item] ?? item}</span>
                </li>
              );
            })}
          </ul>
        )}
        {/* Sentences only for what is wrong (rule 5): each one means something needs doing. */}
        {editable && k.hostApplied && <HostApplyFailed k={k} render={render} />}
        {k.stored?.error && <p className="mt-1 text-xs text-red-300" data-unreadable>The saved value can&apos;t be read. Save it again.</p>}
      </SettingRow>
    </li>
  );
}

function PendingRestart({ pending, canRestart, note }: { pending: ReturnType<typeof pendingRestarts>; canRestart: boolean; note: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  async function restart(service: string) {
    setBusy(true);
    try {
      const res = await postJson("/api/admin/restart", { service });
      const j = (await res.json().catch(() => ({}))) as { error?: string };
      note(res.ok ? `Asked the server to restart the ${serviceName(service)}. The settings apply once it is back.` : `Restart: ${j.error ?? "not asked"}`);
    } catch { note("Restart: not asked (network)"); }
    finally { setBusy(false); }
  }
  // A state word and the button, never a server instruction (task 101): where the host cannot be
  // asked, the label alone says a restart is due.
  return (
    <div role="status" className="mt-2 flex flex-wrap items-center gap-2" data-pending-restart>
      <StateLabel tone="warn">Waiting for a restart</StateLabel>
      {canRestart && pending.map((p) => (
        <button key={p.service} type="button" className={btn} disabled={busy} onClick={() => void restart(p.service)}>Restart the {serviceName(p.service)}</button>
      ))}
    </div>
  );
}

/** One card: its switches (they apply at once), the setup steps of the connection it holds, its
 *  boxes under one Save, then its locked settings as a list (the panels redesign's rules 3, 4, 6). */
function KeyCard({ g, keys, view, guides, onChanged, note, extra }: {
  g: KeyGroup; keys: KeyView[]; view: InstanceView; guides: readonly Guide[]; onChanged: () => void; note: (m: string) => void;
  extra?: ReactNode;
}) {
  // An older server that does not say: treat it as a bundle, the way it behaved before.
  const bundle = view.bundle !== false;
  const [dirtyKeys, setDirtyKeys] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [savers] = useState(() => new Map<string, () => Promise<void>>());
  const dirty = useCallback((key: string, on: boolean) => {
    setDirtyKeys((prev) => {
      if (prev.has(key) === on) return prev;
      const next = new Set(prev);
      if (on) next.add(key); else next.delete(key);
      return next;
    });
  }, []);
  const link = useMemo<CardLink>(() => ({ dirty, savers }), [dirty, savers]);
  // An install value, a read-only card, or a value the server's own environment sets (serverLock.ts).
  const locked = (k: KeyView) => k.tier === "install" || !!g.readOnly || lockedByServer(k);
  const instant = (k: KeyView) => !locked(k) && !(k.hostApplied && !bundle) && !DERIVED_IDS[k.key] && (k.kind === "bool" || !!OFF_LISTS[k.key] || !!ON_LISTS[k.key]);
  // A row named as its card is (a feature's own switch, a card of one row): it is the card's title.
  const titleKey = keys.find((k) => !locked(k) && rowLabel(k).toLowerCase() === g.title.toLowerCase() && (instant(k) || keys.length === 1)) ?? null;
  const switches = keys.filter(instant).sort((a, b) => (a === titleKey ? -1 : b === titleKey ? 1 : 0));
  const rest = keys.filter((k) => !locked(k) && !instant(k));
  const lockedKeys = keys.filter(locked);
  // A box row registers a save; a "Find again" or managed row has none.
  const hasBoxes = rest.some((k) => k.tier !== "install" && !(k.hostApplied && !bundle) && !DERIVED_IDS[k.key] && !k.notYet);
  // Two or more rows the bundle does not reach: the card says so once instead of each row.
  const managedSaid = keys.filter((k) => !locked(k) && k.hostApplied && !bundle).length > 1;

  async function saveAll() {
    if (busy) return;
    setBusy(true);
    try {
      for (const k of rest) if (dirtyKeys.has(k.key)) await savers.get(k.key)?.();
    } finally { setBusy(false); }
  }
  // An ON list's item another row of this card holds (the spoken language, never translated into).
  const exceptOf = (k: KeyView) => {
    const other = keys.find((x) => x.key === ON_LISTS[k.key]?.except);
    return other ? draftOf(other) : undefined;
  };
  const row = (k: KeyView) => <KeyRow key={k.key} k={k} onChanged={onChanged} note={note} bundle={bundle} render={view.render ?? null} link={link} managedSaid={managedSaid} except={exceptOf(k)}
    titleOf={k === titleKey ? { group: g } : undefined} />;

  // A card's head is the same at every width: its title and its Copy link, even where the title
  // repeats the place the phone's picker names. Hiding the title left the link alone in an empty
  // band, and hiding the band took the link away on a phone (task 103): one shape, no special case.
  const head = <div className="flex items-center gap-0.5"><h2 className={h2}>{g.title}</h2><span className="ml-auto"><CopyLink at={g.id} label={g.title} /></span></div>;
  const pend = g.readOnly ? [] : pendingRestarts(keys);
  const body = (
    <>
      {g.folded && <div className="mt-1 flex items-center justify-end gap-0.5"><CopyLink at={g.id} label={g.title} /></div>}
      {managedSaid && (
        <p className="mt-1 flex flex-wrap items-center gap-2" data-managed-outside-card>
          <StateLabel>Managed outside Black Branch</StateLabel>
        </p>
      )}
      {pend.length > 0 && <PendingRestart pending={pend} canRestart={view.canRestart === true} note={note} />}
      {(switches.length > 0 || rest.length > 0 || guides.length > 0) && (
        // A form (not a div) so Enter in any box saves the card, and password managers see a real
        // form — but it never posts natively: onSubmit always prevents it and goes through saveAll().
        <form className={titleKey ? "" : "mt-2"} onSubmit={(ev) => { ev.preventDefault(); void saveAll(); }}>
          {switches.length > 0 && <ul>{switches.map(row)}</ul>}
          {guides.map((gd) => <SetupGuide key={gd.list} guide={gd} keys={view.keys} inCard />)}
          {rest.length > 0 && <ul className={switches.length || guides.length ? "mt-2 border-t border-edge pt-1" : ""}>{rest.map(row)}</ul>}
          {hasBoxes && <CardSave changes={dirtyKeys.size} busy={busy} what={g.title} />}
        </form>
      )}
      {lockedKeys.length > 0 && (
        <LockedList items={lockedKeys.map((k) => {
          // Set by a server's environment: the value in force there (lockedValue), never a saved
          // value under the lock (review A4). An install value reads as the website has it.
          const server = lockedByServer(k);
          const v = server ? lockedValue(k) : (k.packages.find((p) => p.package === "web") ?? k.packages[0])?.display;
          const unset = server ? v === null || v === "" : emptyEverywhere(k);
          return {
            key: k.key, name: rowLabel(k), unset,
            value: k.kind === "bool" ? (switchShownOn(k.key, server ? v === true : desiredSwitch(k)) ? "On" : "Off") : unset ? "Not set" : shown(v),
            extra: server ? (
              <>
                {k.disagree && <StateLabel tone="warn"><span data-disagree>Not the same everywhere</span></StateLabel>}
                {/* Only when the saved value is in force NOWHERE (second review, item 3): a service
                    that does not take the key from its environment still runs on the saved value. */}
                {k.stored && !g.readOnly && k.packages.every((p) => p.envOverrides) && <ClearUnderLock k={k} note={note} onChanged={onChanged} />}
              </>
            ) : undefined,
          };
        })} />
      )}
      {extra}
    </>
  );
  return g.folded ? (
    <Card as="details" title={g.title} aria-label={g.title} data-folded-card data-card={g.id}>{body}</Card>
  ) : (
    <Card aria-label={g.title} data-card={g.id}>{titleKey ? null : head}{body}</Card>
  );
}

/** The given groups of keys, one card each, from an already-loaded view. `guides`: setup guides to
 *  place inside the card holding their switch (rule 6); one with no such card is the caller's. */
export default function KeyCards({ view, groups, onChanged, note, guides = [], guideHome, extras }: {
  view: InstanceView; groups: readonly KeyGroup[]; onChanged: () => void; note: (m: string) => void;
  guides?: readonly Guide[];
  /** Something a card shows under its rows that is not a setting (a live figure), by card id. */
  extras?: Readonly<Record<string, ReactNode>>;
  /** The card each guide goes in, judged against every card of the place (keyRowText guideCard);
   *  without it, against these groups. */
  guideHome?: (list: string) => string | null;
}) {
  return (
    <>
      {groups.map((g) => {
        const keys = shownKeys(g, view.keys, keyInstalled);
        if (!keys.length) return null;
        const mine = guides.filter((gd) => gd.page && (guideHome ? guideHome(gd.list) : guideCard(gd.list, gd.page, groups)?.id) === g.id);
        return <KeyCard key={g.id} g={g} keys={keys} view={view} guides={mine} onChanged={onChanged} note={note} extra={extras?.[g.id]} />;
      })}
    </>
  );
}
