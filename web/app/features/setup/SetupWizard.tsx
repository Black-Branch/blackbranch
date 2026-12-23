"use client";

// The setup pages: first admin → recovery sheet → your site → points → modules → each module's own
// page → community → finish. The server decides which page this browser is on (setupView) and
// checks every value again; this file only draws the page and posts it. Controls follow
// docs/DESIGN-STANDARD.md (24px, FIELD, Toggle).

import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FIELD, Toggle } from "@/app/components/SettingsControls";
import { LockMark } from "@/app/components/SettingRows";
import { Card, Inset, Notice, Tile } from "@/app/components/chrome";
import { deviceIdForSignIn } from "@/app/lib/deviceId";
import type { SetupView } from "@/app/lib/setup/setupServer";
import type { FormField } from "@/app/lib/setup/setupValidate";
import type { SetupPage, SetupStepView } from "@/app/lib/setup/setupPages";
import { previousStep } from "@/app/lib/setup/setupFlow";
import { formatProblem, docsUrl, SETUP_DOCS } from "@/app/lib/setup/setupExtras";
import SetupStepGuide, { GuideLink } from "@/app/components/SetupStepGuide";
import { PRODUCT_MARK } from "@/app/lib/siteIcons";
import { STARTING_CHANNELS, type SetupChannel } from "@/app/lib/community/setupChannels";

// The buttons' backgrounds are OPAQUE: in a browser theme that makes pages see-through (Zen's
// transparent theme) a translucent surface left Back, Skip and Continue invisible.
const btn = "h-6 shrink-0 px-2.5 rounded-md border border-edge-strong bg-raised hover:bg-control text-xs font-medium text-body transition-colors outline-none focus-visible:ring-1 focus-visible:ring-edge-bright disabled:opacity-40";
const primary = "h-6 shrink-0 px-3 rounded-md border border-strong bg-strong text-on-accent text-xs font-semibold outline-none focus-visible:ring-2 focus-visible:ring-edge-bright disabled:opacity-40";
const input = `${FIELD} w-full min-w-0 px-2 text-xs placeholder:text-muted disabled:opacity-60`;
const label = "block text-xs font-medium text-body";
const hint = "text-2xs text-muted";

const TITLES: Record<string, string> = {
  admin: "Your account", recovery: "Recovery sheet", site: "Your site", points: "Points",
  modules: "Modules", community: "Community", finish: "Finish",
};
const titleOf = (step: string) => TITLES[step] ?? (step.startsWith("core:") ? "Platforms and services" : "Module setup");

type Json = Record<string, unknown>;

/** fetch + JSON, with the server's error words on a refusal (a 4xx is a failure here). */
async function call(path: string, body?: unknown): Promise<{ ok: boolean; status: number; json: Json }> {
  try {
    const res = await fetch(path, body === undefined ? { cache: "no-store" } : {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const json = ((await res.json().catch(() => ({}))) ?? {}) as Json;
    return { ok: res.ok, status: res.status, json };
  } catch {
    return { ok: false, status: 0, json: { error: "the site did not answer — try again in a moment" } };
  }
}
// An answer's own words, else a plain sentence: never raw data (task 101, third review item 2).
const errorOf = (j: Json, fallback = "That didn't work. Try again.") => (typeof j.error === "string" && j.error.trim() && !/[{}]/.test(j.error) ? j.error : fallback);

async function startSignIn(loginHint: string | null): Promise<string | null> {
  const deviceId = await deviceIdForSignIn();
  const r = await call("/api/auth/mas-initiate", { deviceId, ...(loginHint ? { loginHint } : {}) });
  if (r.ok && typeof r.json.authorizationUrl === "string") { window.location.href = r.json.authorizationUrl; return null; }
  return r.status === 503 ? "sign-in is not available right now: the site cannot reach its homeserver" : errorOf(r.json, "sign-in did not start");
}

function Shell({ siteName, children, step }: { siteName: string; children: React.ReactNode; step?: { n: number; of: number; title: string } }) {
  return (
    // html/body never scroll (layout.tsx): the page is its own scroll box, as /about is.
    <div className="h-dvh overflow-y-auto bg-canvas px-4 py-8">
      <div className="mx-auto w-full max-w-xl space-y-4">
        <header className="space-y-3">
          <div className="flex items-center gap-3">
            <img src={PRODUCT_MARK} alt="Black Branch" width={32} height={32} className="size-8 shrink-0" />
            <div className="min-w-0">
              <p className={hint}>Setting up</p>
              <h1 className="text-lg font-semibold text-heading break-words">{siteName}</h1>
            </div>
          </div>
          {step && (
            <div className="space-y-1.5">
              <p className="text-xs text-secondary">Step {step.n} of {step.of} · <span className="text-body font-medium">{step.title}</span>
                {" · "}<a href={docsUrl(SETUP_DOCS)} target="_blank" rel="noopener noreferrer" className="text-body-dim underline hover:text-strong" data-setup-docs>Help with setup</a></p>
              <div className="h-1 rounded-full bg-surface-2" aria-hidden>
                <div className="h-1 rounded-full bg-strong" style={{ width: `${Math.round((step.n / step.of) * 100)}%` }} />
              </div>
            </div>
          )}
        </header>
        {children}
      </div>
    </div>
  );
}

function Problem({ text }: { text: string | null }) {
  return text ? <p role="alert" className="text-xs text-red-400">{text}</p> : null;
}

// ── before the wizard ───────────────────────────────────────────────────────────────────────

function NotYou({ adminExists }: { adminExists: boolean }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Card title="This site is being set up">
      <div className="space-y-3">
        <p className="text-sm text-secondary">Come back soon — it opens once its owner has finished setting it up.</p>
        {adminExists ? (
          <div className="space-y-2 border-t border-edge pt-3">
            <p className={hint}>Are you the owner? Sign in to carry on where you left off.</p>
            <button className={btn} disabled={busy} onClick={async () => { setBusy(true); setErr(await startSignIn(null)); setBusy(false); }}>Sign in</button>
            <Problem text={err} />
          </div>
        ) : (
          <p className={`${hint} border-t border-edge pt-3`}>Owner: open the setup link the installer printed. On the server, <code className="text-body">sudo blackbranch setup-link</code> prints it again.</p>
        )}
      </div>
    </Card>
  );
}

function FirstAdmin({ token, serverName, domain }: { token: string; serverName: string; domain: string }) {
  const [name, setName] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [made, setMade] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pw !== pw2) { setErr("the two passwords differ"); return; }
    setBusy(true); setErr(null);
    const r = await call("/api/setup/admin", { token, username: name, password: pw });
    if (!r.ok) { setErr(errorOf(r.json)); setBusy(false); return; }
    const id = String(r.json.matrixId);
    setMade(id);
    setErr(await startSignIn(id));
    setBusy(false);
  };
  if (made) {
    return (
      <Card title={`Account made: ${made}`}>
        <div className="space-y-3">
          <p className="text-sm text-secondary">Taking you to sign in with it — the setup carries on right after.</p>
          <Problem text={err} />
          {err && <button className={btn} onClick={async () => setErr(await startSignIn(made))}>Sign in</button>}
        </div>
      </Card>
    );
  }
  return (
    <Card as="form" onSubmit={submit} title="Make your admin account">
      <div className="space-y-3">
        <p className="text-sm text-secondary">This is the account you run the site with: it owns the community and opens the Admin Panel.</p>
        <div className="space-y-1">
          <label className={label} htmlFor="bb-user">User name</label>
          <input id="bb-user" className={input} autoComplete="username" value={name} onChange={(e) => setName(e.target.value.toLowerCase())} required maxLength={64} />
          <p className={hint}>Your account will be <span className="text-body">@{name || "name"}:{serverName}</span>.</p>
        </div>
        <div className="space-y-1">
          <label className={label} htmlFor="bb-pw">Password</label>
          <input id="bb-pw" className={input} type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required minLength={8} />
          <label className={label} htmlFor="bb-pw2">Password again</label>
          <input id="bb-pw2" className={input} type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required minLength={8} />
          <p className={hint}>A long one: the account server refuses passwords that are easy to guess.</p>
        </div>
        <p className={`${hint} border-t border-edge pt-3`}>
          Good to know: the site&apos;s address (<span className="text-body">{domain}</span>) and the community&apos;s server name (<span className="text-body">{serverName}</span>) are permanent — they can never be changed.
        </p>
        <Problem text={err} />
        <button className={primary} disabled={busy || !name || !pw}>{busy ? "Making the account…" : "Make the account"}</button>
      </div>
    </Card>
  );
}

