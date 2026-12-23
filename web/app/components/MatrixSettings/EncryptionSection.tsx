"use client";

import type { MatrixSettingsState } from "@/app/lib/useMatrixSettings";
import { Spinner } from "../Spinner";
import { BootSequence } from "@/app/components/chrome";
import { MATRIX_READINESS_KEY } from "@/app/lib/MatrixClientContext";
import { FRESH_DEVICE_ACTION } from "@/app/lib/matrixDeviceKeys";
import { SETUP_ENCRYPTION } from "@/app/lib/encryptionWords";
import { StateLabel } from "../SettingRows";

const MATRIX_BOOT = [MATRIX_READINESS_KEY] as const;
/** What every "Start fresh" costs, said before it runs (task 104 fix 1: both consequences, and no
 *  "this" that points at a sentence no longer there). */
const RESET_COST = "Starting fresh: your other devices need verifying again, and messages from before the reset can't be read on new devices.";

type Props = Pick<
  MatrixSettingsState,
  | "status"
  | "retry"
  | "crossSigningOk"
  | "hasCrossSigningKeys"
  | "flowState"
  | "backupActive"
  | "fourSExists"
  | "verifyPending"
  | "restoreResult"
  | "showRecoveryKey"
  | "setShowRecoveryKey"
  | "recoveryKeyInput"
  | "setRecoveryKeyInput"
  | "recoveryKeyVisible"
  | "setRecoveryKeyVisible"
  | "restoring"
  | "restoreProgress"
  | "restoreError"
  | "setRestoreError"
  | "restoreNeedsFreshDevice"
  | "startDeviceOver"
  | "applyRecoveryKey"
  | "dismissRecoveryKey"
  | "startFreshFromKeyError"
  | "showSetupFlow"
  | "setShowSetupFlow"
  | "setupStep"
  | "generatedKey"
  | "setupError"
  | "setSetupError"
  | "keyCopied"
  | "keyVisible"
  | "setKeyVisible"
  | "generateAndSetupEncryption"
  | "rotateRecoveryKey"
  | "finishSetup"
  | "copyKey"
  | "resetStep"
  | "resetApprovalUrl"
  | "beginStartFresh"
  | "cancelStartFresh"
>;

function KeyDisplay({
  generatedKey,
  keyVisible,
  setKeyVisible,
  keyCopied,
  copyKey,
  finishSetup,
  isNew,
}: {
  generatedKey: string;
  keyVisible: boolean;
  setKeyVisible: (v: boolean) => void;
  keyCopied: boolean;
  copyKey: () => Promise<void>;
  finishSetup: () => Promise<void>;
  isNew: boolean;
}) {
  return (
    <div className="space-y-2">
      <p className="text-xs text-green-400 font-medium">
        {isNew ? "Encryption set up!" : "New recovery key generated"}
      </p>
      {/* The one line where the key is first shown (task 101 review B): it is shown once, and
          losing it loses the encrypted history. The rest is the wiki's. */}
      <p className="text-3xs text-secondary leading-relaxed" data-key-once>
        You see this key once: save it, or old DMs can&apos;t be read on a new device.
      </p>
      <div className="bg-scrim border border-edge rounded-lg px-2.5 py-2 font-mono text-3xs break-all leading-relaxed relative">
        {keyVisible ? (
          <span className="text-body select-all">{generatedKey}</span>
        ) : (
          <span className="text-muted select-none tracking-widest">{"•".repeat(32)}</span>
        )}
        <button
          onClick={() => setKeyVisible(!keyVisible)}
          className="absolute top-1.5 right-1.5 text-3xs px-1.5 py-0.5 rounded bg-surface-2 hover:bg-surface-3 text-muted hover:text-body-dim transition-colors"
        >
          {keyVisible ? "Hide" : "Show"}
        </button>
      </div>
      <div className="flex gap-1.5">
        <button
          onClick={copyKey}
          className="flex-1 text-xs py-1.5 rounded-lg bg-surface-2 hover:bg-surface-3 border border-edge text-body transition-colors"
        >
          {keyCopied ? "Copied!" : "Copy key"}
        </button>
        <button
          onClick={finishSetup}
          className="flex-1 text-xs py-1.5 rounded-lg bg-green-400/15 hover:bg-green-400/25 border border-green-400/25 text-green-300 transition-colors"
        >
          I&apos;ve saved it
        </button>
      </div>
    </div>
  );
}

