"use client";

// The one tab layout (tabLayout.ts), read and written by both tab hosts — the
// row under the video (BottomDock) and the side panel's bar (ChatSidebar) —
// through one localStorage key, so a move between them is a single write and
// both rows re-render from it. Per device, like the armed lists it replaces:
// a phone's row and a computer's two rows are layouts of a screen, not of a
// person, and the server render draws the default (as the armed lists did).

import { useCallback } from "react";
import { lsGet } from "./safeLocalStorage";
import { useLocalStorageString } from "./useClientState";
import { narrowViewportNow } from "./useNarrowViewport";
import { defaultLayout, groupOf, readLayout, writeLayout, type TabKey, type TabLayout } from "./tabLayout.ts";

const LAYOUT_KEY = "tab_layout";
const LEGACY_DOCK_KEY = "dock_armed";
const LEGACY_CHAT_KEY = "chat_armed";

/** The stored layout, read now (event handlers decide by it at dispatch time). */
function readStoredLayout(): TabLayout {
  return readLayout(lsGet(LAYOUT_KEY), lsGet(LEGACY_DOCK_KEY), lsGet(LEGACY_CHAT_KEY));
}

export function useTabLayout() {
  const [raw, setRaw] = useLocalStorageString(LAYOUT_KEY);
  const [legacyDock] = useLocalStorageString(LEGACY_DOCK_KEY);
  const [legacyChat] = useLocalStorageString(LEGACY_CHAT_KEY);
  const layout = readLayout(raw, legacyDock, legacyChat);
  /** This device had a layout (or an old armed list) before — the one-time arms need it. */
  const hadStored = raw !== null || legacyDock !== null || legacyChat !== null;
  // Read-modify-write against STORAGE, not this render's copy: two hosts can
  // write in one commit (each host's one-time arm), and the second must see
  // the first's write.
  const update = useCallback((fn: (l: TabLayout) => TabLayout) => {
    setRaw(writeLayout(fn(readStoredLayout())));
  }, [setRaw]);
  return { layout, hadStored, update };
}

/** Settings › Site & bars › Tabs › Reset tab layout. */
export function useResetTabLayout(): () => void {
  const [, setRaw] = useLocalStorageString(LAYOUT_KEY);
  return useCallback(() => setRaw(writeLayout(defaultLayout())), [setRaw]);
}

/**
 * Which host shows `key` right now: on a phone the chat bar (the only row);
 * on a computer the side panel when the layout keeps the tab there, else the
 * row under the video (which also arms a tab that is in neither). A deep link
 * to a tab is claimed by that host only.
 */
export function tabHostFor(key: TabKey): "dock" | "chat" {
  if (narrowViewportNow()) return "chat";
  return groupOf(readStoredLayout(), key, "desk") === "side" ? "chat" : "dock";
}

/** Home's headline asks the host that holds News to open it on that story (detail: the RssItem). */
export const OPEN_NEWS_STORY_EVENT = "bb:open-news-story";
