// The media janitor (install/ooye/janitor.js) against a REAL Synapse (task 78 round 5: the real-
// homeserver test moves to the one process that holds the admin token; docs/ENGINEERING-STANDARD.md
// §3: what a Matrix server stores or refuses is asked of a real one). The janitor itself is RUN as a
// child — its own socket, its own token file at mode 0600, its own registration — and asked exactly
// what the bridge asks it: `{mxc, uploader}`. Pinned here, from the real server's answers:
//   - the uploader is read where Synapse puts it (media_info.user_id) — a file asked for under
//     another of the bridge's account names is "notOurs" and stays;
//   - a delete counts only when Synapse's answer names THIS file in `deleted_media` (S2) — the real
//     answer does, so "deleted"; then "gone" for the same file, and the file itself is 404;
//   - a token file holding a token that is not a server admin's is "notAllowed", never "gone".
// The accounts file given to the janitor names the throwaway's reader account as the bridge's
// namespace (the throwaway has no bridge): the files are uploaded by that account.
//
// Without HS_TEST_BASE every test is skipped; CI job `matrix` sets HS_TEST_REQUIRED=1. Local run: load
// the homeserver suites' test env (the one CI job `matrix` writes, with HS_TEST_MEDIA_ADMIN_TOKEN), then
//   HS_TEST_REQUIRED=1 node --test app/lib/forumMirror/mediaJanitor.hs.test.ts
// It uploads and deletes small files — on the THROWAWAY homeserver only. Never point it at a real one.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const JANITOR = join(import.meta.dirname, "..", "..", "..", "..", "install", "ooye", "janitor.js");
const E = process.env;
const BASE = (E.HS_TEST_BASE ?? "").replace(/\/+$/, "");
const skip = BASE && E.HS_TEST_MEDIA_ADMIN_TOKEN && E.HS_TEST_READER_TOKEN && E.HS_TEST_SERVER_NAME ? false : "no homeserver (HS_TEST_BASE / HS_TEST_MEDIA_ADMIN_TOKEN unset)";
if (skip && E.HS_TEST_REQUIRED === "1") throw new Error(`HS_TEST_REQUIRED=1 but ${skip}`);

const call = async (method: string, path: string, token: string, body?: BodyInit, type?: string) => {
  const r = await fetch(`${BASE}${path}`, { method, headers: { Authorization: `Bearer ${token}`, ...(type ? { "Content-Type": type } : {}) }, ...(body !== undefined ? { body } : {}) });
  return { status: r.status, json: (await r.json().catch(() => null)) as unknown };
};
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PNG = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, Math.floor(Math.random() * 255)]);

