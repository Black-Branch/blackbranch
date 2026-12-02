"use client";

import { useEffect, useRef, useState } from "react";
import { ContextMenu, MenuItem } from "./ContextMenu";
import { dispatchClaimable } from "@/app/lib/claimableEvent";
import {
  modBanAtOnce, modPurge, lastTimeoutMins, timeoutLabel, banTargetOf, type ModTargetMsg, type ModResult,
} from "@/app/lib/modQuickActions";

// ─── The MOD ⋯ menu on a message — live chat AND the mod panel's Chat history ───────
//
// The second tier behind the message toolbar on both pointer types. It holds
// only the mod quick actions (reply/votes/copy live on the toolbar), which is
// why ChatMessage renders the ⋯ only when a mod handler is present.
//
// With a `msg`, the menu times out (the remembered length), bans and purges the sender, opens the
// message's details and opens the mod panel on them — the SAME component on a live row and a Chat
// history row, its actions from app/lib/modQuickActions.ts (shared with the user card).
//
// Time out and Ban act AT ONCE and offer an Undo (app/lib/modUndo.ts, drawn by ModUndoToast)
// instead of asking first. Purge and Delete keep one confirm: a removed message cannot be put back
// (a platform deletion is final), so there is nothing an Undo could restore. A confirm arm changes
// the visible label (a title-only arm reads as broken on phones); closing the menu resets every
// arm. `inModPanel` drops "Open in mod panel" where it would open the panel it is already in.
//
// The sender actions are ALWAYS on a moderator's line (task 111): while the line's identity is
// looked up they wait, visibly; a lookup that failed is asked again as the menu opens; a line that
// names nobody shows them off with the reason. A press runs once (the item shows it is running and
// the menu stays open until the answer); a refusal is said here, in the server's own words.
export type SenderLookup = "known" | "looking" | "failed" | "none";

export function MessageContextMenu({
  x, y, onPin, onDelete, msg, lookup = "known", onAskAgain, onDetails, onResult, onReport, onClose, inModPanel = false,
}: {
  x: number; y: number;
  onPin?: () => void;
  onDelete?: () => void;
  /** The message, for the sender actions. Without it the menu is pin + delete only. */
  msg?: ModTargetMsg;
  /** Where finding the sender stands (modIdentity.ts useModLookup). */
  lookup?: SenderLookup;
  /** Ask again for a sender whose lookup failed (called as the menu opens). */
  onAskAgain?: () => void;
  /** Opens the message's details (the user card on the message). */
  onDetails?: () => void;
  /** Told how a sender action went (a failure's reason). */
  onResult?: (text: string) => void;
  /** Report this message to the mods — offered to every signed-in viewer, not only mods. */
  onReport?: () => void;
  onClose: () => void;
  /** Shown inside the mod panel (its Chat history): no "Open in mod panel". */
  inModPanel?: boolean;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [armed, setArmed] = useState<"purge" | null>(null);
  const [running, setRunning] = useState<"timeout" | "purge" | "ban" | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const busy = useRef(false);
  const mins = lastTimeoutMins();
  const target = msg ? banTargetOf(msg) : null;
  // Opening the menu on a line whose lookup failed asks again (once per open).
  const asked = useRef(false);
  useEffect(() => {
    if (!asked.current && msg && !target && lookup === "failed") { asked.current = true; onAskAgain?.(); }
  }, [msg, target, lookup, onAskAgain]);
  const run = (which: "timeout" | "purge" | "ban", start: () => Promise<ModResult>) => {
    if (busy.current) return;
    busy.current = true;
    setRunning(which);
    setRefused(null);
    void start().then((r) => {
      busy.current = false;
      setRunning(null);
      // The result stays on the status line (modPropagation.ts); a refusal stays here.
      if (r.ok) { onClose(); return; }
      setRefused(r.error);
      onResult?.(r.error);
    });
  };
  // Why a sender action cannot act yet, as its label says it; null when it can.
  const off = !msg || target ? null : lookup === "none" ? "No account on this line" : "Looking up…";
  const senderItem = (which: "timeout" | "purge" | "ban", label: string, runningLabel: string) =>
    running === which ? runningLabel : off ? <>{label} <span className="ml-auto text-xs text-muted">{off}</span></> : label;
  return (
    <ContextMenu x={x} y={y} onClose={onClose} minWidth={200}>
      {onPin && (
        <MenuItem onClick={() => { onPin(); onClose(); }}>
          <span>📌</span> Pin
        </MenuItem>
      )}
      {onDetails && (
        <MenuItem onClick={() => { onDetails(); onClose(); }}>
          <span>🔎</span> Details
        </MenuItem>
      )}
      {msg && (
        <>
          {/* At once: the toast says it is done and offers Undo, so no second message here. */}
          <MenuItem disabled={!!off || (!!running && running !== "timeout")} onClick={() => run("timeout", () => modBanAtOnce(msg, mins))}>
            <span>⏱</span> {senderItem("timeout", `Time out ${timeoutLabel(mins)}`, "Timing out…")}
          </MenuItem>
          <MenuItem
            disabled={!!off || (!!running && running !== "purge")}
            className="text-red-300! hover:bg-red-900/30!"
            onClick={() => { if (armed !== "purge") { setArmed("purge"); return; } run("purge", () => modPurge(msg)); }}
          >
            <span>🧹</span> {senderItem("purge", armed === "purge" ? "Confirm purge (24h)?" : "Purge last 24h", "Removing…")}
          </MenuItem>
          <MenuItem disabled={!!off || (!!running && running !== "ban")} className="text-red-300! hover:bg-red-900/30!" onClick={() => run("ban", () => modBanAtOnce(msg))}>
            <span>🔨</span> {senderItem("ban", "Ban", "Banning…")}
          </MenuItem>
          {refused && (
            <p role="alert" className="px-4 pb-2 text-xs text-red-300 max-w-64">{refused}</p>
          )}
          {!inModPanel && target && (
            <MenuItem onClick={() => { onClose(); dispatchClaimable("bb:open-modpanel", { target: msg.matrixId ?? msg.canonicalId ?? "" }); }}>
              <span>🛡</span> Open in mod panel
            </MenuItem>
          )}
        </>
      )}
      {onReport && (
        <MenuItem onClick={() => { onClose(); onReport(); }}>
          <span>🚩</span> Report
        </MenuItem>
      )}
      {onDelete && (
        <MenuItem
          className="text-red-300! hover:bg-red-900/30! border-t border-edge"
          // Two-step, like MsgContextMenu: a mod delete removes a viewer's
          // message everywhere. The arm changes the VISIBLE label.
          onClick={() => {
            if (!confirmDelete) { setConfirmDelete(true); return; }
            onDelete();
            onClose();
          }}
        >
          <span>🗑</span> {confirmDelete ? "Confirm delete?" : "Delete (mod)"}
        </MenuItem>
      )}
    </ContextMenu>
  );
}
