"use client";
import { createContext, useMemo, useState, type ReactNode } from "react";
import type { MeFacts } from "./cardRows";

// What the server knew about Home's layout when it drew the page: the site's (instance key
// home.layout) and this browser's own (the home_grid cookie, else the one from before the grid —
// homeLayoutCookie.ts). The first
// client frame reads these, so it draws exactly what the server drew; after that the browser's
// own copy (localStorage, synced per device class) is the truth. `setSite` is an admin's "Use
// for everyone" showing at once on their own page; `isAdmin` (the page's own session read)
// decides whether Edit layout offers it — the server checks again on the write.
export type HomeLayoutSeedValue = {
  site: string | null;
  mine: string | null;
  isAdmin: boolean;
  /** Passes the moderator gate (the own card then has a Mod panel row: its height counts it). */
  isMod?: boolean;
  /** The platforms this install has set up, as the page read them (the sign-in card's marks at
   *  first paint); undefined = not given. */
  platforms?: readonly string[] | null;
  /** What the own card drew on this browser's last load (the layout cookie's facts); null = unknown. */
  ownFacts?: MeFacts | null;
  setSite: (v: string | null) => void;
};

export const HomeLayoutSeedContext = createContext<HomeLayoutSeedValue>({ site: null, mine: null, isAdmin: false, setSite: () => {} });

export function HomeLayoutSeed({ site, mine, isAdmin, isMod = false, platforms, ownFacts = null, children }: { site: string | null; mine: string | null; isAdmin: boolean; isMod?: boolean; platforms?: readonly string[] | null; ownFacts?: MeFacts | null; children?: ReactNode }) {
  const [siteNow, setSite] = useState(site);
  const value = useMemo(() => ({ site: siteNow, mine, isAdmin, isMod, platforms, ownFacts, setSite }), [siteNow, mine, isAdmin, isMod, platforms, ownFacts]);
  return <HomeLayoutSeedContext.Provider value={value}>{children}</HomeLayoutSeedContext.Provider>;
}
