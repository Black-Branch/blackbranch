// Three corrections to what the SDK's encryption engine does on its own:
//  - `refusedKeyUploadFetch` (the client's fetch): a key upload the server refuses with 400 for its
//    one-time keys is marked done instead of re-sent after every sync.
//  - `markTrackedDevicesStale`: the device-list refresh the client calls once per start.
//  - `holdIdleSyncs`: a sync that carries nothing for the engine is not handed to it.
//
// (Until matrix-js-sdk 45 a "sync door" here also wrapped RustCrypto's private receiveSyncChanges:
// the SDK handed each sync's to-device messages to the engine without the key count, which the
// engine read as "the server holds none", and every such sync uploaded 50 more keys. Since 42.4 the
// SDK passes each sync to the engine in ONE call with its count, and the door is gone; measured on
// the throwaway pair, 2026-12-10: no upload after 20 to-device messages or 25 idle syncs.)
//
// Type-only: nothing here imports the SDK, so the shapes are checked against node_modules by
// matrixSyncCrypto.test.ts, which fails when an SDK or engine upgrade changes them.

/** What the SDK's sync loop hands the engine once per sync (RustCrypto.processSyncChanges). */
export type SyncChanges = {
  toDeviceEvents?: unknown[];
  deviceLists?: { changed?: string[]; left?: string[] };
  oneTimeKeysCounts?: Record<string, number>;
  unusedFallbackKeys?: string[];
  useMsc4186?: boolean;
};
type SyncDoor = { processSyncChanges?: (changes: SyncChanges) => Promise<unknown[]> };

/** The one-time keys the engine keeps on the server: below this count it makes and uploads more
 *  (matrix-sdk-crypto generate_one_time_keys_if_needed; pinned by a real engine in the test).
 *  @test-only exported so matrixSyncCrypto.test.ts holds a real engine to this number. */
export const ENGINE_KEEPS_OTKS = 50;

/** The longest an idle client goes without handing the engine a sync. The engine's time-based work
 *  on that call is the fallback key's rotation (a week old) and the verification clean-up: a
 *  request expires after 10 minutes, an emoji comparison after 60 s without a message or 5 minutes
 *  in all, and the engine notices (cancels it, tells the page) only on this call. Five minutes keeps
 *  the expiry of an abandoned request at most half its own length late and the rotation on time;
 *  every live step of a verification is a to-device message, which always passes.
 *  @test-only exported so matrixSyncCrypto.test.ts can move its clock past it. */
export const IDLE_PASS_MS = 5 * 60_000;

const OTK = "signed_curve25519";

/**
 * Hand the engine only the syncs that carry something for it. Since matrix-js-sdk 45.2 the sync
 * loop calls the crypto backend's processSyncChanges once per sync, and the engine then rewrites
 * its whole account record in its store (`core.put`), even for a sync with nothing in it: on a
 * device whose record holds thousands of unused one-time keys that is 0.3 to 2 s on a phone, four
 * times a minute (vault systems/matrix-crypto.md). Wrapped on the backend instance (the sync loop
 * calls it there: client.js `cryptoCallbacks: this.cryptoBackend`), the call passes through when
 * it is this client's first; it carries to-device messages or device-list changes; the key count
 * is missing (sync v2: the engine reads that as none), below what the engine keeps, or not the last
 * one passed (a count at or above the engine's 50 with nothing else changes nothing in it); the
 * unused fallback key types differ from the last passed; or IDLE_PASS_MS has gone by. Otherwise it
 * returns [] — the SDK's "nothing received" — and the engine is not called. onSyncCompleted and the
 * outgoing requests are untouched. Returns false when the backend lacks the method.
 */