// ── the wizard's pages ──────────────────────────────────────────────────────────────────────

function Nav({ back, onBack, busy, next = "Continue", disabled }: { back: boolean; onBack: () => void; busy: boolean; next?: string; disabled?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2 pt-1">
      {back ? <button type="button" className={btn} onClick={onBack} disabled={busy}>Back</button> : <span />}
      <button className={primary} disabled={busy || disabled}>{busy ? "Saving…" : next}</button>
    </div>
  );
}

function Recovery({ save }: { save: (data: Json) => Promise<void> }) {
  const [sheet, setSheet] = useState<{ passphrase: string | null; envFile: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void call("/api/setup/recovery").then((r) => {
      if (r.ok) setSheet({ passphrase: (r.json.passphrase as string | null) ?? null, envFile: (r.json.envFile as string | null) ?? null });
      else setErr(errorOf(r.json));
    });
  }, []);
  return (
    <Card as="form" onSubmit={async (e) => { e.preventDefault(); setBusy(true); await save({ saved }); setBusy(false); }} title="Save your recovery sheet">
      <div className="space-y-3">
        <p className="text-sm text-secondary">
          Your backups are locked with this passphrase. Without it a backup cannot be opened — nobody can recover it for you. It is shown here once.
        </p>
        {sheet ? (
          <dl className="space-y-2">
            <div>
              <dt className={hint}>Backup passphrase</dt>
              <dd className="mt-0.5 rounded-md border border-edge bg-surface-2 px-2 py-1.5 font-mono text-xs text-strong break-all select-all">{sheet.passphrase ?? "— not on this install —"}</dd>
            </div>
            <div>
              <dt className={hint}>Every key and password of this install lives on the server in</dt>
              <dd className="mt-0.5 font-mono text-xs text-body break-all">{sheet.envFile ?? ".env, beside the install"}</dd>
            </div>
          </dl>
        ) : !err && <p className={hint}>Loading…</p>}
        <p className={hint}>Write it down or keep it in a password manager, and keep a copy of that file somewhere other than the server.</p>
        <label className="flex items-center gap-2 text-xs text-body">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
          I have saved this
        </label>
        <Problem text={err} />
        <Nav back={false} onBack={() => {}} busy={busy} disabled={!saved} />
      </div>
    </Card>
  );
}

/** Every time zone this browser knows: the time zone field's list (contract 9). Read once. */
let zoneList: string[] | null = null;
function browserZones(): string[] {
  if (!zoneList) { try { zoneList = Intl.supportedValuesOf("timeZone"); } catch { zoneList = []; } }
  return zoneList;
}

/** The browser's own time zone, the field's value while nothing is saved or typed. */
function browserZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; }
}

// Both are the browser's: the server's HTML draws none (empty), the browser's first draw fills them.
const NO_ZONES: string[] = [];
const never = () => () => {};
const useBrowserZones = () => useSyncExternalStore(never, browserZones, () => NO_ZONES);
const useBrowserZone = () => useSyncExternalStore(never, browserZone, () => "");

/** Time zone: a searchable list (free text cannot match the many ways people type one city).
 *  `guess` is the browser's zone, shown while nothing is saved and nothing typed. Typing still
 *  works: the server matches a city name or a lower-case spelling to its zone. */
function TimeZoneInput({ f, value, guessed, onChange }: { f: FormField; value: string; guessed: boolean; onChange: (v: string) => void }) {
  const zones = useBrowserZones();
  return (
    <>
      <input id={`bb-${f.name}`} className={input} value={value} maxLength={f.max} list="bb-time-zones" autoComplete="off" spellCheck={false}
        placeholder="Start typing a city — New York, Berlin…" onChange={(e) => onChange(e.target.value)} />
      <datalist id="bb-time-zones">{zones.map((z) => <option key={z} value={z} />)}</datalist>
      {guessed && <p className="text-2xs text-body">Filled in from this browser — change it if your stream runs on another zone&apos;s clock.</p>}
      {!value && <p className="text-2xs text-body">Empty means UTC: backups and updates then run at the quiet hour in UTC.</p>}
    </>
  );
}

/** The five icon files the site serves (app/lib/setup/setupIcons.ts ICON_FILES) and their sizes. */
const ICON_SIZES = [["icon.png", 512], ["icon-192.png", 192], ["icon-512.png", 512], ["icon-maskable-512.png", 512], ["apple-touch-icon.png", 180]] as const;

/** Draw the picked image into one square PNG: the whole image fitted in (never cropped). A maskable
 *  icon is cut to a circle by phones, so it sits inside the middle 80% on the page's own colour. */
