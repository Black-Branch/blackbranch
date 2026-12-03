// The media janitor (install/ooye/janitor.js; task 78 round 5, the lead's decision): the one program
// that holds the homeserver admin token, run here for real — its own process, on a unix socket,
// against a stand-in of Synapse's admin media API in its real shapes (the janitor itself is run
// against a real Synapse by web/app/lib/forumMirror/mediaJanitor.hs.test.ts) — and the image and the
// bundle's compose file read for who may read that token: the janitor's own user alone, never the
// bridge's; and the janitor is never handed the bridge's own tokens.
// The vacuity anchor is at the END of this file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { standIn } from "./scratch-home.mjs";
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync, statSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

const JANITOR = path.join(import.meta.dirname, "ooye", "janitor.js");
const TOKEN = "janitor-token-" + "z".repeat(40);
const SERVER = "example.test";
const GHOST = "@_ooye_casey:example.test";
const T = { timeout: 30_000 };

function fakeSynapse() {
  const state = { media: {}, calls: [] };
  const srv = createServer((req, res) => {
    const m = /^\/_synapse\/admin\/v1\/media\/([^/]+)\/([^/]+)$/.exec(req.url);
    const reply = (s, j) => { res.writeHead(s, { "Content-Type": "application/json" }); res.end(JSON.stringify(j)); };
    if (!m) return reply(404, { errcode: "M_UNRECOGNIZED" });
    state.calls.push({ method: req.method, server: m[1], id: m[2], auth: req.headers.authorization });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return reply(401, { errcode: "M_UNKNOWN_TOKEN" });
    if (!Object.hasOwn(state.media, m[2])) return reply(404, { errcode: "M_NOT_FOUND" });
    if (req.method === "GET") return reply(200, { media_info: { media_id: m[2], user_id: state.media[m[2]] } });
    if (state.deleteAnswer) return reply(200, state.deleteAnswer);
    delete state.media[m[2]];
    return reply(200, { deleted_media: [m[2]], total: 1 });
  });
  return { srv, state };
}

const ACCOUNTS = { sender_localpart: "_ooye_bot", namespaces: { users: [{ exclusive: true, regex: "@_ooye_.*:example\\.test" }] }, ooye: { server_name: SERVER } };

/** The janitor as its own process: its own folder (the bridge's accounts as the render writes them,
 *  its token file — 0600 for this user unless told otherwise), the stand-in's address, a socket. */
