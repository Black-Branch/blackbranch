"use client";
// Settings › Site & bars › Tabs: puts every tab back where it starts — the row under the video,
// the side panel and the phone's bar (app/lib/tabLayout.ts defaultLayout). The tabs themselves
// move by drag or by each tab's menu (right-click, a touch hold, Shift+F10).
import { useState } from "react";
import { useResetTabLayout } from "@/app/lib/useTabLayout";
import { Row } from "./SettingsControls";

const BTN = "h-5 px-2 rounded text-xs bg-surface-2 text-body hover:bg-surface-3 outline-none focus-visible:ring-1 focus-visible:ring-edge-bright disabled:opacity-50";

export default function TabLayoutPanel() {
  const reset = useResetTabLayout();
  const [done, setDone] = useState(false);
  return (
    <Row label={done ? "Tabs are back where they start" : "Where the tabs sit"}>
      <button type="button" className={BTN} onClick={() => { reset(); setDone(true); }}>
        Reset tab layout
      </button>
    </Row>
  );
}
