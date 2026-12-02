"use client";

// The Admin Panel's Moderators and Staff: who holds each role, adding and removing it (admin only).
// Moderators: the same route as the `/mod` and `/unmod` commands and the user card's Make / Remove
// moderator; their power in the community rooms follows at the owner's next visit to the community
// (useModPowerSync), in both directions. Staff (site.users.is_staff): the community's reconciler
// applies it (spec 2026-10-23 §4.2). The two flags are separate; the community ladder gives the higher.

import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, postJson } from "@/app/lib/http";
import { LoadingState } from "@/app/components/Spinner";
import { matrixServerName } from "@/app/lib/matrixConfig";
import { card, h2, btn, input, timeAgo, shortName, resolveTarget } from "../shared";

type Holder = { matrixId: string; displayName: string | null; since: string | null };

type RoleCopy = {
  route: string;
  /** The GET answer's list key. */
  listKey: "moderators" | "staff" | "admins";
  title: string;
  add: string;
  /** The name field's accessible name. */
  addLabel: string;
  remove: string;
  empty: string;
  given: (name: string) => string;
  taken: (name: string) => string;
};

/** The least time between the press that arms a removal and the press that confirms it. */
const CONFIRM_AFTER_MS = 500;

function RoleList({ copy, note }: { copy: RoleCopy; note: (m: string) => void }) {
  const [holders, setHolders] = useState<Holder[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  // The row whose removal is asked for (one at a time).
  const [armed, setArmed] = useState<string | null>(null);
  // When that row was armed: a confirm sooner than CONFIRM_AFTER_MS is the same gesture, not an answer.
  const armedAt = useRef(0);
  const { route, listKey } = copy;

  const load = useCallback(() => {
    getJson<Record<string, Holder[]>>(route).then((d) => setHolders(d[listKey] ?? [])).catch(() => setHolders([]));
  }, [route, listKey]);
  useEffect(load, [load]);

  async function setRole(targetId: string, grant: boolean, displayName: string | null = null) {
    setBusy(true);
    try {
      const res = await postJson(route, { targetId, grant });
      if (res.status === 404) note("No account by that name.");
      // A refusal the server explains (the last admin): its own words.
      else if (res.status === 409) note(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "Couldn't change the role.");
      else if (!res.ok) note("Couldn't change the role. Try again.");
      else {
        const who = shortName(targetId, displayName);
        note(grant ? copy.given(who) : copy.taken(who));
        if (grant) setName("");
      }
      load();
    } catch {
      note("Couldn't change the role. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={card}>
      <h2 className={h2}>{copy.title}</h2>
      <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void setRole(resolveTarget(name), true); }}>
        <input className={input} value={name} onChange={(e) => setName(e.target.value)}
          placeholder={`username or @user:${matrixServerName()}`} aria-label={copy.addLabel} />
        <button type="submit" className={btn} disabled={busy || !name.trim()}>{copy.add}</button>
      </form>
      {holders === null ? (
        <LoadingState />
      ) : holders.length === 0 ? (
        <p className="text-sm text-muted">{copy.empty}</p>
      ) : (
        <ul className="space-y-1.5">
          {holders.map((m) => (
            <li key={m.matrixId} className="flex items-center gap-3 rounded-lg bg-surface-1 px-3 py-2 text-sm">
              {/* The name on its line; the id under it, cut with an ellipsis where it does not fit
                  (the whole id stays in the row's text); "since" after it (task 104 fix 1). */}
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-body" data-role-name="">{shortName(m.matrixId, m.displayName)}</div>
                <div className="flex min-w-0 items-center gap-2 text-xs text-muted">
                  <span className="min-w-0 truncate" data-role-id="">{m.matrixId}</span>
                  {m.since && <span className="shrink-0">since {timeAgo(m.since)}</span>}
                </div>
              </div>
              {/* Removing a role acts at once, so it asks once, in place (Purge's pattern); leaving
                  the confirm disarms it. ONE button whose face changes, so focus stays on it; the
                  press that arms it cannot also confirm it: a double-click or a double tap lands on
                  the same spot within moments (the time guard), and a held Enter keeps clicking for as
                  long as it is held (key repeat is refused). The guide's touch size on a phone. */}
              {(() => {
                const isArmed = armed === m.matrixId;
                const who = shortName(m.matrixId, m.displayName);
                return (
                  <button type="button" disabled={busy} data-role-remove="" data-armed={isArmed ? "" : undefined}
                    className={isArmed
                      ? `${btn} min-h-11 shrink-0 !border-red-500/40 !bg-red-900/60 !text-red-100 sm:min-h-0`
                      : "inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-2 hover:text-strong disabled:opacity-40 sm:h-6 sm:w-6"}
                    onBlur={() => { if (isArmed) setArmed(null); }}
                    onKeyDown={(e) => { if (e.repeat) e.preventDefault(); }}
                    onClick={() => {
                      if (!isArmed) { armedAt.current = performance.now(); setArmed(m.matrixId); return; }
                      if (performance.now() - armedAt.current < CONFIRM_AFTER_MS) return;
                      setArmed(null);
                      void setRole(m.matrixId, false, m.displayName);
                    }}
                    aria-label={isArmed ? `Confirm remove? ${copy.remove}: ${who}` : `${copy.remove}: ${who}`}
                    title={isArmed ? undefined : copy.remove}>{isArmed ? "Confirm remove?" : "✕"}</button>
                );
              })()}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const MODERATORS: RoleCopy = {
  route: "/api/mod/setmod",
  listKey: "moderators",
  title: "Moderators",
  add: "Make moderator",
  addLabel: "Who to make a moderator",
  remove: "Remove moderator",
  empty: "No moderators yet.",
  given: (who) => `${who} is now a moderator.`,
  taken: (who) => `${who} is no longer a moderator.`,
};

const STAFF: RoleCopy = {
  route: "/api/admin/staff",
  listKey: "staff",
  title: "Staff",
  add: "Give Staff",
  addLabel: "Who to give Staff",
  remove: "Remove from Staff",
  empty: "No Staff yet.",
  given: (who) => `${who} is now Staff.`,
  taken: (who) => `${who} is no longer Staff.`,
};

const ADMINS: RoleCopy = {
  route: "/api/admin/admins",
  listKey: "admins",
  title: "Admins",
  add: "Make admin",
  addLabel: "Who to make an admin",
  remove: "Remove admin",
  empty: "No admins.",
  given: (who) => `${who} is now an admin.`,
  taken: (who) => `${who} is no longer an admin.`,
};

export function AdminList({ note }: { note: (m: string) => void }) {
  return <RoleList copy={ADMINS} note={note} />;
}

export function StaffList({ note }: { note: (m: string) => void }) {
  return <RoleList copy={STAFF} note={note} />;
}

export default function ModeratorList({ note }: { note: (m: string) => void }) {
  return <RoleList copy={MODERATORS} note={note} />;
}
