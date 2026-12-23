"use client";

import { useEffect, useState, type ReactNode } from "react";
import { getJson } from "@/app/lib/http";
import nextDynamic from "next/dynamic";
import { Card, Window } from "@/app/components/chrome";
import ProfileEditor from "@/app/components/ProfileEditor";
import LinkedAccountsInline from "@/app/components/LinkedAccountsInline";
import PresenceStatusPicker from "@/app/components/PresenceStatusPicker";
import { useMatrixIdentity } from "@/app/lib/MatrixClientContext";
import { useEncryptionStatus } from "@/app/lib/useEncryptionStatus";
import { SETUP_ENCRYPTION } from "@/app/lib/encryptionWords";
import { useNarrowViewport } from "@/app/lib/useNarrowViewport";
import { bumpAvatarVersion, patchProfileCardMe } from "@/app/lib/profileCardPrefetch";
import { useSignupProgress } from "./useSignupProgress";
import { OwnCard, type OwnSections } from "./OwnCard";

// The sign-up steps: after the first sign-in the
// left column walks the person through linking platforms, making the profile
// theirs and securing DMs. Every step embeds the account card's own page body —
// nothing here is a second editor. Steps 4 (looks) and 6 (questions) keep their
// numbers and are skipped over while they have no content.
//
// Step 5 mounts MatrixSettings — the same useMatrixEncryptionSetup machine the
// account card's Devices & Security page runs — through next/dynamic only, so
// the SDK never joins the front page's static import graph, and only when the
// person taps into it (mounting MatrixSettings boots the client). A device whose encryption is
// already set up (the encryption verdict is green — the sign-in pop-up did it) is not asked again:
// step 5 says it is done.
const MatrixSettings = nextDynamic(() => import("@/app/components/MatrixSettings"), { ssr: false });

/** @test-only the step list is used in this file; the test pins it so a new slice adds its step here, not in prose. */
export const SHIPPED_STEPS = [2, 3, 5] as const;
type Shipped = (typeof SHIPPED_STEPS)[number];

/** The steps this install walks: "Link your platforms" only when there is a platform to link — an
 *  install with none would open on the panel's "No platforms configured yet." dead end.
 *  @test-only used by SignedInColumn below; exported so the skip is pinned by its test. */
export function stepsFor(platforms: boolean): readonly Shipped[] {
  return platforms ? SHIPPED_STEPS : SHIPPED_STEPS.filter((s) => s !== 2);
}

/** @test-only used by SignedInColumn below; exported so the skip-over rule (4 → 5, 6 → done) is pinned by its test. */
export function nextShipped(step: number, steps: readonly Shipped[] = SHIPPED_STEPS): Shipped | "done" {
  return steps.find((s) => s > step) ?? "done";
}
/** @test-only used by SignedInColumn below; exported so the Back rule (the first step has none) is pinned by its test. */
export function prevShipped(step: number, steps: readonly Shipped[] = SHIPPED_STEPS): Shipped | null {
  const before = steps.filter((s) => s < step);
  return before.length ? before[before.length - 1]! : null;
}
/** A stored step this install does not walk (4, 6 — or 2 with no platform) shows the next one. */
function shownStep(step: number, steps: readonly Shipped[]): Shipped {
  if ((steps as readonly number[]).includes(step)) return step as Shipped;
  const next = nextShipped(step, steps);
  return next === "done" ? 5 : next;
}

/** Whether this install has a platform to link (configured or waiting on its keys), from the
 *  account panel's own route. undefined = not answered yet; a failed answer keeps the step. */
function usePlatformsToLink(ask: boolean): boolean | undefined {
  const [answer, setAnswer] = useState<boolean | undefined>(undefined);
  useEffect(() => {
    if (!ask) return;
    let cancelled = false;
    getJson<{ configuredPlatforms?: string[] }>("/api/account-links", { cache: "no-store" })
      .then((d) => { if (!cancelled) setAnswer((d.configuredPlatforms?.length ?? 0) > 0); })
      .catch(() => { if (!cancelled) setAnswer(true); });
    return () => { cancelled = true; };
  }, [ask]);
  return answer;
}

