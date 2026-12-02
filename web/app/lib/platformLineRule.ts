// Which platform cannot take a chat line RIGHT NOW — the rule, pure, for the send route (which
// decides) and the page (which only shows it). Task 89: on 11-18 YouTube's broadcast ended 3 h
// 43 min before the rest of the stream and every line was still sent there and refused `not_live`.
// The rule is "the platform cannot take a line", not "the stream is off": Twitch and Kick chat take
// lines while offline, and our stream.place sender writes its record either way; YouTube has a live
// chat only while its broadcast is live (a scheduled one refuses posts until it starts). `unknown`
// is never a reason.
//
// The states are the INSTALL's own channels (stream-ingest's poller). So they decide only for a
// line that goes to the install's own channel: while a community streamer is the target (the
// owner offline — route.ts communityTarget), a YouTube line goes to THAT streamer's channel, whose
// state nobody here reads, and nothing is left out (review B1).
//
// `.ts` extension: imported under `node --test`.

/** The public per-platform states, as the page and the route read them. */
type States = Readonly<Record<string, { state?: string } | undefined>> | undefined | null;

/** Why `platform` in `state` cannot take a line, as Send-to shows it beside the name; null = it can. */
export function lineUnavailableReason(platform: string, state: string | undefined): string | null {
  if (platform !== "youtube") return null;
  if (state === "offline") return "isn't live";
  if (state === "upcoming") return "isn't live yet";
  return null;
}

/** Of `platforms`, the ones a line must leave out: by the install's own states, and only when the
 *  line goes to the install's own channel (`toCommunity` false). No states read = none left out. */
export function lineSkipsFor(platforms: readonly string[], states: States, toCommunity: boolean): Set<string> {
  const out = new Set<string>();
  if (toCommunity || !states) return out;
  for (const p of platforms) if (lineUnavailableReason(p, states[p]?.state)) out.add(p);
  return out;
}
