"use client";
// The box that sets an admin's nickname for a person (ADR 0148; the name itself is drawn by
// NickName, adminNicknames.tsx). It renders NOTHING for anyone but an admin, so a viewer's and a
// moderator's cards are exactly what they were.
import { useState } from "react";
import { useAdminNickname, useAdminNicknamesOn, saveAdminNickname, type NicknameIds } from "@/app/lib/adminNicknames";

const MAX = 24;

/** Set / Clear, for an admin, on a person's card. `ids` names the person (account first). */
export function AdminNicknameEditor({ ids, className = "" }: { ids: NicknameIds; className?: string }) {
  const on = useAdminNicknamesOn();
  const current = useAdminNickname(ids);
  const [draft, setDraft] = useState(current ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // The saved value arriving (the list loads after the card opens, or another save) fills the box —
  // adjusted while rendering, the React way to follow a changed input.
  const [shown, setShown] = useState(current);
  if (shown !== current) { setShown(current); setDraft(current ?? ""); }
  if (!on || (!ids.matrixId && !ids.canonicalId)) return null;

  const trimmed = draft.trim();
  const tooLong = [...trimmed].length > MAX;
  const save = async (value: string | null) => {
    setBusy(true);
    const refused = await saveAdminNickname(ids, value);
    setBusy(false);
    setErr(refused);
    if (!refused && value === null) setDraft("");
  };
  return (
    <div role="group" aria-label="Nickname (admins only)" className={`text-2xs ${className}`} data-admin-nick-editor="">
      <div className="flex items-center gap-1">
        <span className="text-secondary w-16 shrink-0">Nickname</span>
        <input
          type="text" value={draft} disabled={busy} placeholder="Only admins see it" aria-label="Nickname (admins only)"
          onChange={(e) => { setDraft(e.target.value); setErr(null); }}
          onKeyDown={(e) => { if (e.key === "Enter" && trimmed && !tooLong && trimmed !== current) void save(trimmed); }}
          className="min-w-0 flex-1 rounded bg-surface-1 px-1.5 py-0.5 text-body placeholder:text-muted outline-none focus:ring-1 focus:ring-edge"
        />
        <button type="button" disabled={busy || !trimmed || tooLong || trimmed === current} onClick={() => void save(trimmed)}
          className="shrink-0 px-1.5 py-0.5 rounded text-body-dim hover:text-strong hover:bg-surface-1 transition-colors disabled:opacity-40">
          Save
        </button>
        {current && (
          <button type="button" disabled={busy} onClick={() => void save(null)}
            className="shrink-0 px-1.5 py-0.5 rounded text-muted hover:text-strong hover:bg-surface-1 transition-colors disabled:opacity-40">
            Clear
          </button>
        )}
      </div>
      {(err || tooLong) && (
        <p role="status" className="mt-1 text-red-300">{tooLong ? `At most ${MAX} characters.` : err}</p>
      )}
    </div>
  );
}
