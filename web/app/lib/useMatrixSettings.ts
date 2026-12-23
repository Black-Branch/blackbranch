import { useEffect, useState, useCallback, useRef } from "react";
import { CryptoEvent } from "matrix-js-sdk/lib/crypto-api";
import { ClientEvent } from "matrix-js-sdk/lib/client";
import type { MatrixEvent } from "matrix-js-sdk";
import { useMatrixClient } from "@/app/lib/MatrixClientContext";
import {
  getOwnIdentity,
  refreshOwnIdentityFromServer,
  useTimers,
} from "@/app/lib/matrixCrypto";
import type { Device, EncryptionFlow } from "@/app/lib/matrixCrypto";
import { useMatrixVerification } from "@/app/lib/useMatrixVerification";
import { useMatrixEncryptionSetup } from "@/app/lib/useMatrixEncryptionSetup";
import { getJson } from "@/app/lib/http";
import { deviceTrust, needsAttention } from "@/app/lib/deviceTrust";

// Re-export the shared types so existing consumers keep importing them from here.
export type { Device, RestoreProgress, VerifyPhase, EncryptionFlow } from "@/app/lib/matrixCrypto";

export function useMatrixSettings({
  onEncryptionChange,
  consumeVerification = true,
}: {
  onEncryptionChange?: (status: "green" | "yellow" | "red") => void;
  /** Whether this mount takes an incoming verification request (moves it into
   *  its own state and acks the provider). Devices & Security renders the
   *  request, so it consumes; a mount that only reads flowState — the
   *  "Secure your account" nudge — must pass false, or the request vanishes
   *  into a hook with no UI for it. */
  consumeVerification?: boolean;
}) {
  const { client, status, pendingVerification, clearPendingVerification, retry } = useMatrixClient();
  const currentDeviceId = client?.getDeviceId() ?? null;

  // ── Device list ─────────────────────────────────────────────────────────────

  const [devices, setDevices] = useState<Device[] | null>(null);
  const [accountUrl, setAccountUrl] = useState<string | null>(null);
  const [siteDevices, setSiteDevices] = useState<ReadonlySet<string>>(() => new Set());
  const [removing, setRemoving] = useState<string | null>(null);
  const [removeErrors, setRemoveErrors] = useState<Record<string, string>>({});

  // ── Cross-signing status ────────────────────────────────────────────────────
  // crossSigningOk = the published identity cross-signs THIS device. That is
  // the only definition of "verified" — local private-key caches
  // (isCrossSigningReady) can be true while the server has nothing, which is
  // how a broken setup once showed a false green.

  const [crossSigningOk, setCrossSigningOk] = useState<boolean | null>(null);
  const [hasServerIdentity, setHasServerIdentity] = useState<boolean | null>(null);
  const [fourSExists, setFourSExists] = useState<boolean | null>(null);
  const [backupActive, setBackupActive] = useState<boolean | null>(null);

  const flowState: EncryptionFlow =
    status !== "ready" || crossSigningOk === null || hasServerIdentity === null || fourSExists === null
      ? "checking"
      : hasServerIdentity
        ? (crossSigningOk ? "verified" : "restore")
        : fourSExists
          ? "orphaned"
          : "setup";

  // Shared transient-timer scheduler (cleared on unmount), handed to the
  // verification + encryption-setup sub-hooks.
  const schedule = useTimers();

  // ── Cross-signing status check ──────────────────────────────────────────────

  // The local trust read is a snapshot of the last device-list update the
  // OlmMachine saw, and this client's MemoryStore sync never replays history —
  // a signature added to this device while the tab was closed is invisible to
  // it (a device the server had signed would show "Device not verified", with
  // no Verify button and a false "stale" verdict on restore). When the server
  // has an identity that doesn't trust us, ask it once per mount before
  // publishing the verdict. Once: a genuinely untrusted device must not fire a
  // /keys/query on every UserTrustStatusChanged re-check.
  const refreshedOwnIdentityRef = useRef(false);

  const checkCrossSigningStatus = useCallback(async () => {
    if (status !== "ready" || !client) return;
    const crypto = client.getCrypto?.();
    if (!crypto) { setCrossSigningOk(false); setHasServerIdentity(false); return; }

    let ownIdentity = await getOwnIdentity(crypto);
    let trusted = ownIdentity != null
      ? await ownIdentity.trustsOurOwnDevice().catch(() => false)
      : false;
    const ownUserId = client.getUserId();
    if (ownIdentity != null && !trusted && ownUserId && !refreshedOwnIdentityRef.current) {
      refreshedOwnIdentityRef.current = true;
      await refreshOwnIdentityFromServer(crypto, ownUserId);
      ownIdentity = await getOwnIdentity(crypto);
      trusted = ownIdentity != null
        ? await ownIdentity.trustsOurOwnDevice().catch(() => false)
        : false;
    }
    // Read before any verdict is published, so the card never renders an untrusted device with
    // the secret-storage answer still missing (it showed "Enter recovery key" for a moment on an
    // account that has no recovery key).
    const defaultKeyId = await client.secretStorage.getDefaultKeyId().catch(() => null);
    setHasServerIdentity(ownIdentity != null);
    setCrossSigningOk(trusted);
    setFourSExists(defaultKeyId != null);

    const backupVersion = await crypto.getActiveSessionBackupVersion().catch(() => null);
    setBackupActive(backupVersion != null);
  }, [status, client]);

  // Microtask defer keeps the sync no-crypto branch's setStates out of the effect pass.
  useEffect(() => { Promise.resolve().then(checkCrossSigningStatus); }, [checkCrossSigningStatus]);

  useEffect(() => {
    if (status !== "ready" || !client) return;
    const userId = client.getUserId();
    const handler = (changedUserId: string) => {
      if (changedUserId === userId) checkCrossSigningStatus();
    };
    // The secret-storage pointer is read from the synced account data, and the first sync after a
    // reload can carry an older one (measured on the throwaway: a reload seconds after a refused
    // Start fresh got the deleted key, and the emptied pointer in the next sync). Read again when
    // the pointer changes.
    const onAccountData = (event: MatrixEvent) => {
      if (event.getType() === "m.secret_storage.default_key") checkCrossSigningStatus();
    };
    client.on(CryptoEvent.UserTrustStatusChanged, handler);
    client.on(ClientEvent.AccountData, onAccountData);
    return () => {
      client.off(CryptoEvent.UserTrustStatusChanged, handler);
      client.off(ClientEvent.AccountData, onAccountData);
    };
  }, [status, client, checkCrossSigningStatus]);

  // Traffic light: fires whenever verification state or device list changes.
  useEffect(() => {
    if (crossSigningOk === null || devices === null) return;
    if (!crossSigningOk) { onEncryptionChange?.("red"); return; }
    const now = Date.now();
    const hasOtherIssues = devices.some((d) => needsAttention(d, currentDeviceId, now));
    onEncryptionChange?.(hasOtherIssues ? "yellow" : "green");
  }, [crossSigningOk, devices, currentDeviceId, onEncryptionChange]);

  // ── Device fetch ────────────────────────────────────────────────────────────

  useEffect(() => {
    getJson<{ devices?: Device[]; accountUrl?: string; siteDevices?: unknown }>("/api/matrix/devices")
      .then((d) => {
        setSiteDevices(new Set(Array.isArray(d.siteDevices) ? d.siteDevices.filter((x): x is string => typeof x === "string") : []));
        setDevices(d.devices?.map((dev: Device) => ({ ...dev, verified: null })) ?? []);
        if (d.accountUrl) setAccountUrl(d.accountUrl);
      })
      .catch(() => setDevices([]));
  }, []);

  useEffect(() => {
    if (status !== "ready" || !client || !devices) return;
    const crypto = client.getCrypto?.();
    const userId = client.getUserId();
    if (!crypto || !userId) return;
    // The account's own key list, fetched fresh: the site's own announcements session (the server's
    // id) is spared only while it has no keys; every other device is judged as before.
    void crypto.getUserDeviceInfo([userId], true)
      .then((m) => new Set(m.get(userId)?.keys() ?? []), () => null)
      .then((known) => deviceTrust(devices.map((d) => d.device_id), known, currentDeviceId,
        async (id) => (await crypto.getDeviceVerificationStatus(userId, id).catch(() => null))?.crossSigningVerified ?? false, siteDevices))
      .then((map) => {
        setDevices((prev) => (prev ? prev.map((d) => (d.device_id in map ? { ...d, ...map[d.device_id] } : d)) : prev));
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on devices?.LENGTH, never on `devices`: this effect WRITES devices (setDevices below mints a new array), so listing the array itself is an unconditional infinite loop. Verification status is fetched once per device list, which is what the length identifies
  }, [status, client, devices?.length]);

  // ── SAS verification + recovery/setup flows (extracted) ─────────────────────

  const verification = useMatrixVerification({
    client,
    // Your own devices only; another person's request is the person-to-person prompt's.
    kind: "self",
    pendingVerification,
    clearPendingVerification,
    checkCrossSigningStatus,
    schedule,
    consume: consumeVerification,
  });

  const encryptionSetup = useMatrixEncryptionSetup({
    client,
    status,
    flowState,
    checkCrossSigningStatus,
    schedule,
  });

  // ── Device removal ──────────────────────────────────────────────────────────

  async function removeDevice(deviceId: string) {
    setRemoving(deviceId);
    setRemoveErrors((prev) => { const n = { ...prev }; delete n[deviceId]; return n; });
    try {
      const res = await fetch(`/api/matrix/devices/${encodeURIComponent(deviceId)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        setDevices((prev) => prev?.filter((d) => d.device_id !== deviceId) ?? null);
      } else {
        setRemoveErrors((prev) => ({ ...prev, [deviceId]: "requires-reauth" }));
      }
    } catch {
      setRemoveErrors((prev) => ({ ...prev, [deviceId]: "failed" }));
    } finally {
      setRemoving(null);
    }
  }

  const sorted = devices
    ? [...devices].sort((a, b) => {
        if (a.device_id === currentDeviceId) return -1;
        if (b.device_id === currentDeviceId) return 1;
        return (b.last_seen_ts ?? 0) - (a.last_seen_ts ?? 0);
      })
    : null;

  return {
    // status
    status,
    retry,
    currentDeviceId,
    crossSigningOk,
    hasCrossSigningKeys: hasServerIdentity, // server-published identity (UI prop name kept)
    flowState,
    backupActive,
    // The account has a recovery key (secret storage, read from the server's account data).
    fourSExists,
    checkCrossSigningStatus,
    // SAS
    ...verification,
    // recovery key + setup (incl. verifyPending)
    ...encryptionSetup,
    // devices
    sorted,
    removing,
    removeErrors,
    removeDevice,
    accountUrl,
  };
}

export type MatrixSettingsState = ReturnType<typeof useMatrixSettings>;
