"use client";

// Settings → Privacy → Delete my account. The server re-checks everything
// (app/lib/accountDeletion.ts); this screen exists to say plainly what goes, what is kept, and
// what it needs first: a fresh sign-in, the account name typed, no active subscription.

import { useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import { signOutEverything } from "@/app/lib/signOutEverything";

type Check = { accountName: string; signedInAt: string | null; fresh: boolean; activeSubscription: boolean; banned: boolean; banEndsAt?: string | null; openCases: { mark: boolean; held: boolean; report: boolean }; matrixErase: "automatic" | "operator" | "elsewhere"; lastAdmin?: boolean };

// What happens when the account server cannot deactivate the Matrix account at once: the site
// retries it every hour and the operator's Doctor shows it until then (matrixEraseRetry.ts).
const MATRIX_RETRY_LINE = "the site keeps trying every hour until it is, and its operator is shown it until then.";

// What goes and what stays, one short true item each (task 104: the consequence of an irreversible
// action, said once, without a paragraph per item). Each item is one fact of app/lib/accountDeletion.ts's
// header (REMOVES / KEEPS), which accountDeletion.test.ts checks item by item; the wiki carries the long
// form, and the privacy policy says the forum mirror's part where the mirror is on (legalClaims.test.ts).
const REMOVED = [
  "Profile, picture, banner and settings",
  "Badges and name styles",
  "Linked platform accounts (kept with an active ban)",
  "Your messages (shown as deleted)",
  "What the AI remembers",
  "Votes, points and support conversations",
  "The forum mirror's copies of your posts on Discord",
];
const KEPT = [
  "Payment records the law requires, without your name or message",
  "Moderation records; an active ban stays, with its linked platform accounts",
  "Your messages' words, for moderators only, while a case about you is open",
  "Where the bridge cannot remove whole posts: your post titles and others' replies on Discord",
  "Your Discord posts mirrored here (they go when you remove them on Discord)",
  "A Discord copy the site can no longer find, until an admin removes it",
];

export default function DeleteAccount() {
  const [open, setOpen] = useState(false);
  const [check, setCheck] = useState<Check | null>(null);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function start() {
    setOpen(true);
    setError(null);
    try { setCheck(await getJson<Check>("/api/me/delete-account", { cache: "no-store" })); }
    catch { setError("Couldn't load this — try again."); }
  }
  async function remove() {
    setBusy(true);
    setError(null);
    const res = await postJson("/api/me/delete-account", { name: typed }).catch(() => null);
    const d = (await res?.json().catch(() => null)) as { error?: string; matrix?: string } | null;
    setBusy(false);
    if (!res?.ok) { setError(d?.error ?? "Couldn't delete — try again."); return; }
    setDone(d?.matrix === "erased" ? "Your account is deleted, and your community account with it."
      : d?.matrix === "elsewhere" ? "Your account here is deleted. Your Matrix account belongs to another server — delete it there."
      : `Your account is deleted. Your community account couldn't be removed just now: ${MATRIX_RETRY_LINE}`);
    setTimeout(() => signOutEverything(), 4000);
  }

  if (done) return <p role="status" className="px-1 text-sm text-body">{done} Signing you out…</p>;
  if (!open) {
    return (
      <div className="px-1 pt-3 border-t border-edge">
        <button type="button" onClick={() => void start()} className="text-sm text-red-300 hover:text-red-200 underline">Delete my account…</button>
      </div>
    );
  }
  const name = check?.accountName ?? "";
  return (
    <div className="px-1 pt-3 border-t border-edge space-y-2 text-xs" aria-label="Delete my account">
      <p className="text-sm font-semibold text-body">Delete my account</p>
      <p className="text-secondary">This happens at once and cannot be undone.</p>
      <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
        <div>
          <h3 className="text-secondary">Deleted</h3>
          <ul className="mt-0.5 list-disc pl-5 space-y-0.5 text-body-dim">
            {REMOVED.map((r) => <li key={r}>{r}</li>)}
            {/* The community (Matrix) account: erased here, retried, or another server's. */}
            {check && check.matrixErase !== "elsewhere" && <li data-matrix-erase={check.matrixErase}>{check.matrixErase === "automatic" ? "Your community account" : "Your community account (retried hourly)"}</li>}
          </ul>
        </div>
        <div>
          <h3 className="text-secondary">Kept</h3>
          <ul className="mt-0.5 list-disc pl-5 space-y-0.5 text-body-dim">
            {KEPT.map((r) => <li key={r}>{r}</li>)}
            {check?.matrixErase === "elsewhere" && <li data-matrix-erase="elsewhere">Your account on another server</li>}
          </ul>
        </div>
      </div>
      {!check ? (
        <p role="status" className="text-muted">{error ?? "Checking…"}</p>
      ) : check.activeSubscription ? (
        <p className="text-amber-300">You have an active subscription. Cancel it first (it stops future charges), then come back here.</p>
      ) : check.lastAdmin ? (
        <p className="text-amber-300">You&apos;re this site&apos;s only admin. Make someone else an admin first (Admin Panel → Moderation → Moderators), then come back here.</p>
      ) : !check.fresh ? (
        <div className="space-y-1">
          <p className="text-amber-300">For your safety, sign in again first — deleting needs a sign-in from the last 15 minutes.</p>
          <a href="/auth/signin" className="inline-block rounded border border-edge px-2 py-1 text-body hover:bg-surface-1">Sign in again</a>
        </div>
      ) : (
        <form className="space-y-2" onSubmit={(ev) => { ev.preventDefault(); void remove(); }}>
          <label className="block text-secondary">Type <span className="font-mono text-body">{name}</span> to confirm
            <input className="mt-1 block w-full rounded-lg border border-edge bg-surface-1 px-3 py-1.5 text-sm text-body outline-none focus:border-edge-strong"
              value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} aria-label="Your account name" />
          </label>
          {error && <p role="alert" className="text-red-300">{error}</p>}
          <div className="flex gap-2">
            <button type="submit" disabled={busy || typed.trim().toLowerCase() !== name.toLowerCase()}
              className="rounded-lg border border-red-400/50 px-3 py-1.5 text-sm font-medium text-red-200 hover:bg-red-900/30 disabled:opacity-40">
              {busy ? "Deleting…" : "Delete my account"}
            </button>
            <button type="button" onClick={() => { setOpen(false); setTyped(""); }} className="rounded-lg border border-edge px-3 py-1.5 text-sm text-body hover:bg-surface-1">Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}
