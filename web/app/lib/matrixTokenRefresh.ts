// The embedded Matrix client's token renewal, done by the SITE.
//
// The refresh token never reaches the browser: /api/matrix/token refreshes server-side and answers
// the session's current access token. A token goes unknown routinely: it expires while a tab sleeps,
// and the account server revokes it the moment anything else refreshes this session (a media or
// avatar request on the server, another tab). matrix-js-sdk (since 43) renews only with a refresh
// token and an OAuth client of its own, and without them answers M_UNKNOWN_TOKEN by ending the
// session and stopping its sync loop for good. So the client is given neither, and the renewal sits
// in the client's own request function instead: a request refused for its token is resent once with
// the site's current token, and the SDK never sees the refusal. Media uploads are the one request
// the SDK sends past that function (XMLHttpRequest, for progress): `renewingUpload` gives them the
// same renewal.

import { refusedKeyUploadFetch } from "./matrixSyncCrypto.ts";

export type FreshToken = { accessToken: string; expiresAt: number };

type Deps = {
  /** The site's token endpoint (deduped; null when it gave no token). */
  fetchFresh: () => Promise<FreshToken | null>;
  /** The token the client holds now. */
  current: () => string | null;
  /** A new token arrived: set it on the client, and re-arm the timed renewal from its expiry. */
  onFresh: (fresh: FreshToken) => void;
};

const bearer = (h: Headers) => /^Bearer (.+)$/.exec(h.get("authorization") ?? "")?.[1] ?? null;

async function unknownToken(res: Response): Promise<boolean> {
  const body = (await res.clone().json().catch(() => null)) as { errcode?: unknown } | null;
  return body?.errcode === "M_UNKNOWN_TOKEN";
}

const ENDED = Symbol("ended");

/**
 * The token to resend a request refused with `refused`: the client's own when it already holds
 * another; else the site's, set on the client; `ENDED` when the site answers the very token that
 * was refused; null when the site gave none.
 */
async function tokenAfterRefusal(deps: Deps, refused: string): Promise<string | typeof ENDED | null> {
  const held = deps.current();
  if (held && held !== refused) return held;
  const fresh = await deps.fetchFresh();
  if (!fresh) return null;
  if (fresh.accessToken === refused) return ENDED;
  deps.onFresh(fresh);
  return fresh.accessToken;
}

/**
 * `fetch` for createClient. A 401 M_UNKNOWN_TOKEN on a request that carried a token:
 * - the client already holds another token (the timed renewal, or another request, renewed it
 *   meanwhile): resend with that one, without asking the site;
 * - else ask the site. Its token is set on the client and the request resent ONCE with it; refused
 *   again, it is a network error;
 * - the site still holds the very token the homeserver refused: the session is over upstream; the
 *   original 401 goes back, and the SDK ends the session;
 * - the site gave no token (unreachable, or it ended the session itself): a network error, which
 *   the SDK retries and never reads as a sign-out.
 * Anything else passes through untouched.
 *
 * @test-only exported for matrixTokenRefresh.test.ts; createRenewingClient (this file) is its caller.
 */
export function renewingFetch(deps: Deps, base: typeof fetch = (...a) => globalThis.fetch(...a)): typeof fetch {
  return async (input, init) => {
    const res = await base(input, init);
    if (res.status !== 401) return res;
    const headers = new Headers(init?.headers);
    const refused = bearer(headers);
    if (!refused || !(await unknownToken(res))) return res;
    const token = await tokenAfterRefusal(deps, refused);
    if (token === null) throw new TypeError("the site gave no Matrix token");
    if (token === ENDED) return res;
    headers.set("authorization", `Bearer ${token}`);
    const again = await base(input, { ...init, headers });
    // Once only. Handed back, a second refusal would send the SDK straight round again with the
    // token it now holds (it retries at once whenever the token changed under a request), a site
    // call each time; as a network error it waits for the sync loop's own backoff.
    if (again.status === 401 && await unknownToken(again)) throw new TypeError("renewed token refused");
    return again;
  };
}

/**
 * The client's `uploadContent`, renewed like `renewingFetch`. The SDK sends uploads with
 * XMLHttpRequest, past the fetch function: refused for its token, it resends by itself while the
 * client's token changed under the upload, and otherwise rejects with M_UNKNOWN_TOKEN (and emits
 * its logged-out event, which changes no client state and which nothing here listens to). So the
 * token it last sent is the one the client holds at the rejection, all within one task. Then the
 * site is asked, its token set, and the upload sent ONCE more. The site answering the refused token,
 * or none, or the second try refused too: the upload fails as before.
 */
function renewingUpload<A extends unknown[], R>(deps: Deps, upload: (...a: A) => Promise<R>): (...a: A) => Promise<R> {
  return async (...a) => {
    try {
      return await upload(...a);
    } catch (e) {
      const refused = deps.current();
      if (!refused || (e as { errcode?: unknown } | null)?.errcode !== "M_UNKNOWN_TOKEN") throw e;
      const token = await tokenAfterRefusal(deps, refused);
      if (token === null || token === ENDED) throw e;
      return upload(...a);
    }
  };
}

type Renewable = {
  getAccessToken(): string | null;
  setAccessToken(token: string): void;
  uploadContent(...a: never[]): Promise<unknown>;
};

/**
 * `create` (the SDK's createClient) with every request the client sends renewed by the site: its
 * fetch, under the one-time-key correction (refusedKeyUploadFetch), and its uploads. A new token
 * is set on the client, then handed to `site.onFresh` (the timed renewal re-arms from its expiry).
 */
export function createRenewingClient<O extends { fetchFn?: typeof fetch }, C extends Renewable>(
  create: (opts: O) => C,
  opts: O,
  site: { fetchFresh: Deps["fetchFresh"]; onFresh: (fresh: FreshToken) => void },
  base?: typeof fetch,
): C {
  const own: { c?: C } = {};
  const deps: Deps = {
    fetchFresh: site.fetchFresh,
    current: () => own.c!.getAccessToken(),
    onFresh: (fresh) => { own.c!.setAccessToken(fresh.accessToken); site.onFresh(fresh); },
  };
  const c = own.c = create({ ...opts, fetchFn: refusedKeyUploadFetch(renewingFetch(deps, base)) });
  c.uploadContent = renewingUpload(deps, c.uploadContent.bind(c)) as C["uploadContent"];
  return c;
}
