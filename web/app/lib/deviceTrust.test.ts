// Settings › Devices: ONLY the site's own announcements session (the server's kept id for this
// account, and no keys) is spared "unverified" and the yellow light. Any other keyless device —
// what a session made with a stolen password or token looks like — still flags, and so does one
// that copies the announcements prefix or name. The wiring is read from source.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./testSource.ts";
import { deviceTrust, needsAttention } from "./deviceTrust.ts";

const verifiedOf = async (id: string) => id === "PHONE";
const KEYS = new Set(["BROWSER", "PHONE", "LAPTOP"]);
const SITE = new Set(["BBANNOUNCEKEPTKEPTX"]);
const NOW = Date.parse("2026-11-10T00:00:00Z");
const flags = async (id: string, known: ReadonlySet<string> | null = KEYS, site = SITE) => {
  const t = (await deviceTrust(["BROWSER", id], known, "BROWSER", verifiedOf, site))[id]!;
  return needsAttention({ device_id: id, ...t }, "BROWSER", NOW);
};

test("the site's own announcements session (the server's kept id, no keys) is quiet", async () => {
  const t = await deviceTrust(["BROWSER", "BBANNOUNCEKEPTKEPTX"], KEYS, "BROWSER", verifiedOf, SITE);
  assert.deepEqual(t.BBANNOUNCEKEPTKEPTX, { verified: null, siteOwn: true });
  assert.equal(await flags("BBANNOUNCEKEPTKEPTX"), false);
});

test("another keyless device on the same account still flags — a stolen password's session looks exactly so", async () => {
  assert.equal(await flags("NEWKEYLESS"), true);
  assert.deepEqual((await deviceTrust(["BROWSER", "NEWKEYLESS"], KEYS, "BROWSER", verifiedOf, SITE)).NEWKEYLESS, { verified: false, siteOwn: false });
});

test("a device that merely copies the announcements prefix (or name) still flags: only the server's kept id is spared", async () => {
  assert.equal(await flags("BBANNOUNCEIMPOSTORX"), true);
  assert.equal(await flags("BBANNOUNCEKEPTKEPTX", KEYS, new Set()), true, "no kept session for this account: nothing is spared");
});

test("the kept id WITH keys is judged like any other device; an empty, failed or partial key read spares nothing", async () => {
  assert.equal(await flags("BBANNOUNCEKEPTKEPTX", new Set([...KEYS, "BBANNOUNCEKEPTKEPTX"])), true);
  for (const known of [null, new Set<string>(), new Set(["PHONE"])]) assert.equal(await flags("BBANNOUNCEKEPTKEPTX", known), true, String(known && [...known]));
});

test("the light otherwise as before: unverified or stale turns it yellow, a verified recent one and this device do not", () => {
  const old = NOW - 40 * 24 * 3600_000;
  assert.equal(needsAttention({ device_id: "LAPTOP", verified: false }, "BROWSER", NOW), true);
  assert.equal(needsAttention({ device_id: "OLD", verified: true, last_seen_ts: old }, "BROWSER", NOW), true);
  assert.equal(needsAttention({ device_id: "PHONE", verified: true, last_seen_ts: NOW }, "BROWSER", NOW), false);
  assert.equal(needsAttention({ device_id: "BROWSER", verified: false }, "BROWSER", NOW), false);
});

test("wiring: the server names the kept device for THIS account only; the hook passes it on; no Verify on the site's own", () => {
  const route = stripComments(readFileSync(join(process.cwd(), "app/api/matrix/devices/route.ts"), "utf8"));
  assert.match(route, /siteDevices: siteOwnDevices\(mx\.matrixId\)/);
  const own = stripComments(readFileSync(join(process.cwd(), "app/lib/announce/announceSnapshot.ts"), "utf8"));
  assert.match(own, /id && id\.userId === matrixId \? \[id\.deviceId\] : \[\]/);
  const hook = stripComments(readFileSync(join(process.cwd(), "app/lib/useMatrixSettings.ts"), "utf8"));
  assert.match(hook, /crypto\.getUserDeviceInfo\(\[userId\], true\)/);
  assert.match(hook, /deviceTrust\(devices\.map\(\(d\) => d\.device_id\), known, currentDeviceId,[^]*?, siteDevices\)/);
  assert.match(hook, /devices\.some\(\(d\) => needsAttention\(d, currentDeviceId, now\)\)/);
  const list = stripComments(readFileSync(join(process.cwd(), "app/components/MatrixSettings/DeviceSection.tsx"), "utf8"));
  assert.match(list, /d\.siteOwn \?/);
  assert.match(list, /d\.verified === false && !d\.siteOwn && p\.verifyPhase === "idle"/);
  assert.match(list, /export function DeviceSection/);
});