function drawIcon(img: HTMLImageElement, size: number, maskable: boolean): string {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  if (!g) throw new Error("this browser cannot draw images");
  if (maskable) { g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--color-canvas").trim() || "black"; g.fillRect(0, 0, size, size); }
  const box = maskable ? size * 0.8 : size;
  const scale = Math.min(box / img.naturalWidth, box / img.naturalHeight);
  const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
  g.imageSmoothingQuality = "high";
  g.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
  return c.toDataURL("image/png");
}

/** "Your site" → the icon: pick a picture, and the site's icons are made from it (a streamer
 *  has no server path to type). The files go to the server through its request folder; once it has
 *  placed them, Finish applies them with the other details. */
function SiteIcons({ data }: { data: Json }) {
  const icons = (data.icons as { upload: boolean; staged: boolean } | undefined) ?? { upload: false, staged: false };
  const [state, setState] = useState<"idle" | "sending" | "waiting" | "placed" | "unanswered">(icons.staged ? "placed" : "idle");
  const [preview, setPreview] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);
  if (!icons.upload) {
    return <p className={`${hint} border-t border-edge pt-3`}>Site icon: this install cannot take an upload. On the server, put the icon files in <code className="text-body">site-files/</code> and run <code className="text-body">sudo blackbranch set SITE_ICON_SET /site-files</code>.</p>;
  }
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setErr(null); setState("sending");
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      await new Promise<void>((ok, bad) => { img.onload = () => ok(); img.onerror = () => bad(new Error("that file is not a picture this browser can open")); img.src = url; });
      if (img.naturalWidth < 64 || img.naturalHeight < 64) throw new Error("the picture is too small — at least 512 × 512 looks sharp");
      const files = Object.fromEntries(ICON_SIZES.map(([name, size]) => [name, drawIcon(img, size, name.includes("maskable"))]));
      setPreview(files["icon-192.png"] ?? null);
      const r = await call("/api/setup/step", { icons: files });
      if (!r.ok) throw new Error(errorOf(r.json));
      const asked = String(r.json.requestedAt);
      setState("waiting");
      const until = Date.now() + 60_000;
      timer.current = setInterval(async () => {
        const s = await call("/api/setup/step", { iconsAskedAt: asked });
        const st = s.ok ? s.json.state : null;
        if (st === "placed") { clearInterval(timer.current!); setState("placed"); }
        else if (st === "refused") { clearInterval(timer.current!); setErr(`the server did not take the icon: ${String(s.json.message ?? "")}`); setState("idle"); }
        else if (Date.now() > until) { clearInterval(timer.current!); setState("unanswered"); }
      }, 2000);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "That didn't work. Try again."); setState("idle");
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  return (
    <div className="space-y-1 border-t border-edge pt-3">
      <label className={label} htmlFor="bb-site-icon">Site icon <span className="text-muted font-normal"> · optional</span></label>
      <div className="flex items-center gap-2">
        {preview && <img src={preview} alt="" width={32} height={32} className="size-8 shrink-0 rounded-md" />}
        <input id="bb-site-icon" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className="min-w-0 text-xs text-body file:mr-2 file:h-6 file:rounded-md file:border file:border-edge-strong file:bg-raised file:px-2.5 file:text-xs file:text-body"
          disabled={state === "sending" || state === "waiting"} onChange={(e) => void pick(e.target.files?.[0])} />
      </div>
      <p className={hint}>A square picture works best (at least 512 × 512). It becomes the browser tab icon and the icon on a phone&apos;s home screen. Empty: the product&apos;s own icon.</p>
      {state === "sending" && <p className={hint}>Making the icons…</p>}
      {state === "waiting" && <p className={hint}>Handing them to the server…</p>}
      {state === "placed" && <p className="text-xs text-body">✓ Your icon is on the server; it shows once you finish setting up.</p>}
      {state === "unanswered" && <p className="text-xs text-body">The server did not take the icon — this release&apos;s server may not accept uploads yet. You can carry on; on the server, put the icon files in <code>site-files/</code> and run <code>sudo blackbranch set SITE_ICON_SET /site-files</code>.</p>}
      <Problem text={err} />
    </div>
  );
}

function FieldsForm({ title, intro, fields, values, back, onBack, save, footer }: {
  title: string; intro: React.ReactNode; fields: FormField[]; values: Record<string, string>;
  back: boolean; onBack: () => void; save: (data: Json) => Promise<void>; footer?: React.ReactNode;
}) {
  const [v, setV] = useState<Record<string, string>>(values);
  const [busy, setBusy] = useState(false);
  // The time zone: nothing saved and nothing typed → the browser's own (sent as typed when saved).
  const guess = useBrowserZone();
  const [tzTyped, setTzTyped] = useState(false);
  const tzGuessed = !tzTyped && !v.SITE_TIME_ZONE && !!guess;
  const shown = tzGuessed ? { ...v, SITE_TIME_ZONE: guess } : v;
  return (
    <Card as="form" onSubmit={async (e) => { e.preventDefault(); setBusy(true); await save(shown); setBusy(false); }} title={title}>
      <div className="space-y-3">
        <div className="text-sm text-secondary">{intro}</div>
        {fields.map((f) => (
          <div key={f.name} className="space-y-1">
            <label className={label} htmlFor={`bb-${f.name}`}>{f.label}{f.required ? "" : <span className="text-muted font-normal"> · optional</span>}</label>
            {f.name === "SITE_TIME_ZONE"
              ? <TimeZoneInput f={f} value={shown[f.name] ?? ""} guessed={tzGuessed} onChange={(x) => { setTzTyped(true); setV((cur) => ({ ...cur, [f.name]: x })); }} />
              : <input id={`bb-${f.name}`} className={input} value={v[f.name] ?? ""} maxLength={f.max} placeholder={f.placeholder}
                  required={f.required} onChange={(e) => setV({ ...v, [f.name]: e.target.value })} />}
            <p className={hint}>{f.description}</p>
          </div>
        ))}
        {footer}
        <Nav back={back} onBack={onBack} busy={busy} />
      </div>
    </Card>
  );
}