const TITLES: Record<Shipped, string> = { 2: "Link your platforms", 3: "Make it yours", 5: "Secure your DMs" };
const BTN = "px-3 py-1.5 rounded-md bg-surface-3 hover:bg-surface-5 text-sm text-strong";

/** "Make it yours": the account card's own profile editor and status picker — step 3 of the walk
 *  and the own card's Edit profile both draw this, so there is one editor. */
function ProfileFields({ matrixId }: { matrixId: string }) {
  return (
    <>
      {/* onBack fires only when the name is saved unchanged — a no-op here;
          the host's own Next / Done moves on. */}
      <ProfileEditor
        matrixId={matrixId}
        onBack={() => {}}
        onAvatarChanged={() => { bumpAvatarVersion(); window.dispatchEvent(new Event("bb:avatar-changed")); }}
        onBannerChanged={(mxc) => patchProfileCardMe(matrixId, { bannerMxc: mxc })}
      />
      <PresenceStatusPicker />
    </>
  );
}

/** The own card's Edit profile, in the card's place: the editor and one way back (Done). Not a
 *  sign-up step — no counter, no platforms, no encryption — and it never writes the sign-up
 *  progress: before task 100, Edit moved a finished person back into the walk (k, 2026-11-20:
 *  "stuck at Step 2 of 3 ... as if you're a first-time user again"). */
function ProfileEdit({ matrixId, onDone }: { matrixId: string; onDone: () => void }) {
  return (
    <Card data-profile-edit>
      <div className="flex flex-col gap-3 min-w-0">
        {/* No heading of its own: the editor's first line already says "Edit profile". */}
        <ProfileFields matrixId={matrixId} />
        <footer className="flex items-center gap-2 pt-1">
          <button type="button" onClick={onDone} className={`font-semibold ${BTN}`}>Done</button>
        </footer>
      </div>
    </Card>
  );
}

/** @test-only rendered by SignedInColumn below; exported so each step's copy and buttons render under test without the identity context. */
export function StepView({ step, matrixId, encryptionReady = false, steps = SHIPPED_STEPS, onNext, onBack, onSkipAll }: {
  step: Shipped; matrixId: string; onNext: () => void; onBack: () => void; onSkipAll: () => void;
  /** The steps this install walks (stepsFor). */
  steps?: readonly Shipped[];
  /** This device's encryption is already set up (the sign-in pop-up did it): step 5 says so and
   *  asks nothing again. */
  encryptionReady?: boolean;
}) {
  const [security, setSecurity] = useState(false);
  // The host picks the presentation: on a phone the security
  // window is a task PANEL inside the Home pane (its WindowLayerTarget), never
  // a body-level dialog covering the whole screen; desktop's dock pane has no
  // target, so a dialog there — as the forum composer does.
  const narrow = useNarrowViewport();
  const idx = steps.indexOf(step) + 1;
  return (
    <Card data-signup-step={step}>
      <div className="flex flex-col gap-3 min-w-0">
        <header>
          <p className="text-2xs text-muted">Step {idx} of {steps.length}</p>
          <h2 className="text-base font-semibold text-strong">{TITLES[step]}</h2>
        </header>

        {step === 2 && (
          <>
            <LinkedAccountsInline />
          </>
        )}

        {step === 3 && <ProfileFields matrixId={matrixId} />}

        {step === 5 && encryptionReady && (
          <p className="text-xs text-secondary" data-encryption-ready>
            Encryption is already set up on this device — your DMs are end-to-end encrypted. Nothing to do here.
          </p>
        )}

        {step === 5 && !encryptionReady && (
          <>
            <p className="text-xs text-secondary">You see the recovery key once: save it, or old DMs can&apos;t be read on a new device.</p>
            <button type="button" onClick={() => setSecurity(true)} className={`self-start font-semibold ${BTN}`}>
              {SETUP_ENCRYPTION}
            </button>
            {security && (
              <Window presentation={narrow ? "panel" : "dialog"} kind="task" name="Security" title="Devices & Security" onClose={() => setSecurity(false)} width={480}>
                <MatrixSettings onEncryptionChange={(s) => window.dispatchEvent(new CustomEvent("bb:encryption-status", { detail: s }))} />
              </Window>
            )}
          </>
        )}

        <footer className="flex items-center gap-2 pt-1">
          {prevShipped(step, steps) !== null && (
            <button type="button" onClick={onBack} className={BTN}>Back</button>
          )}
          <button type="button" onClick={onNext} className={`font-semibold ${BTN}`}>
            {step === 5 ? "Done" : "Next"}
          </button>
          <button type="button" onClick={onSkipAll} className="ml-auto text-2xs text-muted hover:text-strong">Skip setup</button>
        </footer>
      </div>
    </Card>
  );
}

