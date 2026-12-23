"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { dispatchClaimable } from "@/app/lib/claimableEvent";
import { httpsLink } from "@/app/lib/donateTarget";
import type { SupportOutside } from "@/app/lib/useUserMenuEvents";

// The player's one Support button (k, 2026-12-13): what its click does. StreamView hosts the guest
// window this opens; the signed-in window is the user menu's (bb:open-support, the whole window).
// The streamer's outside links travel with it: the window shows a link for a section it cannot
// offer in place (the donate link only on a site with no provider — `donateUrl` is then that link;
// with a provider it is the site's own /donate, which is not an outside link).
export function useSupportEntry({ isSignedIn, donateUrl, subscribeUrl }: {
  isSignedIn: boolean;
  /** donateTarget's answer: /donate with a provider, else the outside https link, else null. */
  donateUrl: string | null;
  /** money.subscribeUrl, "" when unset. */
  subscribeUrl: string;
}) {
  const router = useRouter();
  const [guestOpen, setGuestOpen] = useState(false);
  const outside: SupportOutside = { donation: httpsLink(donateUrl), subscribe: httpsLink(subscribeUrl) };
  // Never a button that leads to "Billing isn't configured" (donateTarget.ts's rule): a guest needs
  // somewhere to tip (a provider, or the outside donate link) or the outside subscribe link; signed
  // in, the window always holds the store's row, as the old store circle always showed.
  const leads = isSignedIn || donateUrl !== null || outside.subscribe !== null;
  return {
    outside,
    guestOpen,
    closeGuest: () => setGuestOpen(false),
    /** null: nothing to open on this install for this viewer — no button. */
    open: !leads ? null : () => {
      // Guests can DONATE — /api/billing/donate takes a null matrix_id by design
      // (site.donations.matrix_id is nullable): the guest window offers the tip,
      // and one line to sign in for the rest.
      if (!isSignedIn) { setGuestOpen(true); return; }
      // dispatchClaimable, not a bare CustomEvent: the hub's one-host guard
      // reads defaultPrevented, which only a cancelable event carries
      // (useUserMenuEvents.ts). No section: the whole window.
      dispatchClaimable("bb:open-support", { outside });
    },
    // The guest window's sign-in line: subscribing, gifting and the store need an account. Parks
    // WHY, so the first signed-in UserMenu mount reopens the flow instead of dropping the viewer on
    // the home page to hunt for the button; `push`, so Back returns to the stream.
    signIn() {
      sessionStorage.setItem("bb_pending-support", "subscribe");
      router.push("/auth/signin");
    },
  };
}