function Modules({ data, back, onBack, save }: { data: Json; back: boolean; onBack: () => void; save: (d: Json) => Promise<void> }) {
  const mods = (data.modules as { id: string; label: string; description: string; on: boolean; hasSetup: boolean }[]) ?? [];
  const elsewhere = (data.elsewhere as string[] | undefined) ?? [];
  const later = (data.later as { id: string; label: string; description: string }[]) ?? [];
  const core = (data.core as { id: string; label: string; description: string; chosen: boolean }[]) ?? [];
  const [on, setOn] = useState<Record<string, boolean>>(Object.fromEntries(mods.map((m) => [m.id, m.on])));
  const [chosen, setChosen] = useState<Record<string, boolean>>(Object.fromEntries(core.map((c) => [c.id, c.chosen])));
  const [donateUrl, setDonateUrl] = useState(typeof data.donateUrl === "string" ? data.donateUrl : "");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Card as="form" onSubmit={async (e) => {
      e.preventDefault(); setErr(null);
      const problem = formatProblem("site.donateUrl", donateUrl);
      if (problem) { setErr(`Donate link: ${problem}`); return; }
      setBusy(true);
      await save({ modules: on, core: core.filter((c) => chosen[c.id]).map((c) => c.id), donateUrl: donateUrl.trim() });
      setBusy(false);
    }} title="Choose what your site runs">
      <div className="space-y-3">
        <p className="text-sm text-secondary">Each part can be switched on or off later in the Admin Panel. A part you switch on gets its own setup page next.</p>
        {mods.length === 0 && <p className={hint}>No optional parts in this release.</p>}
        {mods.map((m) => (
          <Tile key={m.id}>
            <div className="flex items-start gap-3">
              <Toggle on={!!on[m.id]} onToggle={() => setOn({ ...on, [m.id]: !on[m.id] })} label={m.label} />
              <div className="min-w-0">
                <p className="text-xs font-medium text-body">{m.label}</p>
                <p className={hint}>{m.description}</p>
              </div>
            </div>
          </Tile>
        ))}
        {elsewhere.map((t) => <p key={t} className={hint} data-elsewhere>{t}</p>)}
        <Inset>
          <div className="space-y-1">
            <label className={label} htmlFor="bb-donate-url">Donate link <span className="text-muted font-normal"> · optional</span></label>
            <input id="bb-donate-url" className={input} value={donateUrl} maxLength={512} spellCheck={false} autoComplete="off"
              placeholder="https://ko-fi.com/yourname" onChange={(e) => setDonateUrl(e.target.value)} />
            <p className={hint}>No card or PayPal payments here? A link to your Ko-fi, PayPal.me or similar page gives the Donate button and the !dono command somewhere to go. With a payment provider on, they use this site&apos;s own donate page instead.</p>
          </div>
        </Inset>
        {core.length > 0 && (
          <div className="space-y-2 border-t border-edge pt-3">
            <p className="text-xs font-medium text-body">Where you stream, and other services</p>
            <p className={hint}>Each one you tick gets its own short page next, with what to paste where. Untick it to leave it out of setup — the Admin Panel still has it.</p>
            {core.map((c) => (
              <Tile key={c.id}>
                <div className="flex items-start gap-3">
                  <Toggle on={!!chosen[c.id]} onToggle={() => setChosen({ ...chosen, [c.id]: !chosen[c.id] })} label={c.label} />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-body">{c.label}</p>
                    <p className={hint}>{c.description}</p>
                  </div>
                </div>
              </Tile>
            ))}
          </div>
        )}
        {later.length > 0 && (
          <div className="space-y-1 border-t border-edge pt-3">
            <p className="text-xs font-medium text-body">Coming in a later release</p>
            {later.map((c) => <p key={c.id} className={hint}><span className="text-body">{c.label}:</span> {c.description} Until then they are set in the Admin Panel.</p>)}
          </div>
        )}
        <Problem text={err} />
        <Nav back={back} onBack={onBack} busy={busy} />
      </div>
    </Card>
  );
}

/** The payment pages, and the step on each whose fields take the keys that move live money. */
const PAYMENT_KEY_STEP: Record<string, { provider: string; step: string }> = {
  "module:stripe": { provider: "Stripe", step: "keys" },
  "module:paypal": { provider: "PayPal", step: "app" },
};

/** Before the live keys: what a paying viewer can see about the operator. A warning, never a gate —
 *  no checkbox, no "checked" value, nothing saved. The words are the product form
 *  of the docs page "Protect your personal name and home address"; the wizard links no docs
 *  pages, so this does not either. */
function PaymentIdentityWarning({ provider }: { provider: string }) {
  return (
    <Notice tone="warn" data-setup-warning="payment-identity">
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-amber-300">Before you take real money: your name and home address</h3>
        <p className="text-sm text-secondary">
          When a viewer pays you, {provider} can show them the business details on your {provider} account: its public business
          name, support address, phone and email, and the name on their card statement. If you gave the account your legal name
          or your home address as those details, a paying viewer can see them.
        </p>
        <p className="text-sm text-secondary">
          This site cannot change what {provider} prints on receipts, invoices or statements, and the Test buttons on this page
          do not look at any of them.
        </p>
        <p className="text-sm text-secondary">
          So before you paste live keys: in test mode, make one payment of each kind and look at the account&apos;s public
          details, a receipt, an invoice and the statement name as a stranger would. Change anything personal at {provider} to
          accurate details it allows. Then switch to live keys, and check your first real statement line too.
        </p>
      </div>
    </Notice>
  );
}

type Field = SetupStepView["fields"][number];

/** One value on a setup page: its control, what it is, and its own Check — the value's shape
 *  first, then (when the step has one) the provider's live test of what is saved. */
