// The money journal's contract between the host command, the bundle and the services (task 79;
// config/money-journal.mjs has the format, stream-api/money-hold.db.test.js runs it against a real
// database, install/update.test.cases.mjs runs the updater's side, install/bundle.test.mjs the router's).
//   • the host command and the services agree on the marker's name and the line formats the replay
//     reads (two runtimes, no shared import: only a scan sees them drift);
//   • exactly stream-api and the site keep, each in its own folder, mounted from money-journal/<it>,
//     with the door's folder read-only — and the folder is outside everything the backup reads and the
//     restore writes (the snapshot's edge: a rollback can never erase a kept line);
//   • an install updating from 0.1.0-preview.5 (its published updater, which no release can change)
//     never closes a door nor writes the marker, so nothing is ever held there: the release's services
//     process every event as they always did.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..");
const read = (p) => readFileSync(path.join(repo, p), "utf8");
const { MONEY_JOURNAL } = await import(pathToFileURL(path.join(repo, "config/money-journal.mjs")).href);
const bb = read("install/blackbranch");
const compose = read("install/compose.yaml");

/** One service's block of compose.yaml (to the next service at two spaces' indent). */
function service(name) {
  const m = compose.match(new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [a-z][a-z0-9-]*:\\n|\\nnetworks:)`));
  assert.ok(m, `no ${name} service in compose.yaml`);
  return m[1];
}
const services = [...compose.slice(compose.indexOf("\nservices:\n"), compose.indexOf("\nnetworks:\n")).matchAll(/\n {2}([a-z][a-z0-9-]*):\n/g)].map((m) => m[1]);

test("the host command and the services agree: the marker's name and the formats the replay reads", () => {
  assert.equal(bb.match(/^MONEY_JOURNAL_MARKER=(\S+)$/m)?.[1], MONEY_JOURNAL.MARKER);
  assert.deepEqual((bb.match(/^MONEY_JOURNAL_READS="([0-9 ]+)"$/m)?.[1] ?? "").split(" ").map(Number), MONEY_JOURNAL.READS);
  assert.ok(MONEY_JOURNAL.READS.includes(MONEY_JOURNAL.V), "this release reads what it writes");
  assert.deepEqual(bb.match(/^MONEY_JOURNAL_SERVICES=\(([^)]*)\)$/m)?.[1].split(" "), ["stream-api", "web"]);
  // The folders belong to the account both services run as (task 97: app_uid, one for the two — the
  // site reads stream-api's counts, mode 600); service-account.test.mjs pins the account itself.
  assert.match(bb, /money_journal_dirs\(\) \{\n {2}local svc top uid\n {2}uid=\$\(app_uid\) \|\| return 1\n/);
  assert.match(bb, /chown "\$uid:\$uid" "\$top\/\$svc"/);
  const docker = read("install/Dockerfile");
  for (const target of ["stream-api", "web"]) {
    const block = docker.slice(docker.indexOf(`AS ${target}\n`), docker.indexOf("\nFROM ", docker.indexOf(`AS ${target}\n`)) + 1 || undefined);
    assert.match(block, /\nUSER 60790:60790\n/, `${target} runs as the services' own account`);
  }
  for (const svc of ["stream-api", "web"]) assert.match(service(svc), /\n {4}user: "\$\{BB_APP_UID:\?/, `${svc}: one account for both`);
});

test("exactly stream-api and the site keep: each its own lines' folder and counts' folder, the door read-only; the site reads stream-api's COUNTS only, never its lines; nobody else mounts either", () => {
  assert.ok(services.length >= 12, `vacuity: ${services.length} services read`);
  const mounts = (svc) => [...service(svc).matchAll(/\n {6}- (\S+)/g)].map((m) => m[1]);
  for (const svc of ["stream-api", "web"]) {
    const s = service(svc);
    assert.match(s, /\n {6}BB_DOOR_DIR: \/door\n/, `${svc}: the door folder`);
    assert.match(s, /\n {6}BB_MONEY_JOURNAL_DIR: \/money-journal\n/, `${svc}: its journal folder`);
    assert.match(s, /\n {6}BB_MONEY_STATUS_DIR: \/money-status\n/, `${svc}: its counts' folder`);
    const m = mounts(svc);
    assert.ok(m.includes("./door:/door:ro"), `${svc}: the door, read-only`);
    assert.ok(m.includes(`./money-journal/${svc}:/money-journal`), `${svc}: its OWN lines`);
    assert.ok(m.includes(`./money-status/${svc}:/money-status`), `${svc}: its OWN counts`);
    // The only journal lines a service is given are its own: no mount of the folder above them, nor
    // of another service's.
    const lines = m.filter((x) => x.startsWith("./money-journal"));
    assert.deepEqual(lines, [`./money-journal/${svc}:/money-journal`], `${svc} is given journal lines that are not its own: ${lines.join(", ")}`);
  }
  const web = mounts("web").filter((x) => x.startsWith("./money-status"));
  assert.deepEqual(web.sort(), ["./money-status/stream-api:/money-status-stream-api:ro", "./money-status/web:/money-status"], "the site: its counts, and stream-api's read-only");
  assert.match(service("web"), /\n {6}BB_MONEY_STATUS_PEER_DIR: \/money-status-stream-api\n/);
  assert.deepEqual(mounts("stream-api").filter((x) => x.startsWith("./money-status")), ["./money-status/stream-api:/money-status"], "stream-api reads no other counts");
  for (const svc of services.filter((s) => !["stream-api", "web"].includes(s))) {
    assert.doesNotMatch(service(svc), /money-journal|money-status|BB_MONEY_/, `${svc} touches the money journal`);
  }
});

