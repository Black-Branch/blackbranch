// Pieces the Admin Panel's sections share: the class names, the "ago" formatter and the panel's
// fold. Internal to this feature — reached only by its own panels.
// Fields and buttons follow docs/DESIGN-STANDARD.md: 24px controls, the one FIELD style.

"use client";

import { useState, type ReactNode } from "react";
import { lsGetJSON, lsSetJSON } from "@/app/lib/safeLocalStorage";

export const card = "rounded-xl border border-edge bg-surface-1 p-4";
export const h2 = "text-sm font-semibold text-body";
export const h3 = "text-xs font-semibold text-body-dim";
// The button and field classes are the setting rows' own (app/components/SettingRows.tsx), so the
// stream cards the moderation feature draws into the panel use the same ones.
export { btn, iconBtn, input } from "@/app/components/SettingRows";
/** The panel's row icon size (a channel's kind icon); an icon in an iconBtn is the same. */
export const ROW_ICON = 14;
export const chip = "inline-flex items-center gap-1 rounded-md border border-edge px-1.5 py-0.5 text-2xs leading-4";

export function ago(iso: string | null | undefined): string {
  if (!iso) return "never";
  const ms = Date.now() - new Date(iso).getTime();
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
}

const FOLD_KEY = "bb_admin_details";

/** A fold inside a panel (an AI page's Advanced, the Community page's Decided): closed unless it
 *  was left open — the open ones are remembered by id. A setting row's help is its "?" instead
 *  (app/components/SettingRows.tsx). The panel renders after its data loads, never on the server,
 *  so reading storage in the initializer cannot mismatch a server render. */
export function Fold({ id, summary = "Details", children }: { id: string; summary?: string; children: ReactNode }) {
  const [open, setOpen] = useState(() => lsGetJSON<string[]>(FOLD_KEY, []).includes(id));
  return (
    <details open={open} className="mt-1.5" onToggle={(e) => {
      const now = e.currentTarget.open;
      if (now === open) return;
      setOpen(now);
      const ids = lsGetJSON<string[]>(FOLD_KEY, []).filter((x) => x !== id);
      lsSetJSON(FOLD_KEY, now ? [...ids, id] : ids);
    }}>
      <summary className="cursor-pointer select-none text-2xs text-muted hover:text-secondary">{summary}</summary>
      <div className="mt-1.5 space-y-1.5">{children}</div>
    </details>
  );
}