async function janitorWorld(fn, { tokenMode = 0o600, adminUrl, hourlyMax = 50, accounts = ACCOUNTS, accountsMode = 0o600, group = process.getgid() } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "bb-janitor-"));
  const config = path.join(dir, "config");
  rmSync(config, { recursive: true, force: true });
  (await import("node:fs")).mkdirSync(config);
  if (accounts) { writeFileSync(path.join(config, "accounts.json"), JSON.stringify(accounts)); chmodSync(path.join(config, "accounts.json"), accountsMode); }
  const tokenFile = path.join(config, "media-admin.token");
  writeFileSync(tokenFile, `${TOKEN}\n`);
  chmodSync(tokenFile, tokenMode);
  const syn = fakeSynapse();
  await new Promise((r) => standIn(syn.srv).listen(0, "127.0.0.1", r));
  const sock = path.join(dir, "janitor.sock");
  const child = standIn(spawn(process.execPath, [JANITOR], { env: { PATH: process.env.PATH, BB_JANITOR_CONFIG: config, BB_JANITOR_SOCKET: sock,
    BB_SYNAPSE_ADMIN_URL: adminUrl ?? `http://127.0.0.1:${syn.srv.address().port}`, BB_JANITOR_HOURLY_MAX: String(hourlyMax), BB_JANITOR_SOCKET_GROUP: String(group) }, stdio: ["ignore", "pipe", "pipe"] }));
  let exited = null;
  child.on("exit", (code) => { exited = code; });
  let out = "", err = "";
  child.stdout.on("data", (c) => { out += c; });
  child.stderr.on("data", (c) => { err += c; });
  for (let i = 0; i < 100 && !out.includes("listening") && exited === null; i++) await new Promise((r) => setTimeout(r, 20));
  // A deadline on every ask: a janitor that never answers fails the test, it does not hang it.
  const ask = (body, { method = "POST", url = "/" } = {}) => new Promise((resolve, reject) => {
    const req = request({ socketPath: sock, method, path: url, headers: { "Content-Type": "application/json" } }, (res) => {
      let t = ""; res.on("data", (c) => { t += c; }); res.on("end", () => resolve({ status: res.statusCode, json: t ? JSON.parse(t) : null }));
    });
    req.setTimeout(30_000, () => req.destroy(new Error("the janitor did not answer in 30 s")));
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
  try { return await fn({ ask, syn: syn.state, tokenFile, config, sock, out: () => out, err: () => err, exited: () => exited }); } finally {
    // The janitor has EXITED before its folder is removed: it removes its own socket as it stops, and a
    // removal of the folder running at that moment stops part-way without an error (rmSync with force),
    // leaving the folder behind (seen on CI 2026-12-02 in the forum and homeserver suites).
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise((r) => {
        const t = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, 5000);
        child.once("exit", () => { clearTimeout(t); r(); });
        child.kill("SIGTERM");
      });
    }
    await new Promise((r) => syn.srv.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
}

test("janitor: deletes a file the bridge's own account uploaded — asking the homeserver who uploaded it first, with its token; a file already gone is 'gone'", T, async () => {
  await janitorWorld(async ({ ask, syn, out }) => {
    syn.media = { up1: GHOST };
    assert.deepEqual((await ask({ mxc: "mxc://example.test/up1", uploader: GHOST })).json, { outcome: "deleted" });
    assert.deepEqual(syn.calls.map((c) => [c.method, c.id, c.auth]), [["GET", "up1", `Bearer ${TOKEN}`], ["DELETE", "up1", `Bearer ${TOKEN}`]]);
    assert.deepEqual((await ask({ mxc: "mxc://example.test/up1", uploader: GHOST })).json, { outcome: "gone" });
    assert.match(out(), /ready/);
    assert.doesNotMatch(out(), new RegExp(`${TOKEN}|up1`), "its log carries outcomes only");
  });
});

test("janitor: refuses — an expected uploader outside the bridge's namespace, the bridge's bot, a file on another server: its OWN reading, so 'off' with its reason (never a final answer) and never even asked about; 'notOurs' only when the HOMESERVER names another uploader (the reviewer, round 5)", T, async () => {
  await janitorWorld(async ({ ask, syn }) => {
    syn.media = { mine: "@robin:example.test", bots: "@_ooye_bot:example.test", other: "@_ooye_dee:example.test" };
    for (const [why, b, reason] of [
      ["a site member", { mxc: "mxc://example.test/mine", uploader: "@robin:example.test" }, "not one of the bridge's accounts by its accounts file"],
      ["the bridge's bot", { mxc: "mxc://example.test/bots", uploader: "@_ooye_bot:example.test" }, "the bridge's bot"],
      ["another server's file", { mxc: "mxc://elsewhere.test/x", uploader: GHOST }, "a file on another server"],
      ["a ghost-shaped account on another server", { mxc: "mxc://example.test/other", uploader: "@_ooye_dee:elsewhere.test" }, "not an account on this server"],
    ]) assert.deepEqual((await ask(b)).json, { outcome: "off", why: reason }, why);
    assert.equal(syn.calls.length, 0, "none of those asked about");
    assert.deepEqual((await ask({ mxc: "mxc://example.test/other", uploader: GHOST })).json, { outcome: "notOurs" }, "the homeserver says another account uploaded it");
    assert.ok(!syn.calls.some((c) => c.method === "DELETE"), "nothing deleted");
    // No URL, path or method from anyone: only POST / and GET /status.
    assert.equal((await ask({ mxc: "mxc://example.test/other", uploader: GHOST }, { url: "/_synapse/admin/v1/media/example.test/other" })).status, 404);
    assert.equal((await ask(undefined, { method: "GET" })).status, 404);
    assert.equal((await ask(undefined, { method: "GET", url: "/status/x" })).status, 404);
    assert.equal((await ask({ mxc: "mxc://example.test/other", uploader: GHOST }, { url: "/status" })).status, 404, "a POST to /status is no removal");
  });
});

test("janitor T1: its accounts file is refused — and every removal is 'off' with the reason, nothing asked — when anyone but its owner may write it, or when its namespace is broader than one prefix on its own server; OOYE's own unescaped server name and anchors are accepted", T, async () => {
  const user = (regex, extra = {}) => ({ ...ACCOUNTS, namespaces: { users: [{ exclusive: true, regex, ...extra }] } });
  for (const [why, opts, reason] of [
    ["writable by the group", { accountsMode: 0o660 }, "the accounts file may be written by others (group or world)"],
    ["writable by anyone", { accountsMode: 0o606 }, "the accounts file may be written by others (group or world)"],
    ["the whole server", { accounts: user("@.*:example\\.test") }, "the accounts file's namespace is not one prefix (@<prefix>.*:<server>)"],
    ["everything", { accounts: user(".*") }, "the accounts file's namespace is not one prefix (@<prefix>.*:<server>)"],
    ["any server", { accounts: user("@_ooye_.*:.*") }, "the accounts file's namespace is not on its own server"],
    ["another server", { accounts: user("@_ooye_.*:elsewhere\\.test") }, "the accounts file's namespace is not on its own server"],
    ["a regex in the prefix", { accounts: user("@_oo.e_.*:example\\.test") }, "the accounts file's namespace is not one prefix (@<prefix>.*:<server>)"],
    ["an alternation", { accounts: user("@_ooye_.*:example\\.test|@.*:example\\.test") }, "the accounts file's namespace is not on its own server"],
    ["not exclusive", { accounts: user("@_ooye_.*:example\\.test", { exclusive: false }) }, "the accounts file's namespace is not exclusive"],
    ["no namespace", { accounts: { ...ACCOUNTS, namespaces: { users: [] } } }, "the accounts file's namespace is missing or carries more than its pattern"],
    ["no bot", { accounts: { ...ACCOUNTS, sender_localpart: "" } }, "the accounts file names no bot"],
    ["no file", { accounts: null }, "no accounts file"],
  ]) {
    await janitorWorld(async ({ ask, syn, out }) => {
      syn.media = { up1: GHOST };
      assert.deepEqual((await ask({ mxc: "mxc://example.test/up1", uploader: GHOST })).json, { outcome: "off", why: reason }, why);
      assert.equal(syn.calls.length, 0, why);
      assert.equal((await ask(undefined, { method: "GET", url: "/status" })).json.accountsProblem, reason, `${why}: its status says why`);
      if (opts.accounts !== null) assert.match(out(), /REFUSING the accounts file: /, `${why}: said in its log`);
    }, opts);
  }
  // Its owner must be the janitor's own user or root (a role may write it 0444 as root).
  const { checkAccounts } = await import("./ooye/janitor.js");
  const dir = mkdtempSync(path.join(tmpdir(), "bb-janitor-own-"));
  try {
    writeFileSync(path.join(dir, "accounts.json"), JSON.stringify(ACCOUNTS));
    chmodSync(path.join(dir, "accounts.json"), 0o444);
    assert.equal(checkAccounts(dir, process.getuid() + 4242).problem, "the accounts file belongs to another user");
    assert.ok(checkAccounts(dir, process.getuid()).accounts, "its own user's: accepted");
    // OOYE's own generated registration writes the server unescaped; anchors are accepted too.
    for (const regex of ["@_ooye_.*:example.test", "^@_ooye_.*:example\\.test$", "@_oo\\.ye_.*:example\\.test"]) {
      chmodSync(path.join(dir, "accounts.json"), 0o644);
      writeFileSync(path.join(dir, "accounts.json"), JSON.stringify({ ...ACCOUNTS, namespaces: { users: [{ exclusive: true, regex }] } }));
      assert.ok(checkAccounts(dir, process.getuid()).accounts, regex);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("janitor T1: OOYE's namespace always holds its bot (OOYE asserts sender_localpart starts with the prefix), so the bot is refused BY NAME — and a fixed accounts file works at once: a refusal is never kept", T, async () => {
  await janitorWorld(async ({ ask, syn, config }) => {
    syn.media = { up1: GHOST, b1: "@_ooye_bot:example.test" };
    assert.deepEqual((await ask({ mxc: "mxc://example.test/b1", uploader: "@_ooye_bot:example.test" })).json, { outcome: "off", why: "the bridge's bot" });
    writeFileSync(path.join(config, "accounts.json"), JSON.stringify({ ...ACCOUNTS, namespaces: { users: [{ exclusive: true, regex: ".*" }] } }));
    assert.equal((await ask({ mxc: "mxc://example.test/up1", uploader: GHOST })).json.outcome, "off");
    writeFileSync(path.join(config, "accounts.json"), JSON.stringify(ACCOUNTS));
    chmodSync(path.join(config, "accounts.json"), 0o600);
    assert.deepEqual((await ask({ mxc: "mxc://example.test/up1", uploader: GHOST })).json, { outcome: "deleted" }, "fixed: deleted, nothing remembered");
  });
});

test("janitor T2: its read-only status — its accounts, its cap and when it was last hit, the last hour's and day's outcomes — and no address or token in it", T, async () => {
  await janitorWorld(async ({ ask, syn }) => {
    syn.media = { a: GHOST, b: GHOST, o: "@_ooye_dee:example.test" };
    const st0 = (await ask(undefined, { method: "GET", url: "/status" })).json;
    assert.deepEqual(st0.accounts, { bot: "@_ooye_bot:example.test", userPatterns: ["@_ooye_.*:example\\.test"], server: SERVER, usersExclusive: true });
    assert.deepEqual([st0.v, st0.ready, st0.cap, st0.capHitAt, st0.accountsProblem], [1, true, 2, null, null]);
    for (const id of ["a", "b"]) await ask({ mxc: `mxc://example.test/${id}`, uploader: GHOST });
    await ask({ mxc: "mxc://example.test/o", uploader: GHOST });
    const st = (await ask(undefined, { method: "GET", url: "/status" })).json;
    assert.equal(st.hour.deleted, 2);
    assert.equal(st.hour.limited, 1, "the third was past the cap");
    assert.ok(Number.isFinite(st.capHitAt) && Date.now() - st.capHitAt < 60_000, "when the cap was hit");
    assert.equal(st.day.deleted, 2);
    assert.doesNotMatch(JSON.stringify(st), new RegExp(`${TOKEN}|127\\.0\\.0\\.1|mxc:`), "no token, address or file in it");
  }, { hourlyMax: 2 });
});

test("janitor R2: it gives its socket to the bridge's group itself (never the folder's setgid bit), mode 0660 — and refuses to run when it cannot", T, async (t) => {
  await janitorWorld(async ({ sock }) => {
    const st = statSync(sock);
    assert.equal(st.gid, process.getgid());
    assert.equal(st.mode & 0o777, 0o660);
  });
  // A second group of this user, not its primary one: the socket takes THAT group (it was set, not inherited).
  const other = (process.getgroups?.() ?? []).find((g) => g !== process.getgid() && g !== 0);
  if (other !== undefined) {
    await janitorWorld(async ({ sock }) => {
      assert.equal(statSync(sock).gid, other, "the group it was told, not the folder's or its own");
    }, { group: other });
  } else t.diagnostic("this user has no second group: the set-not-inherited case is not shown here");
  // A group it is not in (root's, gid 0, for a test user that is not root): it says so and stops.
  if (process.getuid() !== 0 && !(process.getgroups?.() ?? []).includes(0)) {
    await janitorWorld(async ({ err, exited }) => {
      for (let i = 0; i < 100 && exited() === null; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(exited(), 1, "it stopped");
      assert.match(err(), /REFUSING to run: its socket cannot be given to the bridge's group 0/);
    }, { group: 0 });
  }
});

test("janitor: it is never handed the bridge's own tokens — an accounts file carrying one (or any other key), or the bridge's registration in its place, is refused whole ('off', its reason): nothing is asked, nothing deleted", T, async () => {
  const reg = { id: "ooye", as_token: "a".repeat(64), hs_token: "b".repeat(64), url: "http://ooye:6693", ...ACCOUNTS };
  for (const [why, accounts] of [
    ["the registration itself", reg],
    ["an as_token beside the accounts", { ...ACCOUNTS, as_token: "a".repeat(64) }],
    ["a token inside ooye", { ...ACCOUNTS, ooye: { ...ACCOUNTS.ooye, discord_token: "x".repeat(40) } }],
    ["an extra key on a namespace", { ...ACCOUNTS, namespaces: { users: [{ ...ACCOUNTS.namespaces.users[0], token: "x" }] } }],
    ["no accounts file", null],
  ]) {
    await janitorWorld(async ({ ask, syn }) => {
      syn.media = { up1: GHOST };
      assert.equal((await ask({ mxc: "mxc://example.test/up1", uploader: GHOST })).json.outcome, "off", why);
      assert.equal(syn.calls.length, 0, why);
    }, { accounts });
  }
  // The registration under its own name in the janitor's folder is not read at all.
  await janitorWorld(async ({ ask, syn, config }) => {
    writeFileSync(path.join(config, "registration.yaml"), JSON.stringify(reg));
    syn.media = { up1: GHOST };
    assert.deepEqual((await ask({ mxc: "mxc://example.test/up1", uploader: GHOST })).json, { outcome: "off", why: "no accounts file" });
  }, { accounts: null });
});

test("janitor: a delete is done only when the homeserver names THIS file as deleted — a 200 with nothing deleted (a proxy, a no-op) is not 'deleted'", T, async () => {
  await janitorWorld(async ({ ask, syn }) => {
    for (const [n, answer] of [[1, {}], [2, { deleted_media: [], total: 0 }], [3, { deleted_media: ["someone-else"], total: 1 }]]) {
      syn.media = { [`x${n}`]: GHOST };
      syn.deleteAnswer = answer;
      assert.deepEqual((await ask({ mxc: `mxc://example.test/x${n}`, uploader: GHOST })).json, { outcome: "unreachable" }, JSON.stringify(answer));
    }
  });
});

test("janitor: its token is read at each use — a file replaced with a refused token is 'notAllowed', the next good one works (nothing cached)", T, async () => {
  await janitorWorld(async ({ ask, syn, tokenFile }) => {
    syn.media = { up1: GHOST };
    writeFileSync(tokenFile, "a-token-the-homeserver-does-not-know-xxxxxxxx\n");
    assert.deepEqual((await ask({ mxc: "mxc://example.test/up1", uploader: GHOST })).json, { outcome: "notAllowed" });
    writeFileSync(tokenFile, `${TOKEN}\n`);
    assert.deepEqual((await ask({ mxc: "mxc://example.test/up1", uploader: GHOST })).json, { outcome: "deleted" });
  });
});

test("janitor: its own cap — past BB_JANITOR_HOURLY_MAX removals in an hour it refuses, with a loud line", T, async () => {
  await janitorWorld(async ({ ask, syn, err }) => {
    syn.media = { a: GHOST, b: GHOST, c: GHOST, d: GHOST };
    for (const id of ["a", "b", "c"]) assert.equal((await ask({ mxc: `mxc://example.test/${id}`, uploader: GHOST })).json.outcome, "deleted");
    assert.deepEqual((await ask({ mxc: "mxc://example.test/d", uploader: GHOST })).json, { outcome: "limited" });
    // The janitor logs before it answers, but its stderr pipe and its socket are two channels: under
    // load the answer can reach this process first (seen once in a full install run, 2026-11-17). Wait
    // for the line (bounded), then assert it.
    for (let i = 0; i < 100 && !/REFUSING: more than/.test(err()); i++) await new Promise((r) => setTimeout(r, 20));
    assert.match(err(), /REFUSING: more than 3 removals asked within an hour/);
    assert.equal(syn.calls.filter((c) => c.id === "d").length, 0);
  }, { hourlyMax: 3 });
});

test("janitor: a token file anyone else may read, or an admin address outside the machine, is 'off' — nothing is asked, nothing deleted", T, async () => {
  for (const opts of [{ tokenMode: 0o644 }, { tokenMode: 0o640 }, { adminUrl: "https://matrix.example.test" }]) {
    await janitorWorld(async ({ ask, syn, out }) => {
      syn.media = { up1: GHOST };
      assert.equal((await ask({ mxc: "mxc://example.test/up1", uploader: GHOST })).json.outcome, "off", JSON.stringify(opts));
      assert.equal(syn.calls.length, 0);
      assert.match(out(), /off: no usable token file/);
    }, opts);
  }
});

test("the image: the janitor is its own user (uid 1001), not the bridge's (its own account, uid 60793); its socket folder is the janitor's, entered by the bridge's group only (setgid, 2750); the token is never in the image", () => {
  const df = readFileSync(path.join(import.meta.dirname, "ooye", "Dockerfile"), "utf8");
  assert.match(df, /^RUN addgroup -S -g 1001 janitor && adduser -S -D -H -u 1001 -G janitor janitor$/m);
  assert.match(df, /^RUN mkdir -p \/run\/janitor && chown janitor:bridge \/run\/janitor && chmod 2750 \/run\/janitor$/m);
  assert.match(df, /^COPY entrypoint\.js init\.js links\.js link\.js discord-read\.js door\.js forum\.js forum-media\.js janitor\.js janitor-check\.js NOTICE\.md \/opt\/blackbranch-ooye\/$/m);
  assert.match(df, /^USER 60793:60793$/m, "the image's default user is the bridge's own account");
  assert.doesNotMatch(df, /media-admin\.token/, "no token in the image");
});

test("the bundle: the janitor is its own service as uid 1001 with its own folder (the token's place) mounted into it ALONE; the bridge's service mounts the socket folder, never that folder; the janitor never mounts the bridge's registration", () => {
  const c = readFileSync(path.join(import.meta.dirname, "compose.yaml"), "utf8");
  const svc = (name) => { const i = c.indexOf(`\n  ${name}:\n`); assert.ok(i >= 0, name); const rest = c.slice(i + 1); const j = rest.slice(1).search(/\n  [a-z][a-z0-9-]*:\n/); return j < 0 ? rest : rest.slice(0, j + 1); };
  const janitor = svc("ooye-janitor"), bridge = svc("ooye");
  assert.match(janitor, /user: "1001:1001"/);
  assert.match(janitor, /\n {4}group_add: \["\$\{BB_BRIDGE_UID:\?[^}]*\}"\]\n/, "the bridge's group, so it may hand its socket to it");
  assert.match(janitor, /\n {6}BB_JANITOR_HOURLY_MAX: "30"\n/, "a small cap: a few dozen an hour");
  assert.match(janitor, /command: \["node", "\/opt\/blackbranch-ooye\/janitor\.js"\]/);
  assert.match(janitor, /\n {6}- \.\/rendered\/ooye-janitor:\/config:ro\n/);
  assert.match(janitor, /- janitor-socket:\/run\/janitor/);
  assert.doesNotMatch(janitor, /rendered\/ooye:/, "never the bridge's registration (its tokens)");
  assert.match(bridge, /- janitor-socket:\/run\/janitor/);
  assert.doesNotMatch(bridge, /^\s+- [^\n]*ooye-janitor/m, "the bridge's service never mounts the janitor's folder");
  assert.equal((c.match(/rendered\/ooye-janitor:/g) ?? []).length, 1, "mounted in exactly one service");
  // The default token path is inside that folder (so the mount is the token's only way in).
  assert.match(readFileSync(JANITOR, "utf8"), /tokenFile: process\.env\.BB_JANITOR_TOKEN_FILE \|\| path\.join\(config, "media-admin\.token"\)/);
});

test("JANITOR.md: the hand-run setup is in the repo, and its definition is the one pinned — the janitor as 1001 with the bridge's group, its folder mounted into it alone (read-only), the socket folder shared; the bridge mounts the socket only", (t) => {
  const doc = readFileSync(path.join(import.meta.dirname, "ooye", "JANITOR.md"), "utf8");
  const block = /```yaml janitor-hand-run\n([\s\S]*?)\n```/.exec(doc)?.[1];
  assert.ok(block, "the definition block");
  const svc = (name) => { const i = block.indexOf(`\n  ${name}:\n`); assert.ok(i >= 0, name); const rest = block.slice(i + 1); const j = rest.slice(1).search(/\n  [a-z][a-z0-9-]*:\n/); return j < 0 ? rest : rest.slice(0, j + 1); };
  const janitor = svc("ooye-janitor"), bridge = svc("ooye");
  assert.match(janitor, /\n {4}user: "1001:1001"\n/);
  assert.match(janitor, /\n {4}group_add: \["1000"\]\n/);
  assert.match(janitor, /\n {4}command: \["node", "\/opt\/blackbranch-ooye\/janitor\.js"\]\n/);
  assert.match(janitor, /\n {6}- \/matrix\/ooye-janitor:\/config:ro\n/);
  assert.match(janitor, /\n {6}- \/matrix\/ooye-janitor-socket:\/run\/janitor/);
  assert.doesNotMatch(janitor, /\/matrix\/ooye\/|\/data/, "never the bridge's folders");
  assert.match(bridge, /- \/matrix\/ooye-janitor-socket:\/run\/janitor/);
  assert.doesNotMatch(bridge, /ooye-janitor:/, "the bridge never mounts the janitor's folder");
  // The modes and rules it states are the ones the code holds.
  assert.match(doc, /\| `media-admin\.token` \| in that folder \| 1001 \| 0400 \|/);
  assert.match(doc, /default \*\*30\*\*/);
  const src = readFileSync(JANITOR, "utf8");
  assert.match(src, /^const HOURLY_MAX_DEFAULT = 30$/m);
  assert.match(src, /\(st\.mode & 0o022\) !== 0\) return \{ problem: "the accounts file may be written by others/);
  assert.match(doc, /janitor-check\.js janitor`/);
  assert.match(doc, /janitor-check\.js bridge`/);
  assert.match(doc, /janitor-check\.js outsider`/);
  // Docker's own reading of the definition, when Docker is here.
  if (spawnSync("docker", ["compose", "version"], { encoding: "utf8" }).status !== 0) return t.diagnostic("docker compose not available: the text pins above only");
  const dir = mkdtempSync(path.join(tmpdir(), "bb-janitor-doc-"));
  try {
    writeFileSync(path.join(dir, "compose.yaml"), block);
    const cfg = JSON.parse(spawnSync("docker", ["compose", "-f", path.join(dir, "compose.yaml"), "config", "--format", "json"], { encoding: "utf8" }).stdout);
    const j = cfg.services["ooye-janitor"], b = cfg.services.ooye;
    assert.equal(j.user, "1001:1001");
    assert.deepEqual(j.group_add, ["1000"]);
    assert.deepEqual(j.volumes.map((v) => `${v.source}:${v.target}:${v.read_only ? "ro" : "rw"}`).sort(), ["/matrix/ooye-janitor-socket:/run/janitor:rw", "/matrix/ooye-janitor:/config:ro"]);
    assert.ok(!b.volumes.some((v) => v.source === "/matrix/ooye-janitor"), "the bridge never mounts the janitor's folder");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("JANITOR.md (task 85): a bridge that is not 1000:1000 — the socket folder's group, group_add and BB_JANITOR_SOCKET_GROUP take the bridge's gid; step 1 stops on a taken name and never promotes an account it did not just create", () => {
  const doc = readFileSync(path.join(import.meta.dirname, "ooye", "JANITOR.md"), "utf8");
  const other = /\n\*\*A bridge that does not run as 1000:1000\.\*\*[^\n]*(?:\n[^\n]+)*/.exec(doc)?.[0] ?? "";
  assert.ok(other, "the paragraph for a bridge run as another user");
  for (const w of ["999:987", "`group_add`", "`BB_JANITOR_SOCKET_GROUP`", "socket folder"]) assert.ok(other.includes(w), `it names ${w}`);
  assert.match(other, /the bridge's gid/);
  const once = doc.slice(doc.indexOf("### Once"), doc.indexOf("### Prove it"));
  const step1 = /\n1\. [\s\S]*?(?=\n2\. )/.exec(once)?.[0] ?? "";
  assert.match(step1, /taken/, "step 1 says what a taken name means");
  assert.match(step1, /\*\*stop\*\*/i);
  assert.match(step1, /never `promote-admin` an account this setup did not just create/);
  // The janitor really reads that variable (the paragraph names a real knob).
  assert.match(readFileSync(JANITOR, "utf8"), /process\.env\.BB_JANITOR_SOCKET_GROUP/);
});

test("vacuity: this file was read to its end", () => {
  assert.match(readFileSync(new URL(import.meta.url), "utf8").trimEnd(), /this file was read to its end[\s\S]*\}\);$/);
});
