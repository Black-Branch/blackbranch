"use client";

import ProfileCardBody from "@/app/components/ProfileCardBody";
import { dispatchClaimable } from "@/app/lib/claimableEvent";
import type { PageKey } from "@/app/lib/accountPages";

// Home's signed-in own card: the account card's own root page,
// mounted here — one card, never a second implementation. Its rows open the
// account card on that page through the user-menu hub (useUserMenuEvents.ts),
// exactly as the chat-bar avatar would; Edit opens the profile editor in place.
const OPEN: Partial<Record<PageKey, string>> = {
  security: "bb:open-account-settings",
  accounts: "bb:open-linked-accounts",
  appearance: "bb:open-chat-appearance",
  support: "bb:open-support",
  store: "bb:open-store",
};

/** Home's own card: its sections and their folds (task 102, HomeView). Absent = today's card. */
export type OwnSections = { sections: { stats: boolean; status: boolean; account: "open" | "half" | "none"; mod: boolean; admin: boolean }; onFold: (key: "t" | "s" | "a", folded: boolean) => void;
  /** The card reports what it draws (its bio line, its read line): Home counts its rows from it. */
  onLines?: (lines: { bio: boolean; read: boolean }) => void };

export function OwnCard({ matrixId, onEdit, shape }: { matrixId: string; onEdit: () => void; shape?: OwnSections }) {
  const navigate = (key: PageKey) => {
    if (key === "edit") return onEdit();
    const event = OPEN[key];
    if (event) dispatchClaimable(event);
  };
  return (
    // On Home its panel IS its cell, as every card's is: its rows are counted exactly from its parts
    // (cardRows.ts), and what is left (under one row) is taken by its banner, which grows. The frame
    // is the Home card's own (Widget's Card, flush while open).
    <div className={shape ? "flex-1 flex flex-col" : undefined}>
      <ProfileCardBody
        matrixId={matrixId}
        onNavigate={navigate}
        onOpenMod={() => { dispatchClaimable("bb:open-modpanel"); }}
        foldRows
        sections={shape?.sections}
        onFold={shape?.onFold}
        onLines={shape?.onLines}
      />
    </div>
  );
}