export function holdIdleSyncs(crypto: unknown, now: () => number = () => Date.now()): boolean {
  const door = crypto as SyncDoor | null;
  if (!door || typeof door.processSyncChanges !== "function") return false;
  const pass = door.processSyncChanges.bind(door);
  let last: { counts: string; fallback: string; at: number } | null = null;
  door.processSyncChanges = async (changes: SyncChanges) => {
    const count = changes.oneTimeKeysCounts?.[OTK];
    const counts = JSON.stringify(Object.entries(changes.oneTimeKeysCounts ?? {}).sort(([a], [b]) => a.localeCompare(b)));
    const fallback = changes.unusedFallbackKeys === undefined ? "absent" : JSON.stringify([...changes.unusedFallbackKeys].sort());
    const idle = last !== null
      && !changes.toDeviceEvents?.length
      && !changes.deviceLists?.changed?.length && !changes.deviceLists?.left?.length
      && typeof count === "number" && count >= ENGINE_KEEPS_OTKS
      && counts === last.counts && fallback === last.fallback
      && now() - last.at < IDLE_PASS_MS;
    if (idle) return [];
    last = null; // a call that throws is not a call the engine took: the next one passes
    const received = await pass(changes);
    last = { counts, fallback, at: now() };
    return received;
  };
  return true;
}

type DeviceListDoor ={ markAllTrackedUsersAsDirty?: () => Promise<void> };

/**
 * Ask the server again for the devices of everyone the engine tracks. Call once per client start,
 * after the first PREPARED. The client syncs from a MemoryStore, so every start is an initial
 * /sync, which carries no device-list changes, while the engine's device cache persists in
 * IndexedDB: a person who added a device while this page was closed would otherwise never get our
 * room keys on it. (The server still reports a change for a short while after it happens, which
 * hides this on a quick reload.) The method is RustCrypto's, not CryptoApi's — the SDK calls it
 * itself only on sliding sync — so its shape is pinned against node_modules in
 * matrixSyncCrypto.test.ts. Returns false when the backend lacks it.
 */
export async function markTrackedDevicesStale(crypto: unknown): Promise<boolean> {
  const door = crypto as DeviceListDoor | null;
  if (!door || typeof door.markAllTrackedUsersAsDirty !== "function") return false;
  await door.markAllTrackedUsersAsDirty();
  return true;
}

const KEYS_UPLOAD = /\/_matrix\/client\/(?:v3|r0)\/keys\/upload(?:\?|$)/;

/**
 * `fetch` for createClient. The engine keeps a refused key batch unpublished and re-sends the
 * identical signed batch after EVERY sync, for as long as the device has keys on the server. A 400
 * on a batch with one-time keys is the server's final word on that body: it holds too many already
 * (Synapse caps a device at 500, M_TOO_LARGE), or a forked store offers key ids the server already
 * holds with other keys ("One time key … already exists"); re-sending can never change the answer.
 * Synapse refuses the batch at its one-time keys and stores nothing after them, so a fallback key
 * sent beside them (the engine replaces its fallback key once it is a week old) never arrives.
 * So the same body WITHOUT its one-time keys is sent once more and its answer handed back: the
 * device keys and fallback key in it are stored for real, the counts are the server's own, and the
 * engine marks the batch done (matrix-sdk-crypto's receive_keys_upload_response: shared, every key
 * in it published) and moves on; the refused one-time keys are simply never handed out. Refused
 * again, or any other status or body, the original answer stands.
 */
export function refusedKeyUploadFetch(base: typeof fetch = (...a) => globalThis.fetch(...a)): typeof fetch {
  return async (input, init) => {
    const res = await base(input, init);
    if (res.status !== 400 || (init?.method ?? "GET").toUpperCase() !== "POST") return res;
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!KEYS_UPLOAD.test(url) || typeof init?.body !== "string") return res;
    let sent: Record<string, unknown>;
    try { sent = JSON.parse(init.body) as Record<string, unknown>; } catch { return res; }
    if (sent === null || typeof sent !== "object") return res;
    const { one_time_keys: refused, ...rest } = sent;
    if (refused === null || typeof refused !== "object" || Object.keys(refused).length === 0) return res;
    const counts = await base(input, { ...init, body: JSON.stringify(rest) }).catch(() => null);
    if (!counts?.ok) return res;
    console.warn("[Matrix] the server refused a one-time-key batch (400); the rest of it sent alone, the batch marked done");
    return counts;
  };
}