function FieldRow({ f, value, isSet, locked = false, onChange, check, result }: {
  f: Field; value: string; isSet: boolean; onChange: (v: string) => void; check: () => void; result: string | undefined;
  /** Set by the server's environment (task 101): shown with the lock mark, never as a field that can only fail. */
  locked?: boolean;
}) {
  return (
    <div className="space-y-1" data-setup-field={f.key}>
      <label className={label} htmlFor={locked ? undefined : `bb-${f.key}`}>{f.label}</label>
      {locked ? (
        <div className="flex min-h-7 items-center gap-1.5 text-xs text-body" data-setup-locked>
          <LockMark />
          <span className="min-w-0 break-all">{f.secret ? (isSet ? "set" : "not set") : f.kind === "bool" ? (value === "true" ? "On" : "Off") : value || "not set"}</span>
        </div>
      ) : f.kind === "bool" ? (
        <div className="flex items-center gap-2">
          <Toggle on={value === "true"} onToggle={() => onChange(value === "true" ? "false" : "true")} label={f.label} />
          <span className="text-xs text-body">{value === "true" ? "On" : "Off"}</span>
        </div>
      ) : f.values?.length ? (
        <select id={`bb-${f.key}`} className={input} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">—</option>
          {f.values.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
      ) : (
        <div className="flex gap-2">
          <input id={`bb-${f.key}`} className={input} type={f.secret ? "password" : "text"} autoComplete="off" spellCheck={false}
            placeholder={f.secret && isSet ? "saved — type to replace" : ""} value={value} onChange={(e) => onChange(e.target.value)} />
          <button type="button" className={btn} onClick={check} aria-label={`Check ${f.label}`}>Check</button>
        </div>
      )}
      <p className={hint}>{f.description}</p>
      {result && <p className="text-2xs text-body" aria-live="polite">{result}</p>}
    </div>
  );
}

function ModulePage({ stepId, data, back, onBack, save }: { stepId: string; data: Json; back: boolean; onBack: () => void; save: (d: Json) => Promise<void> }) {
  const page = data.page as SetupPage | null;
  const isSet = (data.isSet as Record<string, boolean>) ?? {};
  const locked = (data.locked as Record<string, boolean>) ?? {};
  const [values, setValues] = useState<Record<string, string>>((data.values as Record<string, string>) ?? {});
  // What the page sends: never a locked value (the server writes only what changed, setupWrites.ts).
  const sent = () => Object.fromEntries(Object.entries(values).filter(([k]) => !locked[k]));
  const [skipped, setSkipped] = useState<string[]>(((data.skipped as string[]) ?? []).map((s) => s.split(":")[1] ?? ""));
  const [checks, setChecks] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!page) return <Card><div className="space-y-3"><p className={hint}>This module has no setup page.</p><Nav back={back} onBack={onBack} busy={false} /></div></Card>;
  const payment = PAYMENT_KEY_STEP[stepId];
  const say = (key: string, words: string) => setChecks((c) => ({ ...c, [key]: words }));
  const check = async (s: SetupStepView, key: string) => {
    const typed = (values[key] ?? "").trim();
    const problem = formatProblem(key, typed);
    if (problem) { say(key, `✗ ${problem}`); return; }
    if (!s.test) { say(key, typed ? "✓ looks right" : "nothing to check yet — paste a value"); return; }
    if (!typed && !isSet[key] && !s.fields.some((f) => isSet[f.key] || (values[f.key] ?? "").trim())) { say(key, "nothing to check yet — paste a value"); return; }
    say(key, "checking…");
    // The live test reads what is stored, so the page is saved first (without moving on).
    const saved = await call("/api/setup/step", { step: stepId, data: { values: sent(), skipped }, stay: true });
    if (!saved.ok) { say(key, `✗ ${errorOf(saved.json)}`); return; }
    const r = await call("/api/setup/test", { key: s.test });
    const results = (r.json.results as { package: string; ok: boolean; detail: string }[] | undefined) ?? [];
    say(key, r.ok ? results.map((x) => `${x.ok ? "✓" : "✗"} ${x.detail}`).join(" · ") || "no result" : `✗ ${errorOf(r.json)}`);
  };
  return (
    <form className="space-y-3" onSubmit={async (e) => {
      e.preventDefault(); setErr(null);
      const fields = page.steps.flatMap((s) => s.fields);
      const bad = fields.find((f) => !locked[f.key] && formatProblem(f.key, values[f.key] ?? ""));
      if (bad) { setErr(`${bad.label}: ${formatProblem(bad.key, values[bad.key] ?? "")}`); return; }
      const missing = page.steps.filter((s) => s.need === "required" && !skipped.includes(s.id) && s.fields.some((f) => !isSet[f.key] && !(values[f.key] ?? "").trim()));
      if (missing.length) { setErr(`fill "${missing[0]!.title}", or tick "skip for now"`); return; }
      setBusy(true); await save({ values: sent(), skipped }); setBusy(false);
    }}>
      <Card title={page.label}>
        <div className="space-y-3">
          <p className="text-sm text-secondary">{page.description}</p>
          {/* The page's one guide link; the header already links the setup pages' own guide. */}
          {page.docs && page.docs !== docsUrl(SETUP_DOCS) && <GuideLink page={page} />}
        </div>
      </Card>
      {page.steps.map((s) => (
        <Fragment key={s.id}>
        {payment?.step === s.id && <PaymentIdentityWarning provider={payment.provider} />}
        <Card>
          <div className="space-y-3">
            <SetupStepGuide step={s} />
            {s.fields.map((f) => (
              <FieldRow key={f.key} f={f} value={values[f.key] ?? ""} isSet={!!isSet[f.key]} locked={!!locked[f.key]} result={checks[f.key]}
                onChange={(v) => setValues((cur) => ({ ...cur, [f.key]: v }))} check={() => void check(s, f.key)} />
            ))}
            <div className="flex flex-wrap items-center gap-3">
              <label className="ml-auto flex items-center gap-1.5 text-2xs text-muted">
                <input type="checkbox" checked={skipped.includes(s.id)} onChange={(e) => setSkipped(e.target.checked ? [...skipped, s.id] : skipped.filter((x) => x !== s.id))} />
                skip for now (stays on the Admin Panel&apos;s list)
              </label>
            </div>
          </div>
        </Card>
        </Fragment>
      ))}
      <Problem text={err} />
      <Card><Nav back={back} onBack={onBack} busy={busy} /></Card>
    </form>
  );
}

/** "Who can join?" — the sign-up switch (matrix.registration). No answer is preselected: the page asks. */
const JOIN_CHOICES = [
  { id: "open", title: "Anyone", blurb: "open sign-up: anyone can make an account on this site and join the community." },
  { id: "closed", title: "Only accounts I make", blurb: "closed: nobody can make a new account here on their own — an admin makes them." },
] as const;

const CHANNEL_KINDS: { id: SetupChannel["kind"]; label: string }[] = [
  { id: "text", label: "Chat" }, { id: "announcement", label: "Announcements" }, { id: "forum", label: "Forum" },
];

/** The channels the community starts with: #general and #forum, made now, then the editable rest,
 *  made by the server shortly after setup (spec 2026-10-23 §4.6). */
