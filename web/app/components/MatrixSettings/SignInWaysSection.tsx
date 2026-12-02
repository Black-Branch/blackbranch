"use client";

// Settings › Devices & Security › Ways to sign in (server: app/lib/signinWays.ts). Each sign-in
// service this site offers, whether it is a way INTO this account, Add and Remove. The server
// decides everything again; this only shows it. After an add the sign-in service sends the person
// to /?signin_way=<outcome> — the words below; the list is read again either way.

import { useCallback, useEffect, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import { LoadingState } from "../Spinner";
import { StateLabel } from "../SettingRows";

type Way = { providerId: string; name: string; links: { linkId: string; accountName: string | null }[] };
type Data = { available: true; ways: Way[]; fresh: boolean; accountUrl: string | null } | { available: false; reason: "elsewhere" | "unavailable" };

const OUTCOME: Record<string, (name: string) => string> = {
  added: (n) => `${n} is now a way to sign in to this account.`,
  already: (n) => `${n} was already a way to sign in to this account.`,
  other_account: () => "You signed in to a different account at the sign-in page. Nothing was changed here.",
  other_account_linked: (n) => `The sign-in page was signed in to a different account, so ${n} went to that account, not this one. Sign out on the sign-in page, then try again here.`,
  cancelled: (n) => `Adding ${n} was canceled. Nothing was changed.`,
  expired: () => "That took too long, or this site's sign-in changed in between. Nothing was changed — press Add again.",
  not_added: (n) => `${n} was not added. If it is already a way into another account here, it can't be added to this one.`,
  unavailable: () => "The sign-in service could not be reached. Nothing was changed — try again in a few minutes.",
};

/** The outcome the sign-in round trip left in the address, read once and taken out of it. */
function takeOutcome(): { outcome: string; providerId: string | null } | null {
  if (typeof window === "undefined") return null;
  const u = new URL(window.location.href);
  const outcome = u.searchParams.get("signin_way");
  if (!outcome || !Object.hasOwn(OUTCOME, outcome)) return null;
  const providerId = u.searchParams.get("provider");
  u.searchParams.delete("signin_way"); u.searchParams.delete("provider");
  window.history.replaceState(window.history.state, "", u.pathname + (u.search ? u.search : "") + u.hash);
  return { outcome, providerId };
}

export function SignInWaysSection() {
  const [data, setData] = useState<Data | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [landed] = useState(takeOutcome);
  const [acted, setActed] = useState(false);

  const fetchWays = useCallback(() => getJson<Data>("/api/me/sign-in-ways", { cache: "no-store" })
    .catch((): Data => ({ available: false, reason: "unavailable" })), []);
  useEffect(() => {
    let live = true;
    fetchWays().then((d) => { if (live) setData(d); });
    return () => { live = false; };
  }, [fetchWays]);
  const load = async () => setData(await fetchWays());
  // The words for where the round trip ended, once the list it names has loaded; a later action's
  // own words replace them.
  const landedNote = landed && data && data.available
    ? { text: OUTCOME[landed.outcome]!(data.ways.find((w) => w.providerId === landed.providerId)?.name ?? "That sign-in service"), bad: landed.outcome !== "added" && landed.outcome !== "already" }
    : null;
  const shown = note ?? (acted ? null : landedNote);

  async function add(w: Way) {
    setBusy(w.providerId); setNote(null); setActed(true);
    const r = await postJson("/api/me/sign-in-ways", { providerId: w.providerId }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as { authorizationUrl?: string; error?: string } | null;
    if (r?.ok && d?.authorizationUrl) { window.location.assign(d.authorizationUrl); return; }
    setBusy(null); setNote({ text: d?.error ?? "Couldn't start — try again.", bad: true });
  }
  async function remove(w: Way, linkId: string) {
    setBusy(linkId); setNote(null); setActed(true);
    const r = await postJson("/api/me/sign-in-ways", { linkId }, "DELETE").catch(() => null);
    const d = (await r?.json().catch(() => null)) as { error?: string } | null;
    setBusy(null);
    if (r?.ok) { setNote({ text: `${w.name} is no longer a way to sign in to this account.`, bad: false }); await load(); return; }
    setNote({ text: d?.error ?? "Couldn't remove it — try again.", bad: true });
  }

  return (
    <div className="px-3 py-2.5 border-b border-edge" data-signin-ways>
      <p className="text-3xs uppercase tracking-wide text-muted mb-1">Ways to sign in</p>
      {shown && <p role="status" className={`text-xs mb-2 ${shown.bad ? "text-amber-300" : "text-green-400"}`}>{shown.text}</p>}
      {data === null ? (
        <LoadingState />
      ) : !data.available ? (
        <p className="text-xs text-muted">{data.reason === "elsewhere" ? "Your account belongs to another server — its ways to sign in are managed there." : "Couldn't read your ways to sign in right now."}</p>
      ) : (
        <div className="space-y-2">
          {data.ways.length === 0 && <p className="text-xs text-muted">No other sign-in services</p>}
          {data.ways.map((w) => (
            <div key={w.providerId} className="flex items-start gap-2">
              <div className="flex-1 min-w-0">
                <p className="text-xs text-body font-medium">{w.name}</p>
                <p className="text-3xs text-muted mt-0.5">
                  {w.links.length ? `Linked${w.links[0]!.accountName ? ` as ${w.links[0]!.accountName}` : ""}` : "Not linked"}
                </p>
              </div>
              {w.links.length === 0 ? (
                <button type="button" disabled={busy !== null || !data.fresh} onClick={() => void add(w)}
                  className="text-3xs px-1.5 py-0.5 rounded bg-surface-2 hover:bg-surface-3 border border-edge text-secondary hover:text-body transition-colors shrink-0 mt-0.5 disabled:opacity-40">
                  {busy === w.providerId ? "Opening…" : `Add ${w.name}`}
                </button>
              ) : w.links.map((l) => (
                <button key={l.linkId} type="button" disabled={busy !== null || !data.fresh} onClick={() => void remove(w, l.linkId)}
                  aria-label={busy === l.linkId ? "Removing…" : `Remove ${w.name}${l.accountName ? ` (${l.accountName})` : ""}`}
                  className="text-3xs px-1.5 py-0.5 rounded bg-surface-1 hover:bg-surface-2 border border-edge text-muted hover:text-body transition-colors shrink-0 mt-0.5 disabled:opacity-40">
                  {busy === l.linkId ? "Removing…" : "Remove"}
                </button>
              ))}
            </div>
          ))}
          {/* Adding or removing needs a sign-in from the last 15 minutes: a state and the way to it,
              never a sentence (task 104). */}
          {!data.fresh && data.ways.length > 0 && (
            <div className="flex flex-wrap items-center gap-2" data-signin-stale="">
              <StateLabel>Needs a recent sign-in</StateLabel>
              <a className="text-3xs text-secondary underline hover:text-body" href="/auth/signin">Sign in again</a>
            </div>
          )}
          {data.accountUrl && (
            <div className="flex items-start gap-2 pt-1">
              <p className="flex-1 min-w-0 text-xs text-body font-medium">Password</p>
              <a className="text-3xs px-1.5 py-0.5 rounded bg-surface-2 hover:bg-surface-3 border border-edge text-secondary hover:text-body transition-colors shrink-0 mt-0.5"
                href={data.accountUrl} target="_blank" rel="noopener noreferrer">Change password ↗</a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