export function EncryptionSection(p: Props) {
  if (p.crossSigningOk === null) {
    return (
      <div className="px-3 py-2.5 border-b border-edge">
        <p className="text-3xs uppercase tracking-wide text-muted mb-2">Encryption</p>
        {p.status === "ready" ? (
          <p className="text-xs text-muted">Checking…</p>
        ) : (
          // The spoken warmup: the client's own stages, with the retry, in
          // place of a bare "Not connected".
          <BootSequence keys={MATRIX_BOOT} label="Connecting to Matrix" onRetry={p.retry} compact />
        )}
      </div>
    );
  }

  const noKeyToRestore = p.flowState === "restore" && p.fourSExists === false;

  return (
    <div className="px-3 py-2.5 border-b border-edge">
      <p className="text-3xs uppercase tracking-wide text-muted mb-2">Encryption</p>

      {p.crossSigningOk ? (
        // ── Verified branch ────────────────────────────────────────────────
        p.setupStep === "show_key" ? (
          <KeyDisplay
            generatedKey={p.generatedKey}
            keyVisible={p.keyVisible}
            setKeyVisible={p.setKeyVisible}
            keyCopied={p.keyCopied}
            copyKey={p.copyKey}
            finishSetup={p.finishSetup}
            isNew={false}
          />
        ) : p.showSetupFlow ? (
          <div className="space-y-2">
            {!p.setupError ? (
              <>
                {/* The one consequence before Generate (task 104 "stays"): the old key stops working. */}
                <p className="text-3xs text-secondary leading-relaxed" data-rotate-cost="">
                  Your old recovery key stops working.
                </p>
                <div className="flex gap-1.5">
                  <button
                    onClick={() => p.rotateRecoveryKey()}
                    disabled={p.setupStep === "generating"}
                    className="flex-1 text-xs py-1.5 rounded-lg bg-yellow-400/20 hover:bg-yellow-400/30 border border-yellow-400/30 text-yellow-200 transition-colors disabled:opacity-40"
                  >
                    {p.setupStep === "generating" ? "Generating…" : "Generate new key"}
                  </button>
                  <button
                    onClick={() => { p.setShowSetupFlow(false); p.setSetupError(null); }}
                    className="text-xs px-2.5 py-1.5 rounded-lg bg-surface-2 hover:bg-surface-3 text-secondary transition-colors"
                  >
                    Cancel
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="text-3xs text-yellow-400/80">{p.setupError}</p>
                <button
                  onClick={() => { p.setShowSetupFlow(false); p.setSetupError(null); }}
                  className="w-full text-3xs text-muted hover:text-secondary transition-colors"
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        ) : (
          <div>
            <p className="text-xs text-green-400 mb-1">This device is verified</p>
            {p.restoreResult && <p className="text-3xs text-secondary">{p.restoreResult}</p>}
            {/* The account's secret storage (server state), never this device's local backup
                state: a device that had not loaded the backup was offered "Generate". */}
            {p.fourSExists === false && (
              <span className="mt-1 inline-flex" data-no-recovery-key=""><StateLabel tone="warn">No recovery key</StateLabel></span>
            )}
            <button
              onClick={() => p.setShowSetupFlow(true)}
              className="mt-2 text-3xs text-muted hover:text-secondary transition-colors"
            >
              {p.fourSExists === false ? "Generate a recovery key →" : "Rotate recovery key →"}
            </button>
          </div>
        )
      ) : (
        // ── Unverified branch ──────────────────────────────────────────────
        p.resetStep ? (
          // MSC4312 consent. "approve": nothing has been touched yet, so
          // Cancel is true. "refused": the reset ran and the server refused
          // it — the library had already deleted the old backup and 4S — so
          // there is no Cancel, only the retry once approved.
          <div className="space-y-2">
            <p className="text-xs text-yellow-300 font-medium">
              {p.resetStep === "refused" ? "Reset not finished" : "Approve the reset"}
            </p>
            {p.resetStep === "refused" && (
              <p className="text-3xs text-yellow-400/80 leading-relaxed" data-reset-refused="">
                Your old recovery key and backup are removed.
              </p>
            )}
            <p className="text-3xs text-secondary leading-relaxed">
              {p.resetStep === "refused"
                ? "Approve the reset on your account page, then try again."
                : "Approve the reset on your account page, then continue."}
            </p>
            <div className="flex gap-1.5">
              {p.resetApprovalUrl && (
                <a
                  href={p.resetApprovalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="flex-1 text-center text-xs py-1.5 rounded-lg bg-yellow-400/20 hover:bg-yellow-400/30 border border-yellow-400/30 text-yellow-200 transition-colors"
                >
                  Open account page
                </a>
              )}
              <button
                onClick={() => p.generateAndSetupEncryption(true)}
                disabled={p.setupStep === "generating"}
                className="flex-1 text-xs py-1.5 rounded-lg bg-red-900/30 hover:bg-red-900/50 border border-red-500/20 text-red-300 transition-colors disabled:opacity-40"
              >
                {p.setupStep === "generating" ? "Resetting…" : p.resetStep === "refused" ? "Try again" : "Continue"}
              </button>
            </div>
            {p.resetStep === "approve" && (
              <button
                onClick={() => p.cancelStartFresh()}
                disabled={p.setupStep === "generating"}
                className="w-full text-3xs text-muted hover:text-secondary transition-colors disabled:opacity-40"
              >
                Cancel
              </button>
            )}
          </div>
        ) : p.setupStep === "show_key" ? (
          <KeyDisplay
            generatedKey={p.generatedKey}
            keyVisible={p.keyVisible}
            setKeyVisible={p.setKeyVisible}
            keyCopied={p.keyCopied}
            copyKey={p.copyKey}
            finishSetup={p.finishSetup}
            isNew
          />
        ) : p.showSetupFlow ? (
          <div className="space-y-2">
            {!p.setupError ? (
              p.flowState === "setup" ? (
                <>
                  <div className="flex gap-1.5">
                    <button
                      onClick={() => p.generateAndSetupEncryption(false)}
                      disabled={p.setupStep === "generating"}
                      className="flex-1 text-xs py-1.5 rounded-lg bg-yellow-400/20 hover:bg-yellow-400/30 border border-yellow-400/30 text-yellow-200 transition-colors disabled:opacity-40"
                    >
                      {p.setupStep === "generating" ? "Setting up…" : SETUP_ENCRYPTION}
                    </button>
                    <button
                      onClick={() => { p.setShowSetupFlow(false); p.setSetupError(null); }}
                      className="text-xs px-2.5 py-1.5 rounded-lg bg-surface-2 hover:bg-surface-3 text-secondary transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                </>
              ) : (
                // Reached from "No key? Start fresh" — the account HAS an
                // identity, so the honest offer is the reset with its cost
                // stated, never a "set up" that would hit the second-identity
                // guard and error its way here.
                <>
                  <p className="text-3xs text-secondary leading-relaxed">{RESET_COST}</p>
                  <div className="flex gap-1.5">
                    {/* Opens the approval step; no crypto call until Continue. */}
                    <button
                      onClick={() => { void p.beginStartFresh(); }}
                      disabled={p.setupStep === "generating"}
                      className="flex-1 text-xs py-1.5 rounded-lg bg-red-900/30 hover:bg-red-900/50 border border-red-500/20 text-red-300 transition-colors disabled:opacity-40"
                    >
                      Start fresh
                    </button>
                    <button
                      onClick={() => { p.setShowSetupFlow(false); p.setSetupError(null); }}
                      className="text-xs px-2.5 py-1.5 rounded-lg bg-surface-2 hover:bg-surface-3 text-secondary transition-colors"
                    >
                      Cancel
                    </button>
                  </div>
                </>
              )
            ) : (
              <>
                <p className="text-3xs text-yellow-400/80">{p.setupError}</p>
                <p className="text-3xs text-secondary leading-relaxed">{RESET_COST}</p>
                <div className="flex gap-1.5">
                  {p.fourSExists !== false && (
                    <button
                      onClick={() => {
                        p.setShowSetupFlow(false);
                        p.setSetupError(null);
                        p.setShowRecoveryKey(true);
                      }}
                      className="flex-1 text-xs py-1.5 rounded-lg bg-surface-2 hover:bg-surface-3 border border-edge text-body transition-colors"
                    >
                      Enter recovery key
                    </button>
                  )}
                  <button
                    onClick={() => { void p.beginStartFresh(); }}
                    disabled={p.setupStep === "generating"}
                    className="flex-1 text-xs py-1.5 rounded-lg bg-red-900/30 hover:bg-red-900/50 border border-red-500/20 text-red-300 transition-colors disabled:opacity-40"
                  >
                    Start fresh
                  </button>
                </div>
                <button
                  onClick={() => { p.setShowSetupFlow(false); p.setSetupError(null); }}
                  className="w-full text-3xs text-muted hover:text-secondary transition-colors"
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        ) : p.flowState === "orphaned" ? (
          // 4S exists but the server has no published identity — a previous
          // setup was interrupted. The saved recovery key unlocks an identity
          // the server never received, so the only way forward is a reset.
          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <span className="text-yellow-400 text-sm">⚠</span>
              <p className="text-xs text-yellow-300 font-medium">Encryption needs a reset</p>
            </div>
            <p className="text-3xs text-secondary leading-relaxed">{RESET_COST}</p>
            {p.setupError && <p className="text-3xs text-yellow-400/80">{p.setupError}</p>}
            <button
              // Approval first, as every other Start fresh: "orphaned" can be read from a device that has
              // not fetched the account's identity yet, and the reset deletes the backup before the
              // server's refusal.
              onClick={() => { p.setSetupError(null); void p.beginStartFresh(); }}
              disabled={p.setupStep === "generating"}
              className="w-full text-xs py-1.5 rounded-lg bg-red-900/30 hover:bg-red-900/50 border border-red-500/20 text-red-300 transition-colors disabled:opacity-40"
            >
              Start fresh
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {p.verifyPending ? (
              <div className="flex items-center gap-2 py-0.5">
                <Spinner />
                <p className="text-xs text-body-dim">{p.restoreResult ?? "Confirming verification…"}</p>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-1.5">
                  <span className="text-yellow-400 text-sm">⚠</span>
                  <p className="text-xs text-yellow-300 font-medium">
                    {p.flowState === "setup" ? "Encryption not set up" : "Device not verified"}
                  </p>
                </div>

                {/* A restore whose verification never landed. Rendered HERE,
                    outside the key-entry panel: applyRecoveryKey closes that
                    panel on its way out, so an error shown only inside it would
                    be an error nobody sees. */}
                {p.restoreNeedsFreshDevice && p.restoreError && (
                  <div className="space-y-1.5">
                    <p className="text-3xs text-red-400 leading-relaxed">{p.restoreError}</p>
                    <button
                      onClick={p.startDeviceOver}
                      className="w-full text-xs px-2.5 py-1.5 rounded-lg bg-red-900/30 hover:bg-red-900/50 border border-red-500/20 text-red-300 transition-colors"
                    >
                      {FRESH_DEVICE_ACTION} →
                    </button>
                  </div>
                )}

                {!p.showRecoveryKey ? (
                  <div className="space-y-1.5">
                    {noKeyToRestore && (
                      // An identity on the server but no secret storage: no
                      // recovery key can open anything (what an unfinished
                      // Start fresh leaves behind). Lead to finishing the reset.
                      <>
                        <span className="inline-flex" data-no-recovery-key=""><StateLabel tone="warn">No recovery key</StateLabel></span>
                        <button
                          onClick={() => { p.setRestoreError(null); p.setShowSetupFlow(true); }}
                          className="w-full text-xs px-2.5 py-1.5 rounded-lg bg-red-900/30 hover:bg-red-900/50 border border-red-500/20 text-red-300 transition-colors"
                        >
                          Start fresh →
                        </button>
                      </>
                    )}
                    {p.flowState !== "setup" && !noKeyToRestore && (
                      <>
                        <button
                          onClick={() => p.setShowRecoveryKey(true)}
                          className="w-full text-xs px-2.5 py-1.5 rounded-lg bg-yellow-400/10 hover:bg-yellow-400/20 border border-yellow-400/30 text-yellow-300 transition-colors"
                        >
                          Enter recovery key
                        </button>
                        {/* The reset must be reachable WITHOUT a key: gating
                            "Start fresh" behind a typed key's mismatch error
                            would dead-end exactly the person a reset exists for.
                            Restore stays the loud default; this is the quiet way out. */}
                        <button
                          onClick={() => { p.setRestoreError(null); p.setShowSetupFlow(true); }}
                          className="w-full text-3xs text-muted hover:text-secondary transition-colors"
                        >
                          No key? Start fresh →
                        </button>
                      </>
                    )}
                    {p.flowState === "setup" && (
                      <button
                        onClick={() => p.setShowSetupFlow(true)}
                        className="w-full text-xs px-2.5 py-1.5 rounded-lg bg-yellow-400/10 hover:bg-yellow-400/20 border border-yellow-400/30 text-yellow-300 transition-colors"
                      >
                        {SETUP_ENCRYPTION} →
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <div className="relative">
                      <input
                        type={p.recoveryKeyVisible ? "text" : "password"}
                        value={p.recoveryKeyInput}
                        onChange={(e) => {
                          p.setRecoveryKeyInput(e.target.value);
                          p.setRestoreError(null);
                        }}
                        onPaste={() => p.setRecoveryKeyVisible(false)}
                        placeholder="EsT6 2bX9 ..."
                        autoComplete="off"
                        spellCheck={false}
                        className="w-full bg-surface-2 border border-edge rounded-lg text-xs text-strong placeholder:text-muted px-2.5 py-2 pr-12 outline-none focus:border-edge-strong font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => p.setRecoveryKeyVisible(!p.recoveryKeyVisible)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-3xs px-1.5 py-0.5 rounded bg-surface-2 hover:bg-surface-3 text-muted hover:text-body-dim transition-colors"
                      >
                        {p.recoveryKeyVisible ? "Hide" : "Show"}
                      </button>
                    </div>
                    {p.restoreError && (
                      <>
                        <p className="text-3xs text-red-400">{p.restoreError}</p>
                        {(p.restoreError.includes("doesn't match") ||
                          p.restoreError.includes("bad MAC")) && (
                          <button
                            onClick={p.startFreshFromKeyError}
                            className="text-3xs text-muted hover:text-secondary transition-colors"
                          >
                            Key won&apos;t work? Start fresh →
                          </button>
                        )}
                      </>
                    )}
                    {p.restoreProgress && (
                      <p className="text-3xs text-secondary">
                        Importing… {p.restoreProgress.imported} / {p.restoreProgress.total}
                      </p>
                    )}
                    <div className="flex gap-1.5">
                      <button
                        onClick={p.applyRecoveryKey}
                        disabled={p.restoring || !p.recoveryKeyInput.trim()}
                        className="flex-1 text-xs py-1.5 rounded-lg bg-yellow-400/20 hover:bg-yellow-400/30 border border-yellow-400/30 text-yellow-200 transition-colors disabled:opacity-40"
                      >
                        {p.restoring ? "Verifying…" : "Verify this device"}
                      </button>
                      <button
                        onClick={p.dismissRecoveryKey}
                        className="text-xs px-2.5 py-1.5 rounded-lg bg-surface-2 hover:bg-surface-3 text-secondary transition-colors"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {p.restoreResult && (
                  <p className="text-3xs text-secondary">{p.restoreResult}</p>
                )}
              </>
            )}
          </div>
        )
      )}
    </div>
  );
}
