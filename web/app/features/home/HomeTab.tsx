"use client";

import { useContext, useState } from "react";
import { HomeLayoutSeedContext } from "./HomeLayoutSeed";
import { useOwnFacts } from "./useOwnFacts";
import type { HomePayload } from "@/app/lib/homePayload";
import { flushSettingsSave } from "@/app/lib/settingsSave";
import { useHomeData } from "./useHomeData";
import { useHomeLayout } from "./useHomeLayout";
import { homeChoicesOf } from "./widgetLayout";
import { choicesQuery } from "@/app/lib/homeChoices";
import { HomeView, type HomeViewProps } from "./HomeView";
import type { HomeEditor } from "./EditLayout";

type HomeTabProps = Omit<HomeViewProps, "data" | "loading" | "error" | "layout" | "editor"> & {
  /** The host's "this pane is on screen" — polling runs only then. */
  active: boolean;
  /** The body the server rendered with, so the first frame is the page. */
  initial?: HomePayload | null;
};

/** The registry tab's content: the poll, the viewer's layout and Edit layout, plus the page. Both
 *  hosts render this. */
export function HomeTab({ active, initial = null, ...view }: HomeTabProps) {
  const home = useHomeLayout(view.signedIn);
  // The person's choices ride the request (task 102): a new choice asks again at once.
  const { data, loading, error } = useHomeData(active, initial, choicesQuery(homeChoicesOf(home.layout)));
  const [editing, setEditingState] = useState(false);
  const editor: HomeEditor = {
    editing,
    // Leaving Edit layout sends the account's copy now rather than after the save's pause.
    setEditing: (on) => { setEditingState(on); if (!on && view.signedIn) void flushSettingsSave(); },
    update: home.update,
    reset: home.reset,
    saveForEveryone: home.saveForEveryone,
    clearSite: home.clearSite,
    hasOwn: home.hasOwn,
    siteSet: home.siteSet,
    isAdmin: home.isAdmin && view.signedIn,
    signedIn: view.signedIn,
    save: () => { if (view.signedIn) void flushSettingsSave(); },
  };
  // The own card's Mod panel and Admin panel rows: one source, the card draws them from these two
  // flags and its height counts them (ownPanelRows, cardRows.ts).
  const ownPanels = { mod: view.signedIn && home.isMod, admin: view.signedIn && home.isAdmin };
  const { platforms: signInPlatforms, ownFacts: seedFacts = null } = useContext(HomeLayoutSeedContext);
  const own = useOwnFacts(seedFacts, view.signedIn ? view.signedInAs ?? null : null);
  return <HomeView data={data} loading={loading} error={error} active={active} layout={home.layout} editor={editor} ownPanels={ownPanels} signInPlatforms={signInPlatforms} ownFacts={own.facts} onOwnLines={own.report} {...view} />;
}