function ChannelList({ channels, setChannels, locked }: { channels: SetupChannel[]; setChannels: (c: SetupChannel[]) => void; locked: boolean }) {
  const set = (i: number, c: Partial<SetupChannel>) => setChannels(channels.map((x, j) => (j === i ? { ...x, ...c } : x)));
  return (
    <Inset as="fieldset">
      <legend className="px-1 text-xs font-medium text-body">Channels</legend>
      <div className="mt-1 space-y-1">
        <ul className="space-y-1">
          {STARTING_CHANNELS.map((c) => (
            <li key={c.name} className="flex items-center gap-2 text-xs text-body">
              <span className="min-w-0 flex-1 truncate">#{c.name}</span>
              <span className={hint}>{c.kind === "forum" ? "Forum" : "Chat"} · made now</span>
            </li>
          ))}
          {channels.map((c, i) => (
            <li key={i} className="flex items-center gap-2">
              <input className={input} value={c.name} maxLength={100} disabled={locked} aria-label={`Channel ${i + 1} name`}
                onChange={(e) => set(i, { name: e.target.value })} />
              <select className={`${FIELD} shrink-0 px-2 text-xs`} value={c.kind} disabled={locked} aria-label={`Channel ${i + 1} kind`}
                onChange={(e) => set(i, { kind: e.target.value as SetupChannel["kind"] })}>
                {CHANNEL_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
              </select>
              {!locked && <button type="button" className={btn} aria-label={`Remove channel ${i + 1}`} onClick={() => setChannels(channels.filter((_, j) => j !== i))}>Remove</button>}
            </li>
          ))}
        </ul>
        {!locked && channels.length < 20 && (
          <button type="button" className={btn} onClick={() => setChannels([...channels, { kind: "text", name: "" }])}>Add a channel</button>
        )}
        <p className={hint}>
          {locked ? "The ones listed here are made after setup." : "#general and #forum are made with the community; the rest are made after setup."}
          {" "}Everyone can see them. You can rename, add and remove channels later in the Admin Panel.
        </p>
      </div>
    </Inset>
  );
}

function Community({ data, back, onBack, save }: { data: Json; back: boolean; onBack: () => void; save: (d: Json) => Promise<void> }) {
  const [federation, setFederation] = useState(!!data.federation);
  const [channels, setChannels] = useState<SetupChannel[]>(Array.isArray(data.channels) ? (data.channels as SetupChannel[]) : []);
  const [registration, setRegistration] = useState<string | null>(typeof data.registration === "string" ? data.registration : null);
  const [rooms, setRooms] = useState<{ hub: string | null; general: string | null }>({ hub: (data.hub as string) ?? null, general: (data.general as string) ?? null });
  const [state, setState] = useState<"idle" | "working" | "done">(data.hub && data.general ? "done" : "idle");
  const [made, setMade] = useState<string>(typeof data.made === "string" ? data.made : "");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);
  const make = async () => {
    setErr(null); setState("working");
    const r = await call("/api/setup/community", { federation, registration, channels });
    if (!r.ok) { setErr(errorOf(r.json)); setState("idle"); return; }
    const asked = String(r.json.requestedAt);
    timer.current = setInterval(async () => {
      const s = await call("/api/setup/community");
      if (!s.ok) return;
      const result = s.json.result as { ok: boolean; at: string; message: string } | null;
      if (s.json.hub && s.json.general && (!result || Date.parse(result.at) >= Date.parse(asked))) {
        clearInterval(timer.current!); setRooms({ hub: s.json.hub as string, general: s.json.general as string });
        if (typeof s.json.made === "string") setMade(s.json.made);
        setState("done");
      } else if (result && Date.parse(result.at) >= Date.parse(asked) && !result.ok) {
        clearInterval(timer.current!); setErr(`the server could not make the community: ${result.message}`); setState("idle");
      }
    }, 2000);
  };
  return (
    <Card as="form" onSubmit={async (e) => { e.preventDefault(); setBusy(true); await save(registration ? { registration } : {}); setBusy(false); }} title="Your community">
      <div className="space-y-3">
        <p className="text-sm text-secondary">
          The site&apos;s chat community lives on its own homeserver: a space for your community and a <span className="text-body">#general</span> room, made as your account so they are yours.
        </p>
        <Tile>
          <div className="flex items-start gap-3">
            <Toggle on={federation} onToggle={() => setFederation(!federation)} label="Federation" disabled={state !== "idle"} />
            <div className="min-w-0">
              <p className="text-xs font-medium text-body">Federation</p>
              <p className={hint}>Off: only accounts on this site take part. On: people with accounts on other Matrix servers can join too. You can switch it on later at no cost — the server name ({String(data.serverName ?? "")}) never changes.</p>
            </div>
          </div>
        </Tile>
        <Inset as="fieldset">
          <legend className="px-1 text-xs font-medium text-body">Who can join?</legend>
          <div className="mt-1 space-y-1">
            <div className="space-y-1" role="radiogroup" aria-label="Who can join">
              {JOIN_CHOICES.map((c) => (
                <label key={c.id} className="flex items-start gap-2 text-xs text-body">
                  <input type="radio" name="bb-join" className="mt-0.5" checked={registration === c.id} onChange={() => setRegistration(c.id)} />
                  <span><span className="font-medium">{c.title}</span> <span className={hint}>— {c.blurb}</span></span>
                </label>
              ))}
            </div>
            <p className={hint}>Sign-up stays closed until setup is finished, then follows this. You can change it later in the Admin Panel.</p>
          </div>
        </Inset>
        <ChannelList channels={channels} setChannels={setChannels} locked={state !== "idle"} />
        {state === "done" ? (
          <p className="text-xs text-body">✓ {made || "Made: your community's space and #general. They belong to your account, and you are in each."}</p>
        ) : (
          <button type="button" className={btn} onClick={() => void make()} disabled={state === "working" || data.hostRequests === false || !registration}>
            {state === "working" ? "Making the community… (usually under half a minute)" : "Make the community"}
          </button>
        )}
        {data.hostRequests === false && <p className={hint}>This install cannot ask its server for this; run <code className="text-body">sudo blackbranch matrix bootstrap</code> there.</p>}
        {rooms.general && <p className={`${hint} break-all`}>#general: {rooms.general}</p>}
        <Problem text={err} />
        <Nav back={back} onBack={onBack} busy={busy} disabled={state !== "done" || !registration} />
      </div>
    </Card>
  );
}

type HostAnswer = { ok: boolean; at: string; message: string } | null;
const BACKUP_CHOICES = [
  { id: "local", title: "This server", blurb: "A folder on this server. Simple — but a backup on the same disk does not survive losing the server. Add a bucket later in the Admin Panel." },
  { id: "s3", title: "A storage bucket", blurb: "Any S3-compatible bucket: Backblaze B2, Cloudflare R2, Wasabi, Amazon S3…" },
  { id: "sftp", title: "Another server (SFTP)", blurb: "A folder on another machine you can reach over SSH." },
] as const;

/** Where backups go, and the test that must pass before Finish: one backup, then a restore of it
 *  into a scratch database on the server (nothing live is touched). */
function Backups({ data, onPassed }: { data: Json; onPassed: (passed: boolean) => void }) {
  const saved = (data.backup as { target?: string; repository?: string; region?: string }) ?? {};
  const [target, setTarget] = useState<string>(saved.target ?? "local");
  const [repository, setRepository] = useState(saved.repository ?? "");
  const [region, setRegion] = useState(saved.region ?? "");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [state, setState] = useState<"idle" | "testing" | "passed">("idle");
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);
  // Back on this page: a test that already passed for the saved target still counts.
  useEffect(() => {
    void call("/api/setup/backup").then((s) => {
      if (s.ok && s.json.passed === true) { setState("passed"); onPassed(true); }
      if (s.ok && typeof s.json.publicKey === "string") setPublicKey(s.json.publicKey);
    });
  }, [onPassed]);
  const changed = () => { if (state === "passed") { setState("idle"); onPassed(false); } };
  const poll = (until: (j: Json) => boolean) => {
    if (timer.current) clearInterval(timer.current);
    timer.current = setInterval(async () => {
      const s = await call("/api/setup/backup");
      if (s.ok && until(s.json)) clearInterval(timer.current!);
    }, 3000);
  };
  const test = async () => {
    setErr(null); setState("testing"); onPassed(false);
    const r = await call("/api/setup/backup", { target, repository, region, accessKeyId, secretAccessKey });
    if (!r.ok) { setErr(errorOf(r.json)); setState("idle"); return; }
    const asked = String(r.json.requestedAt);
    poll((j) => {
      const result = j.result as HostAnswer;
      if (!result || Date.parse(result.at) < Date.parse(asked)) return false;
      if (j.passed === true) { setState("passed"); onPassed(true); } else { setErr(`the test backup did not pass: ${result.message.replace(/^.*?\b(BACKUP|VERIFY) FAILED: /, "")}`); setState("idle"); }
      return true;
    });
  };
  const askKey = async () => {
    setErr(null);
    const r = await call("/api/setup/backup", { key: true });
    if (!r.ok) { setErr(errorOf(r.json)); return; }
    const asked = String(r.json.requestedAt);
    poll((j) => {
      const kr = j.keyResult as HostAnswer;
      if (!kr || Date.parse(kr.at) < Date.parse(asked)) return false;
      if (typeof j.publicKey === "string") setPublicKey(j.publicKey); else setErr(`the server could not make its key: ${kr.message}`);
      return true;
    });
  };
  const testing = state === "testing";
  return (
    <Inset as="fieldset" disabled={testing}>
      <legend className="px-1 text-xs font-medium text-body">Backups</legend>
      <div className="mt-2 space-y-2">
        <p className={hint}>Every night at the quiet hour the server backs up the database, the chat server&apos;s files and its keys, locked with your recovery sheet&apos;s passphrase. Once a week it checks that the newest backup really restores.</p>
        <div className="space-y-1" role="radiogroup" aria-label="Where backups go">
          {BACKUP_CHOICES.map((c) => (
            <label key={c.id} className="flex items-start gap-2 text-xs text-body">
              <input type="radio" name="bb-backup-target" className="mt-0.5" checked={target === c.id} onChange={() => { setTarget(c.id); changed(); }} />
              <span><span className="font-medium">{c.title}</span> <span className={hint}>— {c.blurb}</span></span>
            </label>
          ))}
        </div>
        {target !== "local" && (
          <div className="space-y-1">
            <label className={label} htmlFor="bb-backup-repo">Address</label>
            <input id="bb-backup-repo" className={input} value={repository} spellCheck={false} autoComplete="off"
              placeholder={target === "s3" ? "s3:https://s3.us-west-004.backblazeb2.com/my-bucket" : "sftp:backup@203.0.113.7:/srv/backups/site"}
              onChange={(e) => { setRepository(e.target.value); changed(); }} />
          </div>
        )}
        {target === "s3" && (
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <label className={label} htmlFor="bb-backup-akid">Access key id</label>
              <input id="bb-backup-akid" className={input} value={accessKeyId} autoComplete="off" spellCheck={false} placeholder="leave empty to keep the saved one" onChange={(e) => { setAccessKeyId(e.target.value); changed(); }} />
            </div>
            <div className="space-y-1">
              <label className={label} htmlFor="bb-backup-secret">Secret key</label>
              <input id="bb-backup-secret" type="password" className={input} value={secretAccessKey} autoComplete="new-password" placeholder="leave empty to keep the saved one" onChange={(e) => { setSecretAccessKey(e.target.value); changed(); }} />
            </div>
            <div className="space-y-1">
              <label className={label} htmlFor="bb-backup-region">Region <span className={hint}>(if the provider asks; R2: auto)</span></label>
              <input id="bb-backup-region" className={input} value={region} spellCheck={false} onChange={(e) => { setRegion(e.target.value); changed(); }} />
            </div>
          </div>
        )}
        {target === "sftp" && (
          <div className="space-y-1">
            <p className={hint}>Add this server&apos;s key to the account on the other machine (its <code className="text-body">~/.ssh/authorized_keys</code>), then run the test.</p>
            {publicKey
              ? <pre className="whitespace-pre-wrap break-all rounded-md bg-surface-2 p-2 text-2xs text-body">{publicKey}</pre>
              : <button type="button" className={btn} onClick={() => void askKey()}>Show this server&apos;s key</button>}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btn} onClick={() => void test()} disabled={testing || data.hostRequests === false}>
            {testing ? "Backing up and checking it restores… (a minute or two)" : state === "passed" ? "Run the test again" : "Run a test backup"}
          </button>
          {state === "passed" && <span className="text-xs text-body">✓ A backup was made and restored on the server.</span>}
        </div>
        {data.hostRequests === false && <p className={hint}>This install cannot ask its server for a backup; run <code className="text-body">sudo blackbranch backup</code> there.</p>}
        <Problem text={err} />
      </div>
    </Inset>
  );
}

type Signup = { state: string; words: string; place: string; label: string };

/** Who can join, and where that changes: on the Finish page and once setup is done. */
function SignupLine({ signup }: { signup: Signup | undefined }) {
  if (!signup) return null;
  return (
    <Inset>
      <div className="space-y-0.5">
        <p className="text-xs font-medium text-body">Who can join</p>
        <p className="text-xs text-body">{signup.words}</p>
        <p className={hint}>To change it: {signup.place} → <span className="text-body">{signup.label}</span>.</p>
      </div>
    </Inset>
  );
}

function Finish({ data, back, onBack, siteName }: { data: Json; back: boolean; onBack: () => void; siteName: string }) {
  const [backupPassed, setBackupPassed] = useState(false);
  const [wake, setWake] = useState("");
  const [quietTopic, setQuietTopic] = useState("");
  const signup = data.signup as Signup | undefined;
  const alerts = (data.alerts as { set: { wake: boolean; quiet: boolean } | null; words: string } | undefined) ?? null;
  const [quiet, setQuiet] = useState<number>(typeof data.quietHour === "number" ? data.quietHour : 4);
  const [phase, setPhase] = useState<"form" | "applying" | "done">("form");
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);
  const pending = (data.pending as string[]) ?? [];

  const waitForRestart = (asked: string) => {
    timer.current = setInterval(async () => {
      // The site restarts with its new values mid-way: a failed poll is expected, not an error.
      const s = await call("/api/setup/finish");
      if (!s.ok) return;
      const result = s.json.result as { ok: boolean; at: string; message: string } | null;
      if (Array.isArray(s.json.pending) && s.json.pending.length === 0) {
        clearInterval(timer.current!);
        const c = await call("/api/setup/finish", { complete: true });
        if (c.ok) setPhase("done"); else { setErr(errorOf(c.json)); setPhase("form"); }
      } else if (result && Date.parse(result.at) >= Date.parse(asked) && !result.ok) {
        clearInterval(timer.current!); setErr(`the values were not applied: ${result.message}`); setPhase("form");
      }
    }, 3000);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(null);
    const r = await call("/api/setup/finish", { quietHour: quiet, alerts: { wake, quiet: quietTopic } });
    if (!r.ok) { setErr(errorOf(r.json)); return; }
    if (r.json.phase === "done") { setPhase("done"); return; }
    setPhase("applying");
    waitForRestart(String(r.json.requestedAt));
  };
  if (phase === "done") {
    return (
      <Card title="Your site is ready">
        <div className="space-y-3">
          <p className="text-sm text-secondary">Setup is finished. Everything here can be changed later in the Admin Panel.</p>
          <SignupLine signup={signup} />
          <Link className={`${primary} inline-flex items-center`} href="/" prefetch={false}>Open the site</Link>
        </div>
      </Card>
    );
  }
  if (phase === "applying") {
    return (
      <Card title="Applying your site's details">
        <div className="space-y-3">
          <p className="text-sm text-secondary">The site is restarting with its new name and details ({pending.join(", ") || "your values"}). This takes under a minute; the page may blink once while it comes back.</p>
          <p className={hint}>Keep this page open.</p>
        </div>
      </Card>
    );
  }
  return (
    <Card as="form" onSubmit={submit} title="Last details">
      <div className="space-y-3">
        <div className="space-y-1">
          <label className={label} htmlFor="bb-quiet">Quiet hour</label>
          <select id="bb-quiet" className={`${FIELD} px-2 text-xs`} value={quiet} onChange={(e) => setQuiet(Number(e.target.value))}>
            {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}
          </select>
          <p className={hint}>
            When backups and security updates run each day — pick an hour you are never live. The hour is in{" "}
            <span className="text-body">{typeof data.timeZone === "string" && data.timeZone ? data.timeZone : "(UTC) — no time zone was set on Your site"}</span>.
          </p>
        </div>
        <SignupLine signup={signup} />
        <Inset as="fieldset">
          <legend className="px-1 text-xs font-medium text-body">Phone alerts <span className={hint}>(optional)</span></legend>
          <div className="mt-2 space-y-2">
            <p className={hint}>{alerts?.words}</p>
            <p className={hint}>To have problems pushed to your phone, make a private topic in the <a className="underline" href="https://ntfy.sh" target="_blank" rel="noreferrer">ntfy</a> app and paste its full address. One topic is enough; a second keeps urgent problems apart from the rest. Anyone who knows a topic&apos;s address can read it, so make the names long and hard to guess. Leave both empty to skip.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <label className={label} htmlFor="bb-alert-wake">Urgent topic</label>
                <input id="bb-alert-wake" type="password" className={input} value={wake} autoComplete="off" spellCheck={false}
                  placeholder={alerts?.set?.wake ? "leave empty to keep the saved one" : "https://ntfy.sh/…"} onChange={(e) => setWake(e.target.value)} />
              </div>
              <div className="space-y-1">
                <label className={label} htmlFor="bb-alert-quiet">Quiet topic</label>
                <input id="bb-alert-quiet" type="password" className={input} value={quietTopic} autoComplete="off" spellCheck={false}
                  placeholder={alerts?.set?.quiet ? "leave empty to keep the saved one" : "https://ntfy.sh/…"} onChange={(e) => setQuietTopic(e.target.value)} />
              </div>
            </div>
          </div>
        </Inset>
        <Backups data={data} onPassed={setBackupPassed} />
        {pending.length > 0 && <p className={hint}>Finishing restarts the site once with your new name and details — under a minute.</p>}
        {!backupPassed && data.hostRequests !== false && <p className={hint}>Finish opens once a test backup has passed.</p>}
        <Problem text={err} />
        <Nav back={back} onBack={onBack} busy={false} next={`Finish setting up ${siteName}`} disabled={!backupPassed && data.hostRequests !== false} />
      </div>
    </Card>
  );
}