test("each service's journal key (should-fix 2): its own folder, read-only, through a group of its own that no other service has; nothing else mounts a key", () => {
  const gids = (bb.match(/^MONEY_KEY_GIDS=\(([^)]*)\)$/m)?.[1] ?? "").split(" ");
  const svcs = bb.match(/^MONEY_JOURNAL_SERVICES=\(([^)]*)\)$/m)?.[1].split(" ") ?? [];
  assert.equal(gids.length, svcs.length);
  assert.equal(new Set(gids).size, gids.length, "one group per service");
  svcs.forEach((svc, i) => {
    const s = service(svc);
    assert.match(s, new RegExp(`\\n {4}group_add: \\["${gids[i]}"\\]\\n`), `${svc}: its key's group`);
    assert.match(s, new RegExp(`\\n {6}- \\./money-key/${svc}:/run/money-key:ro\\n`), `${svc}: its own key, read-only`);
    assert.match(s, /\n {6}BB_MONEY_KEY_FILE: \/run\/money-key\/key\n/);
    // The env line and its one mount (both ends): nothing more.
    assert.equal((s.match(/money-key/g) ?? []).length, 3, `${svc} mounts only its own key`);
  });
  for (const svc of services.filter((x) => !svcs.includes(x))) assert.doesNotMatch(service(svc), /money-key|group_add: \["6079/, `${svc} is given a journal key`);
});

test("the snapshot's edge: the backup reads, and the restore writes, nothing of the money journal — a rollback cannot erase a kept line", () => {
  for (const svc of ["backup", "backup-verify", "backup-restore"]) {
    const s = service(svc);
    const mounts = [...s.matchAll(/\n {6}- (\S+)/g)].map((m) => m[1].split(":")[0]);
    assert.ok(mounts.length >= 5, `vacuity: ${svc}'s mounts were read`);
    for (const m of mounts) assert.ok(!/money-journal|money-status|money-key/.test(m) && m !== "." && m !== "./", `${svc} mounts ${m}`);
  }
  // What a snapshot holds: the databases' dumps and the install's own files (.env, matrix/, cloudflared/),
  // and Synapse's data; what a restore puts back is exactly those (install/backup/run.sh).
  const run = read("install/backup/run.sh");
  assert.match(run, /r_err restore "\$SNAP_ID" --target \/scratch\/r --include \/bb\/db --include \/bb\/home >\/dev\/null/);
  assert.match(run, /r_err restore "\$SNAP_ID" --target \/ --include \/bb\/synapse >\/dev\/null/);
  // The journal's folder is none of what the backup mounts from the install: .env, matrix/, cloudflared/.
  const home = [...service("backup").matchAll(/\n {6}- \.\/([^:]+):\/bb\/home/g)].map((m) => m[1]);
  assert.deepEqual(home.sort(), [".env", "cloudflared", "matrix"]);
});

test("from 0.1.0-preview.5 (its published updater): no door, no marker — nothing is ever held, every event is processed as before", () => {
  const p5 = read("install/fixtures/preview5/blackbranch");
  assert.ok(p5.length > 50_000, "vacuity: the published command was read");
  assert.doesNotMatch(p5, /door\/closed|DOOR_DIR=|door\/journal|MONEY_JOURNAL/, "preview.5 would close a door or write the marker");
  // …and this release's services hold only on the marker (config/money-journal.mjs writeFormat).
  const fs = { existsSync: (f) => f.endsWith("/closed"), readFileSync: () => { throw Object.assign(new Error("no marker"), { code: "ENOENT" }); } };
  assert.equal(MONEY_JOURNAL.writeFormat({ fs, path, doorDir: "/door" }), null, "a closed door with no marker holds nothing");
});
