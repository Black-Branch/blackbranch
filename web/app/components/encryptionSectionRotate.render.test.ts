// Settings › Encryption on a verified device, RENDERED: the recovery-key button follows the
// SERVER's secret storage, never this device's local backup state (encryption audit 2026-09-20,
// finding B — "Generate a recovery key" on a device that merely had not loaded the backup invited
// people to replace a backup full of history), and the reset says what it costs.
//
// Run: systemd-run --user --scope -p MemoryMax=8G node --test app/components/encryptionSectionRotate.render.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { dom, React, act } from "../lib/testDom.ts";
import { installResizeObserverStub } from "../lib/testTsx.ts";

installResizeObserverStub();
const { EncryptionSection } = await import("./MatrixSettings/EncryptionSection.tsx");
const { createRoot } = await import("react-dom/client");

const noop = () => {};
const anoop = async () => {};
function props(over: Record<string, unknown>) {
  return {
    status: "ready", retry: noop, crossSigningOk: true, hasCrossSigningKeys: true, flowState: "verified",
    backupActive: true, fourSExists: true, verifyPending: false, restoreResult: null,
    showRecoveryKey: false, setShowRecoveryKey: noop, recoveryKeyInput: "", setRecoveryKeyInput: noop,
    recoveryKeyVisible: false, setRecoveryKeyVisible: noop, restoring: false, restoreProgress: null,
    restoreError: null, setRestoreError: noop, restoreNeedsFreshDevice: false, startDeviceOver: anoop,
    applyRecoveryKey: anoop, dismissRecoveryKey: noop, startFreshFromKeyError: noop,
    showSetupFlow: false, setShowSetupFlow: noop, setupStep: null, generatedKey: "", setupError: null,
    setSetupError: noop, keyCopied: false, keyVisible: false, setKeyVisible: noop,
    generateAndSetupEncryption: anoop, rotateRecoveryKey: anoop, finishSetup: anoop, copyKey: anoop,
    resetStep: null, resetApprovalUrl: null, beginStartFresh: anoop, cancelStartFresh: noop,
    ...over,
  };
}

/** Render, click the button whose text is `label`, and return what the click reached. */
function clickButton(over: Record<string, unknown>, label: string) {
  const reached: string[] = [];
  const spy = (name: string) => (...a: unknown[]) => { reached.push(`${name}(${a.map(String).join(",")})`); };
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(EncryptionSection, props({
    beginStartFresh: spy("beginStartFresh"), generateAndSetupEncryption: spy("generateAndSetupEncryption"),
    cancelStartFresh: spy("cancelStartFresh"), setShowSetupFlow: spy("setShowSetupFlow"), ...over,
  }) as never)));
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  assert.ok(button, `no "${label}" button`);
  act(() => { button.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
  act(() => root.unmount());
  host.remove();
  return reached;
}

function render(over: Record<string, unknown>) {
  const host = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(EncryptionSection, props(over) as never)));
  const text = host.textContent ?? "";
  act(() => root.unmount());
  host.remove();
  return text;
}

test("backupActive false still reads 'Rotate recovery key →' while the account has a recovery key", () => {
  const t = render({ backupActive: false, fourSExists: true });
  assert.match(t, /Rotate recovery key →/);
  assert.doesNotMatch(t, /Generate a recovery key/);
  assert.doesNotMatch(t, /No recovery key saved/);
});

test("an account with no recovery key at all is offered one (vacuity: the label does switch)", () => {
  const t = render({ backupActive: false, fourSExists: false });
  assert.match(t, /Generate a recovery key →/);
});

test("the rotate step says its one consequence before Generate: the old key stops working (task 104: one line)", () => {
  const t = render({ showSetupFlow: true });
  assert.match(t, /Your old recovery key stops working\./);
  assert.doesNotMatch(t, /This makes a new recovery key/);
  assert.doesNotMatch(t, /Generate a recovery key/);
});

test("the reset says what it costs: both consequences, and nothing that points at a missing sentence (task 104 fix 1)", () => {
  const t = render({ crossSigningOk: false, flowState: "orphaned" });
  assert.match(t, /Starting fresh: your other devices need verifying again, and messages from before the reset can't be read on new devices\./);
  assert.doesNotMatch(t, /older than this/);
});

// ── "Start fresh": approval before anything is touched ─────────────────────────────────────────

const restoring = { crossSigningOk: false, flowState: "restore", fourSExists: true };

test("Start fresh after its cost opens the approval step; it does not run the reset", () => {
  assert.match(render({ ...restoring, showSetupFlow: true }), /Starting fresh: your other devices need verifying again/);
  const reached = clickButton({ ...restoring, showSetupFlow: true }, "Start fresh");
  assert.deepEqual(reached, ["beginStartFresh()"]);
});

test("'Encryption needs a reset' opens the approval step too; its Start fresh does not run the reset", () => {
  const reached = clickButton({ crossSigningOk: false, flowState: "orphaned" }, "Start fresh");
  assert.deepEqual(reached, ["beginStartFresh()"]);
});

test("the approval step offers the account page, Continue and a Cancel that runs nothing", () => {
  const over = { ...restoring, showSetupFlow: true, resetStep: "approve", resetApprovalUrl: "https://auth.site.test/account?action=x" };
  const t = render(over);
  assert.match(t, /Approve the reset/);
  assert.match(t, /Open account page/);
  assert.doesNotMatch(t, /removed/, "nothing has been removed at this step");
  assert.deepEqual(clickButton(over, "Continue"), ["generateAndSetupEncryption(true)"]);
  assert.deepEqual(clickButton(over, "Cancel"), ["cancelStartFresh()"]);
});

test("a refused reset says the old key and backup are removed, offers Try again, and no Cancel", () => {
  const over = { ...restoring, showSetupFlow: true, resetStep: "refused", resetApprovalUrl: "https://auth.site.test/account?action=x" };
  const t = render(over);
  assert.match(t, /Reset not finished/);
  assert.match(t, /Your old recovery key and backup are removed\./);
  assert.doesNotMatch(t, /Cancel/);
  assert.deepEqual(clickButton(over, "Try again"), ["generateAndSetupEncryption(true)"]);
});

test("an account with an identity but no secret storage is led to Start fresh, not asked for a key", () => {
  const t = render({ ...restoring, fourSExists: false });
  assert.match(t, /No recovery key/);
  assert.match(t, /Start fresh →/);
  assert.doesNotMatch(t, /Enter recovery key/);
  assert.deepEqual(clickButton({ ...restoring, fourSExists: false }, "Start fresh →"), ["setShowSetupFlow(true)"]);
  // Vacuity: with secret storage the key stays the default.
  assert.match(render(restoring), /Enter recovery key/);
});
