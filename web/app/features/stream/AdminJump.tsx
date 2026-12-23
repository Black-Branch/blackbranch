"use client";
// A jump from the Stream tab into the Admin Panel at one place. The tab is a streamer's live tool,
// so the jump opens the Admin WINDOW over the stream (the claimable bb:open-adminpanel event, with
// the place — the user-menu hub hosts it) and the stream keeps playing. With no host mounted the
// link does what any link does: the place's address (/admin?at=<id>), the same deep link the
// Admin window's pop-out uses.
import type { ReactNode } from "react";
import Link from "next/link";
import { dispatchClaimable } from "@/app/lib/claimableEvent";
import { adminAtHref } from "@/app/features/instance";

/** The place an `/admin?at=<id>` link names (a server-built setup link). */
export function placeFromAdminHref(href: string): string {
  return new URL(href, "http://site.invalid").searchParams.get("at") ?? "";
}

/** `place` is an Admin Panel place id (`timer`, `doctor`). */
export function AdminJump({ place, className, children }: { place: string; className?: string; children: ReactNode }) {
  return (
    <Link
      href={adminAtHref(place)}
      data-admin-jump={place}
      className={className ?? "underline hover:text-strong"}
      onClick={(e) => {
        // A modified click (new tab, new window) keeps the link's own meaning.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        if (dispatchClaimable("bb:open-adminpanel", { place })) e.preventDefault();
      }}
    >
      {children}
    </Link>
  );
}
