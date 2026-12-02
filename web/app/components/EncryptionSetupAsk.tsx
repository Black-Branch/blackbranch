"use client";

import { useState } from "react";
import { dispatchClaimable } from "@/app/lib/claimableEvent";
import { lsGet, lsSet } from "@/app/lib/safeLocalStorage";
import { useClientValue } from "@/app/lib/useClientState";
import { markNudgeAnswered, useNudgeSlotInline } from "@/app/lib/nudgeSlot";
import { SETUP_ENCRYPTION } from "@/app/lib/encryptionWords";

// The encryption ask (task 62). It appears where it is needed — at the top of an encrypted
// conversation, when THIS device is not set up — never as a card over the page: the old one sat over
// the channel list on every visit, and on Devices & Security over the page's own button.
//
// The first time, the full ask: why it matters, "Later" and "Set up encryption". Answered (either
// button), one line with the same button: the conversation still says it, it no longer explains.
// The answer is this browser's (the key below — the same one the old card's "Later" wrote, so
// someone who dismissed that is not asked again); a write the storage refuses still holds for the
// visit (nudgeSlot's markNudgeAnswered). It is one of the first-run prompts (nudgeSlot.ts): while
// another one is on screen, only the line shows.
//
// Who is asked is the caller's verdict (useEncryptionStatus, remembered before Matrix has checked):
// a device that was set up is never asked; an unknown verdict asks nothing.

/** @test-only outside this file: the test reads what an answer writes. */
export const ENCRYPTION_ASKED_KEY = "bb_secure_dismissed";

export function EncryptionSetupAsk({ compact = false }: {
  /** One line only, never the full ask (the small DM window). */
  compact?: boolean;
}) {
  const stored = useClientValue(() => !!lsGet(ENCRYPTION_ASKED_KEY), true);
  const [answeredNow, setAnsweredNow] = useState(false);
  const full = useNudgeSlotInline("secure-account", !compact && !stored && !answeredNow);

  function answer() {
    lsSet(ENCRYPTION_ASKED_KEY, "1");
    markNudgeAnswered("secure-account");
    setAnsweredNow(true);
  }
  function setUp() {
    // dispatchClaimable: the account card's host opens straight onto Devices & Security
    // (useUserMenuEvents); its one-host guard reads defaultPrevented, which only a cancelable
    // event carries.
    dispatchClaimable("bb:open-account-settings");
    answer();
  }

  const button = (
    <button
      type="button"
      onClick={setUp}
      className="shrink-0 px-2.5 py-1 text-xs font-semibold text-on-accent rounded-md hover:brightness-110 transition-all"
      style={{ backgroundColor: "var(--accent)" }}
    >
      {SETUP_ENCRYPTION}
    </button>
  );

  if (!full) {
    return (
      <div data-encryption-banner="" data-encryption-ask="line"
        className="mx-2 mt-1 min-h-7 px-3 py-1 rounded-md flex items-center gap-2 text-xs bg-yellow-900/20 border border-yellow-700/30 text-yellow-300/90">
        <span aria-hidden>🔒</span>
        <span className="flex-1 min-w-0">This device isn&apos;t set up for encryption yet.</span>
        {button}
      </div>
    );
  }

  return (
    <div data-encryption-banner="" data-encryption-ask="full"
      className="mx-2 mt-1 px-3 py-2.5 rounded-lg border bg-yellow-900/15"
      style={{ borderColor: "rgb(251 191 36 / 0.25)" }}>
      <div className="flex items-start gap-2.5">
        <span aria-hidden className="text-amber-300 text-base leading-none mt-0.5">🔒</span>
        <div className="min-w-0 flex-1">
          <p className="text-sm text-strong font-medium">{SETUP_ENCRYPTION}</p>
          <p className="text-2xs text-secondary leading-snug mt-0.5">
            This conversation is end-to-end encrypted. Set up encryption and{" "}
            <span className="text-body">save your recovery key</span> — it’s the only way to read
            your encrypted history if you sign in on a new device. You’ll also verify this device so
            others know it’s really you.
          </p>
        </div>
      </div>
      <div className="flex justify-end gap-2 mt-2">
        <button type="button" onClick={answer}
          className="px-3 py-1 text-xs text-secondary hover:text-strong hover:bg-surface-1 rounded-md transition-colors">
          Later
        </button>
        {button}
      </div>
    </div>
  );
}
