"use client";

import { useCallback, useState } from "react";
import { useChatSocket, type ChatSocketEvent } from "./useChatSocket";
import { keepIfEqual } from "./stableState";
import type { Sponsor } from "./sponsorClock";

// Fund the Night: the live sponsor credit pool. ONE frame feeds this —
// `sponsorState` (sponsors.js `buildFrame()`) — carrying the whole pool,
// sorted biggest weight first.
//
// A single-frame `useChatSocket` wrapper hook that opens its own subscription, so it is
// called once per page: today only by the credit overlay (CreditOverlay.tsx). Never call
// it from something mounted per row; hoist it into a Provider, as BadgesContext.tsx does.
//
// keepIfEqual: the sponsor pool resyncs on a heartbeat even when unchanged
// (sponsors.js's own change-detection is bucketed, and JSON.parse always
// mints a fresh array/objects regardless) — without this every context
// consumer would re-render on each ~60s resync for nothing, the same class of
// cost BadgesContext's own keepIfEqual comment documents.

const INITIAL: Sponsor[] = [];

export function useSponsorState(): Sponsor[] {
  const [sponsors, setSponsors] = useState<Sponsor[]>(INITIAL);

  const onEvent = useCallback((data: ChatSocketEvent) => {
    if (data.type === "sponsorState") {
      setSponsors(keepIfEqual(Array.isArray(data.sponsors) ? data.sponsors : []));
    }
  }, []);

  useChatSocket(onEvent);

  return sponsors;
}
