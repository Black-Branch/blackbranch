"use client";

// Admin Panel › Site › Community › Made outside the site (task 85): the bans and rooms the server
// found in the community that the site did not make, each with what the owner can do. The list
// scrolls inside the card, so a long one never pushes the page down. The decisions are
// community/outsideChangesServer.ts's; what they do is the reconciler's (an Unban and an Adopt on its
// next apply run). Every route behind this checks is_admin itself.

import { useState } from "react";
import type { BanGroup, OutsideRoom, OutsideView } from "@/app/lib/community/outsideChanges";
import { StateLabel } from "@/app/components/SettingRows";
import { btn, card, Fold, h2, h3 } from "./parts";

export type Decide = (body: { kind: "ban"; userId: string; decision: "keep" | "unban" | "undo" } | { kind: "room"; roomId: string; decision: "adopt" | "leave_out" | "undo" }) => Promise<boolean>;

/** A room the server knows only by its id (it has no name) says so. */
const roomWords = (r: { roomId: string; label: string }) => (r.label === r.roomId ? `a room with no name (${r.roomId})` : r.label);
const roomsWords = (g: BanGroup) => g.rooms.map(roomWords).join(", ");
const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;

function BanRow({ g, decide, busy }: { g: BanGroup; decide: Decide; busy: boolean }) {
  // Unban asks once: it lets the account back into every room listed.
  const [armed, setArmed] = useState(false);
  return (
    <li className="rounded-lg border border-edge px-3 py-2" data-outside-ban={g.userId}>
      <p className="text-xs text-body font-medium break-all">{g.userId}</p>
      <p className="mt-0.5 text-2xs text-muted break-words">Banned in {n(g.rooms.length, "room", "rooms")}: {roomsWords(g)}</p>
      <div className="mt-1.5 flex flex-wrap gap-2">
        <button type="button" className={btn} disabled={busy} onClick={() => void decide({ kind: "ban", userId: g.userId, decision: "keep" })} data-decide="keep">Keep</button>
        {g.liftable ? (
          <button type="button" className={`${btn} ${armed ? "!border-red-500/40 !text-red-200" : ""}`} disabled={busy} onBlur={() => setArmed(false)}
            onClick={() => { if (!armed) { setArmed(true); return; } setArmed(false); void decide({ kind: "ban", userId: g.userId, decision: "unban" }); }} data-decide="unban">
            {armed ? `Unban in ${n(g.rooms.length, "room", "rooms")}?` : "Unban"}
          </button>
        ) : (
          // The server's community runs are older than this release: they cannot tell these bans apart.
          <span data-no-unban><StateLabel>Needs an update</StateLabel></span>
        )}
      </div>
    </li>
  );
}

function RoomRow({ r, decide, busy }: { r: OutsideRoom; decide: Decide; busy: boolean }) {
  return (
    <li className="rounded-lg border border-edge px-3 py-2" data-outside-room={r.roomId}>
      <p className="text-xs text-body break-all">{roomWords(r)}</p>
      <div className="mt-1.5 flex flex-wrap gap-2">
        <button type="button" className={btn} disabled={busy} onClick={() => void decide({ kind: "room", roomId: r.roomId, decision: "adopt" })} data-decide="adopt">Adopt</button>
        <button type="button" className={btn} disabled={busy} onClick={() => void decide({ kind: "room", roomId: r.roomId, decision: "leave_out" })} data-decide="leave_out">Leave out</button>
      </div>
    </li>
  );
}

export default function OutsideCard({ outside, decide }: { outside: OutsideView | null; decide: Decide }) {
  const [busy, setBusy] = useState(false);
  const run: Decide = async (b) => { setBusy(true); try { return await decide(b); } finally { setBusy(false); } };
  if (!outside) {
    return (
      <section className={card} aria-label="Made outside the site">
        <h2 className={h2}>Made outside the site</h2>
        <p className="mt-1 text-xs text-red-300">The list could not be read just now. Reload the page to try again.</p>
      </section>
    );
  }
  const { open, decided } = outside;
  const waiting = open.bans.length + open.rooms.length;
  const anyDecided = decided.kept.length + decided.unbanning.length + decided.adopting.length + decided.leftOut.length > 0;
  if (!waiting && !anyDecided) return null;
  return (
    <section className={card} aria-label="Made outside the site" data-outside>
      <h2 className={h2}>Made outside the site</h2>
      {/* One box that scrolls: the page never grows with the list. */}
      <div className="mt-2 max-h-[min(24rem,60dvh)] overflow-y-auto overscroll-contain pr-1" data-outside-scroll>
        {open.bans.length > 0 && (
          <div data-outside-group="bans">
            <h3 className={h3}>Bans made outside the site · {n(open.bans.length, "account", "accounts")}</h3>
            <ul className="mt-1.5 space-y-1.5">{open.bans.map((g) => <BanRow key={g.userId} g={g} decide={run} busy={busy} />)}</ul>
          </div>
        )}
        {open.rooms.length > 0 && (
          <div className={open.bans.length ? "mt-3" : ""} data-outside-group="rooms">
            <h3 className={h3}>Rooms not in the panel · {n(open.rooms.length, "room", "rooms")}</h3>
            <ul className="mt-1.5 space-y-1.5">{open.rooms.map((r) => <RoomRow key={r.roomId} r={r} decide={run} busy={busy} />)}</ul>
          </div>
        )}
        {anyDecided && (
          <Fold id="community-outside-decided" summary="Decided">
            {decided.unbanning.map((g) => (
              <p key={`u${g.userId}`} className="text-2xs text-secondary break-words" data-decided="unban">
                <span className="break-all">{g.userId}</span>: unban asked · {roomsWords(g)}
              </p>
            ))}
            {decided.adopting.map((r) => (
              <p key={`a${r.roomId}`} className="text-2xs text-secondary break-words" data-decided="adopt">{roomWords(r)}: adopt asked</p>
            ))}
            {decided.kept.map((g) => (
              <p key={`k${g.userId}`} className="flex flex-wrap items-center gap-2 text-2xs text-secondary" data-decided="keep">
                <span className="min-w-0 break-words"><span className="break-all">{g.userId}</span>: kept as the site&apos;s own, in {roomsWords(g)}.</span>
                <button type="button" className={btn} disabled={busy} onClick={() => void run({ kind: "ban", userId: g.userId, decision: "undo" })}>Undo</button>
              </p>
            ))}
            {decided.leftOut.map((r) => (
              <p key={`l${r.roomId}`} className="flex flex-wrap items-center gap-2 text-2xs text-secondary" data-decided="leave_out">
                <span className="min-w-0 break-words">{roomWords(r)}: left out.</span>
                <button type="button" className={btn} disabled={busy} onClick={() => void run({ kind: "room", roomId: r.roomId, decision: "undo" })}>Undo</button>
              </p>
            ))}
          </Fold>
        )}
      </div>
    </section>
  );
}
