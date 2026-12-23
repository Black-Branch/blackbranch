// Source scan: every stored platform token is asked for BY ACCOUNT. One site account can hold two
// links for a platform, so a lookup without the account (the old `LIMIT 1`, no order) could check
// one link and act with another's token. The behaviour of the choice itself is pinned by
// platformMod/tokenPick.test.ts and platformTokens.test.ts; this pins that every caller goes through it.
// Run: node --test app/lib/platformTokenWiring.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { stripComments } from "./testSource.ts";

const APP = join(import.meta.dirname, "..");
const read = (rel: string) => stripComments(readFileSync(join(APP, rel), "utf8"));

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== "node_modules") sources(p, out); continue; }
    if (/\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(p);
  }
  return out;
}

test("every getAccessToken call names the account; the account is a required parameter", () => {
  const callers = new Map<string, number>();
  for (const f of sources(APP)) {
    const src = stripComments(readFileSync(f, "utf8"));
    if (!/from "@\/app\/lib\/platformTokens"/.test(src)) continue;
    for (const m of src.matchAll(/getAccessToken\(([^()]*)\)/g)) {
      const rel = relative(APP, f);
      callers.set(rel, (callers.get(rel) ?? 0) + 1);
      assert.equal(m[1]!.split(",").length, 3, `${rel}: getAccessToken(${m[1]}) must name the account`);
    }
  }
  // The scan read the callers it exists for (a zero-iteration loop asserts nothing).
  // (platformMod/shared.ts hands getAccessToken to the picker uncalled; pinned in the last test.)
  assert.deepEqual([...callers.keys()].sort(), ["lib/platformChat.ts", "lib/streamInfoServer.ts", "lib/twitchSend.ts", "lib/userEmotesServer.ts"]);
  assert.equal(callers.get("lib/platformChat.ts"), 2);
  assert.equal(callers.get("lib/twitchSend.ts"), 1);
  const tokens = read("lib/platformTokens.ts");
  assert.match(tokens, /export function getAccessToken\(matrixId: string, platform: string, accountId: string\): Promise<string \| null>/);
  assert.match(tokens, /AND provider_account_id = \$3\s*LIMIT 1`,\s*\[matrixId, platform, accountId\]/);
});

test("no caller picks 'the' link with an unordered LIMIT 1 of its own", () => {
  for (const rel of ["lib/platformChat.ts", "lib/twitchSend.ts", "lib/userEmotesServer.ts", "lib/platformMod/shared.ts"]) {
    const src = read(rel);
    assert.doesNotMatch(src, /FROM site\.accounts(?:(?!ORDER BY)[^`])*LIMIT 1/, `${rel} reads site.accounts with an unordered LIMIT 1`);
  }
  const chat = read("lib/platformChat.ts");
  // Twitch's sender_id and the token come from the same link (twitchSend.ts builds the request).
  const twitch = read("lib/twitchSend.ts");
  assert.match(twitch, /const \[acct\] = await linkedAccounts\(matrixId, "twitch"\);\s*if \(!acct\) return \{ ok: false, error: "not_linked" \};\s*const token = await getAccessToken\(matrixId, "twitch", acct\.accountId\);/);
  assert.match(twitch, /sender_id: acct\.accountId,/);
  assert.match(twitch, /if \(o\.clientMsgId\) keep\(o\.matrixId, o\.clientMsgId, handOff\);\s*return handOff;\s*\}\s*$/, "vacuity: twitchSend.ts read to its end");
  assert.match(chat, /kickStandingOf\(channel, matrixId, acct\.accountId\)/, "a refusal is explained for the account that sent");
  assert.match(chat, /const token = await getAccessToken\(matrixId, "kick", acct\.accountId\);/);
  assert.match(chat, /const token = await getAccessToken\(matrixId, "youtube", acct\.accountId\);/);
  const emotes = read("lib/userEmotesServer.ts");
  assert.match(emotes, /const token = await getAccessToken\(matrixId, "twitch", userId\);/);
  // Vacuity anchors on each file's END: the negative scans above read whole files.
  assert.match(chat, /default: {12}return Promise\.resolve\(\{ ok: false, error: "unsupported_platform" \}\);\s*\}\s*\}\s*$/);
  assert.match(emotes, /await refreshFromHelix\(matrixId, acct\.accountId\);\s*\}\s*$/);
});

test("the mod modules take tokens only from the picker, which checks and uses one link", () => {
  for (const p of ["twitch", "kick", "youtube"]) {
    const src = read(`lib/platformMod/${p}.ts`);
    assert.doesNotMatch(src, /platformTokens|getAccessToken|site\.accounts/, `${p}.ts reaches tokens around the picker`);
    assert.match(src, /getCapableToken\(modMatrixId, "\w+", SCOPE_\w+\)/);
    assert.match(src, /detail: cap\.refused/, `${p}.ts records why no token could act`);
    assert.doesNotMatch(src, /detail: "no_capable_token"/, `${p}.ts hides the reason behind "missing scope"`);
  }
  const shared = read("lib/platformMod/shared.ts");
  assert.match(shared, /createTokenPicker\(\{\s*links: linkedAccounts,\s*token: getAccessToken,/);
  // Vacuity anchor on shared.ts's END.
  assert.match(shared, /return "refused" in r \? null : r;\s*\}\s*$/);
});
