"use client";

import { useEffect, useRef, useState } from "react";
import type { MatrixClient, Room } from "matrix-js-sdk";
import { getMemberDisplayName } from "@/app/lib/matrixDisplay";
import { senderLabel } from "@/app/lib/discordSender";
import { formatDiscordTime, snippet } from "@/app/lib/textFormat";
import { searchRoom, searchScope, SCOPE_WORDS, type SearchHit } from "@/app/lib/roomSearch";
import { BarButton } from "@/app/components/chrome";

// Search of this room, opened from the header's search button: a panel over the timeline, the same
// shape as the pinned-messages panel. It says what it searches (the server for an unencrypted
// room; this device's loaded messages for an encrypted one) and a hit jumps to the message.

export function RoomSearch({
  client,
  room,
  open,
  onClose,
  onJump,
}: {
  client: MatrixClient | null;
  room: Room;
  /** Owned by the header's search button. */
  open: boolean;
  onClose: () => void;
  /** Resolves true when the row is on screen; false when it is too far back. */
  onJump: (eventId: string) => Promise<boolean>;
}) {
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // A search answered after the room changed (or a newer search) is dropped.
  const seq = useRef(0);
  const [roomKey, setRoomKey] = useState(room.roomId);
  if (roomKey !== room.roomId) {
    setRoomKey(room.roomId);
    setTerm("");
    setHits(null);
    setBusy(false);
    setNotice(null);
  }
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { seq.current++; }, [room.roomId]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Stop here so an enclosing window does not also close on the same key.
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  const scope = searchScope(room);

  const run = async () => {
    if (!client || !term.trim()) return;
    const mine = ++seq.current;
    setBusy(true);
    setNotice(null);
    try {
      const found = await searchRoom(client, room, term);
      if (mine === seq.current) setHits(found);
    } catch (e) {
      console.warn("[Matrix] room search failed", e);
      if (mine === seq.current) { setHits(null); setNotice("Search didn't work. Try again."); }
    } finally {
      if (mine === seq.current) setBusy(false);
    }
  };

  const jump = async (id: string) => {
    setNotice(null);
    const ok = await onJump(id);
    if (ok) onClose();
    else setNotice("That message is deleted or too far back to jump to.");
  };

  return (
    <div className="absolute top-1 right-2 left-2 sm:left-auto sm:w-96 max-h-[60%] overflow-y-auto z-20 rounded-lg bg-raised border border-edge-strong shadow-lg">
      <div className="box-content flex items-center gap-2 h-9 pl-3 border-b border-edge">
        <span className="flex-1 text-xs font-medium text-body">Search this room</span>
        <BarButton size="touch" icon={<span className="text-xs">✕</span>} label="Close search" onClick={onClose} />
      </div>
      <form className="px-3 pt-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <input ref={inputRef} type="search" data-room-search="" value={term} onChange={(e) => setTerm(e.target.value)}
          placeholder="Search messages" aria-label="Search this room" enterKeyHint="search"
          className="h-9 w-full rounded bg-surface-2 px-2 text-sm text-body placeholder:text-muted outline-none focus-visible:outline focus-visible:outline-edge-bright" />
      </form>
      <p data-search-note="" className="px-3 pt-1.5 pb-1 text-2xs text-muted">{SCOPE_WORDS[scope]}</p>
      {notice && <p className="px-3 py-1.5 text-2xs text-muted">{notice}</p>}
      {busy && <p className="px-3 py-1.5 text-2xs text-muted">Searching…</p>}
      {!busy && hits?.length === 0 && <p className="px-3 py-2 text-2xs text-muted">No messages found.</p>}
      {hits?.map((h) => (
        <button key={h.eventId} type="button" data-search-hit={h.eventId} onClick={() => void jump(h.eventId)}
          className="block w-full text-left px-3 py-2 hover:bg-surface-2 border-t border-edge">
          <div className="text-2xs text-muted truncate">
            <span className="text-body-dim font-medium">{senderLabel(getMemberDisplayName(room, h.sender), h.sender).label}</span>{" "}
            {formatDiscordTime(new Date(h.ts))}
          </div>
          <div className="text-xs text-body line-clamp-3 [overflow-wrap:anywhere]">{snippet(h.body, 160)}</div>
        </button>
      ))}
    </div>
  );
}