/** What the signed-in own card is right now (task 102: Home draws the card in its cell, and the
 *  profile editor or a sign-up step ABOVE the grid at full width, the card's cell left out
 *  meanwhile): `view` null = nothing yet (no identity, or step 2 waiting for its answer). */
export type OwnColumn = { view: null | "card" | "edit" | "steps"; node: ReactNode };

export function useOwnColumn(active: boolean, serverId: string | null, shape?: OwnSections): OwnColumn {
  // The server's answer until the browser's own arrives (the same session, asked again): the card
  // is in the first paint instead of pushing Home down when it lands (task 65).
  const { matrixId: resolved, identityKnown } = useMatrixIdentity();
  const matrixId = identityKnown ? resolved : serverId;
  const { step, setStep } = useSignupProgress(active, !!matrixId);
  // Green = this device is cross-signed: the sign-in pop-up already set encryption up.
  const { verdict } = useEncryptionStatus();
  const walking = step !== undefined && step !== "done";
  const platforms = usePlatformsToLink(active && !!matrixId && walking);
  // Edit profile on the card: held here only, never in the sign-up progress (a reload is the card).
  const [editing, setEditing] = useState(false);
  if (!matrixId) return { view: null, node: null };
  // Not asked yet → the card (never a flash of steps over it); done → the card, or its editor.
  if (step === undefined || step === "done") {
    if (editing) return { view: "edit", node: <ProfileEdit matrixId={matrixId} onDone={() => setEditing(false)} /> };
    return { view: "card", node: <OwnCard matrixId={matrixId} onEdit={() => setEditing(true)} shape={shape} /> };
  }
  // Step 2 waits for the answer: never a flash of "Link your platforms" on an install with none.
  if (platforms === undefined && shownStep(step ?? 2, SHIPPED_STEPS) === 2) return { view: null, node: null };
  const steps = stepsFor(platforms !== false);
  const shown = shownStep(step ?? 2, steps);
  return {
    view: "steps",
    node: (
      <StepView
        step={shown}
        steps={steps}
        matrixId={matrixId}
        encryptionReady={verdict === "green"}
        onNext={() => setStep(nextShipped(shown, steps))}
        onBack={() => { const p = prevShipped(shown, steps); if (p !== null) setStep(p); }}
        onSkipAll={() => setStep("done")}
      />
    ),
  };
}

/** The whole signed-in own column on its own: the card, its editor, or the step the person is on.
 *  @test-only HomeView splits it (useOwnColumn: the card in its cell, the rest above the grid);
 *  task 100's tests mount the column whole, as a person meets it. */
export function SignedInColumn({ active, serverId = null }: { active: boolean; serverId?: string | null }) {
  return <>{useOwnColumn(active, serverId).node}</>;
}
