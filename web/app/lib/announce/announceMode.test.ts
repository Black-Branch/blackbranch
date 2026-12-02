// A site that posted through a separate account before "Post as" existed: `announce.as` is UNSET
// (so its schema default, me, is what a plain read returns) and the account is typed. It must keep
// posting through that account — the mode, the community runs' seat and the Doctor's line all
// read announceMode(). Built from the real unset state through the settings reader (server
// variables here; a stored value goes the same way), never from a hand-written `as: "account"`.
import "../testInstallValues.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { announceMode } from "./announceMode.ts";
import { DOCTOR } from "../doctor.generated.mjs";

const KEYS = ["ANNOUNCE_AS", "ANNOUNCE_ACCOUNT_ID", "ANNOUNCE_MATRIX_TOKEN"];
function withEnv(env: Record<string, string>, fn: () => void) {
  const saved = KEYS.map((k) => process.env[k]);
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
  try { fn(); } finally { KEYS.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; }); }
}
/** The Doctor's line for what the site would report with this mode (announceServer.ts announceFacts). */
const doctorLine = (as: string) => DOCTOR.evaluate({ host: null, hostState: "none", siteError: null, site: { announce: {
  on: true, as, roomSet: true, roomName: "Alerts", tokenSet: true, account: "@announce:site.test", userId: "@announce:site.test",
  joined: true, power: 40, postLevel: 40, notifyLevel: 40, modLevel: 50, encrypted: false, roomError: null, tokenError: null, ping: true, onGoLive: true, last: null,
  ...(as === "me" ? { meUser: null } : {}),
} } }).find((r: { id: string }) => r.id === "alerts.announce") as { status: string; detail: string };

test("unset Post as + a typed separate account (a site from before the choice): that account, and the Doctor reads it as before", () => {
  withEnv({ ANNOUNCE_ACCOUNT_ID: "@announce:site.test" }, () => {
    assert.equal(announceMode(), "account");
    const r = doctorLine(announceMode());
    assert.deepEqual([r.status, r.detail], ["ok", "posts in Alerts as @announce:site.test (power 40); the go-live post is on, the ping on"]);
  });
  withEnv({ ANNOUNCE_MATRIX_TOKEN: "syt_typed" }, () => assert.equal(announceMode(), "account", "the token alone counts as typed"));
});

test("unset and nothing typed: Me, the default (and its Doctor line asks for Use my account); a chosen value always wins", () => {
  withEnv({}, () => {
    assert.equal(announceMode(), "me");
    assert.match(doctorLine(announceMode()).detail, /^no account is chosen to post as: press Use my account/);
  });
  withEnv({ ANNOUNCE_AS: "me", ANNOUNCE_ACCOUNT_ID: "@announce:site.test" }, () => assert.equal(announceMode(), "me"));
  withEnv({ ANNOUNCE_AS: "account" }, () => assert.equal(announceMode(), "account"));
});
