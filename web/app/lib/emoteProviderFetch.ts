// One fetch for the emote list's outside providers (Twitch, BetterTTV, FrankerFaceZ, 7TV), with a
// deadline of its own.
//
// The emote list is rebuilt cold on the first request after every web restart, from every provider at
// once. A provider that accepts the connection and never answers (FrankerFaceZ, 2026-11-19) used to
// hold the whole rebuild until the runtime's own five-minute limit: /api/emotes hung and every emote
// on the site showed as text. With the deadline that provider's slice fails like any other failed
// fetch: the manifest guard keeps its last-good list, or it is empty until the next rebuild.

const PROVIDER_TIMEOUT_MS = 8_000;

/** `fetch` that gives up after `ms`, the body read included (the signal covers both). */
export function emoteProviderFetch(
  url: string,
  init: RequestInit = {},
  ms: number = PROVIDER_TIMEOUT_MS,
  f: typeof fetch = fetch,
): Promise<Response> {
  return f(url, { ...init, signal: AbortSignal.timeout(ms) });
}