function Wizard({ view, siteName: builtName }: { view: Extract<SetupView, { phase: "wizard" }>; siteName: string }) {
  const { step, order, data } = view;
  // On the last page the running site may still hold the old name (it changes when Finish restarts
  // the site with the new values): show the name that was typed, so "Your site is ready" sits under the right one.
  const siteName = typeof data.stagedName === "string" && data.stagedName ? data.stagedName : builtName;
  const [err, setErr] = useState<string | null>(null);
  const idx = order.indexOf(step);
  const prev = previousStep(step, order);
  const back = !!prev;
  const router = useRouter();
  // The server decides the next page: re-render this route from it.
  const reload = () => router.refresh();
  const save = async (d: Json) => {
    setErr(null);
    const r = await call("/api/setup/step", { step, data: d });
    if (r.ok) reload(); else setErr(errorOf(r.json));
  };
  const onBack = async () => {
    if (!prev) return;
    const r = await call("/api/setup/step", { goto: prev });
    if (r.ok) reload(); else setErr(errorOf(r.json));
  };
  const values = (data.values as Record<string, string>) ?? {};
  let body: React.ReactNode;
  if (step === "recovery") body = <Recovery save={save} />;
  else if (step === "site") {
    body = <FieldsForm title="Your site" back={back} onBack={onBack} save={save} values={values} fields={(data.fields as FormField[]) ?? []}
      intro={<>What people see as your site&apos;s name and details. The legal details fill your Terms and Privacy pages. Your site is built with these when you finish.</>}
      footer={<>
        <SiteIcons data={data} />
        <p className={`${hint} border-t border-edge pt-3`}>The site&apos;s address ({String(data.domain ?? "")}) and the community&apos;s server name ({String(data.serverName ?? "")}) are permanent: they cannot be changed later. Everything on this page can.</p>
      </>} />;
  } else if (step === "points") {
    body = <FieldsForm title="Points" back={back} onBack={onBack} save={save} values={values} fields={(data.fields as FormField[]) ?? []}
      intro={<>Your community earns points for taking part. Name them — leave a field empty for the built-in word.</>} />;
  } else if (step === "modules") body = <Modules data={data} back={back} onBack={onBack} save={save} />;
  else if (step.startsWith("module:") || step.startsWith("core:")) body = <ModulePage key={step} stepId={step} data={data} back={back} onBack={onBack} save={save} />;
  else if (step === "community") body = <Community data={data} back={back} onBack={onBack} save={save} />;
  else if (step === "finish") body = <Finish data={data} back={back} onBack={onBack} siteName={siteName} />;
  return (
    <Shell siteName={siteName} step={{ n: idx + 1, of: order.length, title: titleOf(step) }}>
      <div key={step}>{body}</div>
      <Problem text={err} />
      <p className={hint}>Signed in as {view.me}. Each page is saved as you go — you can close this and come back.</p>
    </Shell>
  );
}

