// The content policy lets the chat's GIF picker do its work: the browser asks GIPHY's search
// (api.giphy.com) and loads the GIFs from GIPHY's media hosts. Read from the policy the site sends
// (contentSecurityPolicy), with and without the install's own origins.
// Run: node --test app/lib/cspGiphy.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { contentSecurityPolicy } from "./csp.ts";

/** Whether a directive's sources allow an https address: the scheme itself, or the host by name. */
function allows(policy: string, name: string, url: string): boolean {
  const d = policy.split(";").map((x) => x.trim()).find((x) => x.startsWith(`${name} `));
  assert.ok(d, `no ${name} in the policy`);
  const host = new URL(url).host;
  return d.split(/\s+/).slice(1).some((s) => s === "https:" || s === `https://${host}`);
}

for (const [what, policy] of [
  ["without origins", contentSecurityPolicy()],
  ["with an install's origins", contentSecurityPolicy({ api: "https://api.example.test", ws: "wss://api.example.test", matrix: "https://matrix.example.test" })],
] as const) {
  test(`${what}: GIPHY's search may be asked and its GIFs drawn`, () => {
    assert.ok(allows(policy, "connect-src", "https://api.giphy.com/v1/gifs/search?q=cat"));
    for (const h of ["media.giphy.com", "media0.giphy.com", "media1.giphy.com", "media2.giphy.com", "media3.giphy.com", "media4.giphy.com", "i.giphy.com"]) {
      assert.ok(allows(policy, "img-src", `https://${h}/media/abc123/200.gif`), h);
    }
  });
}