/** The janitor, running, with the bridge's namespace set to the reader's own account names. */
async function janitor(reader: string, token: string, fn: (ask: (b: unknown) => Promise<unknown>) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "bb-janitor-hs-"));
  const config = join(dir, "config");
  mkdirSync(config);
  const [local, server] = [reader.slice(1, reader.indexOf(":")), reader.slice(reader.indexOf(":") + 1)];
  writeFileSync(join(config, "accounts.json"), JSON.stringify({ sender_localpart: "t78_bot_never_used",
    namespaces: { users: [{ exclusive: true, regex: `@${escape(local)}.*:${escape(server)}` }] }, ooye: { server_name: server } }));
  const tokenFile = join(config, "media-admin.token");
  writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  chmodSync(tokenFile, 0o600);
  const sock = join(dir, "janitor.sock");
  let out = "";
  const child: ChildProcess = spawn(process.execPath, [JANITOR], { env: { NODE_ENV: "test", PATH: E.PATH, BB_JANITOR_SOCKET_GROUP: String(process.getgid?.() ?? 1000), BB_JANITOR_CONFIG: config, BB_JANITOR_SOCKET: sock, BB_SYNAPSE_ADMIN_URL: BASE }, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout!.on("data", (c) => { out += c; });
  try {
    for (let i = 0; i < 150 && !out.includes("listening"); i++) await new Promise((r) => setTimeout(r, 20));
    assert.match(out, /ready/, "the janitor took its token file and the inside admin address");
    const ask = (b: unknown) => new Promise((resolve, reject) => {
      const req = request({ socketPath: sock, method: "POST", path: "/", headers: { "Content-Type": "application/json" } }, (res) => {
        let t = ""; res.on("data", (c) => { t += c; }); res.on("end", () => { try { resolve(JSON.parse(t)); } catch (e) { reject(e); } });
      });
      req.on("error", reject);
      req.end(JSON.stringify(b));
    });
    await fn(ask);
    assert.doesNotMatch(out, new RegExp(escape(token)), "its log never carries the token");
  } finally {
    // The janitor has EXITED before its folder is removed: it removes its own socket as it stops, and a
    // removal of the folder running at that moment stops part-way without an error (rmSync with force),
    // leaving the folder behind (seen on CI 2026-12-02).
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(() => child.kill("SIGKILL"), 5000);
        child.once("exit", () => { clearTimeout(t); resolve(); });
        child.kill("SIGTERM");
      });
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the janitor against real Synapse: a file asked for under another of the bridge's names stays; asked for under its real uploader it is deleted (Synapse names it in deleted_media), then 'gone', and the file is 404", { skip }, async () => {
  const reader = E.HS_TEST_READER_TOKEN!, server = E.HS_TEST_SERVER_NAME!;
  const me = (await call("GET", "/_matrix/client/v3/account/whoami", reader)).json as { user_id?: string };
  assert.ok(me?.user_id, "the reader account answers whoami");
  const up = (await call("POST", "/_matrix/media/v3/upload?filename=t78.png", reader, PNG(), "image/png")).json as { content_uri?: string };
  const id = up?.content_uri?.split("/").pop();
  assert.ok(id && up.content_uri === `mxc://${server}/${id}`, "uploaded to this homeserver");
  const download = () => call("GET", `/_matrix/client/v1/media/download/${server}/${id}`, reader);
  await janitor(me.user_id!, E.HS_TEST_MEDIA_ADMIN_TOKEN!, async (ask) => {
    // Inside the namespace, but not who Synapse says uploaded it.
    const other = me.user_id!.replace(/^@([^:]+):/, "@$1_someone_else:");
    assert.deepEqual(await ask({ mxc: up.content_uri, uploader: other }), { outcome: "notOurs" });
    assert.equal((await download()).status, 200, "a refused file stays");
    assert.deepEqual(await ask({ mxc: up.content_uri, uploader: me.user_id }), { outcome: "deleted" });
    assert.deepEqual(await ask({ mxc: up.content_uri, uploader: me.user_id }), { outcome: "gone" });
  });
  assert.equal((await download()).status, 404, "the file itself is gone");
});

test("the janitor against real Synapse: a token file holding a token that is not a server admin's is 'notAllowed' (never 'gone'), and the file stays", { skip }, async () => {
  const reader = E.HS_TEST_READER_TOKEN!, server = E.HS_TEST_SERVER_NAME!;
  const me = (await call("GET", "/_matrix/client/v3/account/whoami", reader)).json as { user_id?: string };
  const up = (await call("POST", "/_matrix/media/v3/upload?filename=t78.png", reader, PNG(), "image/png")).json as { content_uri?: string };
  const id = up?.content_uri?.split("/").pop();
  assert.ok(id && me?.user_id);
  await janitor(me.user_id!, reader, async (ask) => {
    assert.deepEqual(await ask({ mxc: up.content_uri, uploader: me.user_id }), { outcome: "notAllowed" });
  });
  assert.equal((await call("GET", `/_matrix/client/v1/media/download/${server}/${id}`, reader)).status, 200, "nothing was deleted");
  // Leave the throwaway as it was: the real admin removes this one (asked directly, not under test).
  const del = await call("DELETE", `/_synapse/admin/v1/media/${server}/${id}`, E.HS_TEST_MEDIA_ADMIN_TOKEN!, "{}", "application/json");
  assert.deepEqual((del.json as { deleted_media?: unknown } | null)?.deleted_media, [id], "the real DELETE names the file it deleted (S2's premise)");
});