/** The whole /setup page. */
export function SetupWizard({ view, siteName, serverName, domain, token }: {
  view: SetupView; siteName: string; serverName: string; domain: string; token: string | null;
}) {
  // The token leaves the address bar at once (history, screenshots); this page keeps it in memory.
  useEffect(() => {
    if (token && window.location.search.includes("token=")) window.history.replaceState(null, "", "/setup");
  }, [token]);
  if (view.phase === "closed") {
    return (
      <Shell siteName={siteName}>
        <Card title="Setup is finished">
          <div className="space-y-3">
            <p className="text-sm text-secondary">This site is set up. Its settings are in the Admin Panel.</p>
            <Link className={btn + " inline-flex items-center"} href="/" prefetch={false}>Go to the site</Link>
          </div>
        </Card>
      </Shell>
    );
  }
  if (view.phase === "wizard") return <Wizard view={view} siteName={siteName} />;
  if (view.phase === "unavailable" || (view.phase === "token" && token && view.linkOk === null)) {
    return (
      <Shell siteName={siteName}>
        <Card title="Cannot check right now">
          <p className="text-sm text-secondary">The site cannot read its settings at the moment, so it cannot tell whether this site is set up. Try again in a moment.</p>
        </Card>
      </Shell>
    );
  }
  if (view.phase === "token" && token) {
    if (!view.linkOk) {
      return (
        <Shell siteName={siteName}>
          <Card title={view.adminExists ? "This setup link no longer works" : "This setup link is not valid"}>
            <p className="text-sm text-secondary">{view.adminExists
              ? "The site's first admin account exists, so its setup link is used up. Sign in with that account to carry on."
              : "Check the link the installer printed. On the server, sudo blackbranch setup-link prints it again."}</p>
          </Card>
          {view.adminExists && <NotYou adminExists />}
        </Shell>
      );
    }
    return (
      <Shell siteName={siteName} step={{ n: 1, of: view.of, title: "Your account" }}>
        <FirstAdmin token={token} serverName={serverName} domain={domain} />
      </Shell>
    );
  }
  return <Shell siteName={siteName}><NotYou adminExists={view.phase === "signin" && view.adminExists} /></Shell>;
}
