// "Start fresh", RUN not scanned: the library's resetEncryption deletes the key backups and
// secret storage BEFORE the cross-signing upload the server refuses until the person approves on
// their account page. So pressing "Start fresh" must touch nothing on the crypto object; Cancel at
// the approval step must never have touched it; Continue runs the reset; and a refusal after
// Continue is shown as what it is (the old key and backup gone), not as "nothing changed".
//
// The crypto stand-in records every method READ on it, so "no call" is checked against a recorder
// that demonstrably records (each "none" is paired with a run where the same recorder fills).
//
// Run: systemd-run --user --scope -p MemoryMax=6G node --test app/lib/useMatrixEncryptionSetup.render.test.ts

import test from "node:test";
import assert from "node:assert/strict";
import { mountHook, serveJson } from "./testDom.ts";
import "./testTsx.ts"; // resolves the hook's "@/" imports
import { CROSS_SIGNING_RESET_STAGE } from "./matrixCrypto.ts";

const { useMatrixEncryptionSetup } = await import("./useMatrixEncryptionSetup.ts");

const ACCOUNT = "https://auth.site.test/account";
const SERVER_URL = `${ACCOUNT}?action=${CROSS_SIGNING_RESET_STAGE}&from=server`;

/** A refusal shaped like MAS's MSC4312 answer to the cross-signing upload. */
function refusal() {
  return Object.assign(new Error("Must be approved"), {
    data: { params: { [CROSS_SIGNING_RESET_STAGE]: { url: SERVER_URL } } },
  });
}

/** A crypto object that records every method read, and runs resetEncryption's upload step through
 *  the hook's callback the way the library does (deletions first, then the guarded upload). */
function standIn() {
  const calls: string[] = [];
  let getCryptoCalls = 0;
  let approved = false;
  const methods: Record<string, (...a: never[]) => unknown> = {
    resetEncryption: async (auth: (make: (body: unknown) => Promise<void>) => Promise<void>) => {
      calls.push("deleteAllKeyBackupVersions", "deleteSecretStorage");
      await auth(async () => { if (!approved) throw refusal(); });
      calls.push("uploadCrossSigning", "resetKeyBackup");
    },
    bootstrapSecretStorage: async (o: { createSecretStorageKey?: () => Promise<unknown> }) => {
      await o.createSecretStorageKey?.();
    },
    crossSignDevice: async () => {},
    getOwnIdentity: async () => ({ trustsOurOwnDevice: async () => true }),
  };
  const crypto = new Proxy({}, {
    get(_t, name: string) {
      calls.push(name);
      return methods[name] ?? (async () => null);
    },
  });
  const client = {
    getCrypto: () => { getCryptoCalls += 1; return crypto; },
    getDeviceId: () => "DEVCASEY",
    getUserId: () => "@casey:site.test",
  };
  return {
    client, calls,
    get getCryptoCalls() { return getCryptoCalls; },
    approve() { approved = true; },
  };
}

async function mount(s: ReturnType<typeof standIn>) {
  let statusChecks = 0;
  const h = await mountHook(() => useMatrixEncryptionSetup({
    client: s.client as never,
    status: "ready",
    flowState: "restore",
    checkCrossSigningStatus: async () => { statusChecks += 1; },
    schedule: (fn, ms) => setTimeout(fn, ms),
  }));
  return { h, get statusChecks() { return statusChecks; } };
}

serveJson({ "m.authentication": { account: ACCOUNT } });

test("pressing Start fresh opens the approval step and touches nothing on the crypto object", async () => {
  const s = standIn();
  const m = await mount(s);
  await m.h.act(() => m.h.current.setShowSetupFlow(true));
  await m.h.act(() => m.h.current.beginStartFresh());
  assert.equal(m.h.current.resetStep, "approve");
  assert.equal(m.h.current.resetApprovalUrl,
    `${ACCOUNT}?action=${CROSS_SIGNING_RESET_STAGE}&device_id=DEVCASEY`,
    "the approval link is built from the site's well-known, for this device");
  assert.equal(s.getCryptoCalls, 0, "getCrypto was asked for before the person continued");
  assert.deepEqual(s.calls, []);

  // Cancel at the approval step: still nothing, ever.
  await m.h.act(() => m.h.current.cancelStartFresh());
  assert.equal(m.h.current.resetStep, null);
  assert.equal(m.h.current.showSetupFlow, false, "Cancel returns to the card");
  assert.deepEqual(s.calls, []);
  assert.equal(s.getCryptoCalls, 0);
  await m.h.unmount();
});

test("Continue after approving runs the reset through to a new recovery key", async () => {
  const s = standIn();
  s.approve();
  const m = await mount(s);
  await m.h.act(() => m.h.current.beginStartFresh());
  await m.h.act(() => m.h.current.generateAndSetupEncryption(true));
  assert.equal(s.calls[0], "resetEncryption", "the reset is the first crypto call");
  assert.ok(s.calls.includes("uploadCrossSigning"));
  assert.ok(s.calls.includes("bootstrapSecretStorage"));
  assert.equal(m.h.current.setupStep, "show_key");
  assert.match(m.h.current.generatedKey, /\S{4} \S{4}/, "a recovery key is shown");
  assert.equal(m.h.current.resetStep, null);
  assert.equal(m.h.current.setupError, null);
  await m.h.unmount();
});

test("a refusal after Continue shows the truthful state, and the retry finishes once approved", async () => {
  const s = standIn();
  const m = await mount(s);
  await m.h.act(() => m.h.current.beginStartFresh());
  await m.h.act(() => m.h.current.generateAndSetupEncryption(true));

  assert.ok(s.calls.includes("deleteSecretStorage"), "the library deleted before the refusal (vacuity)");
  assert.ok(!s.calls.includes("uploadCrossSigning"));
  assert.ok(!s.calls.includes("bootstrapSecretStorage"), "nothing runs past the refusal");
  assert.equal(m.h.current.resetStep, "refused", "not the 'approve' (nothing changed) step");
  assert.equal(m.h.current.resetApprovalUrl, SERVER_URL, "the server's own approval link wins");
  assert.equal(m.h.current.setupError, null);
  assert.equal(m.h.current.setupStep, null);
  assert.ok(m.statusChecks >= 1, "the card re-reads the server after the refusal");

  s.approve();
  await m.h.act(() => m.h.current.generateAndSetupEncryption(true));
  assert.equal(m.h.current.setupStep, "show_key");
  assert.equal(m.h.current.resetStep, null);
  await m.h.unmount();
});
