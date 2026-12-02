// Turning a device's notifications off (or on again) must not wait on the caller's Matrix session:
// the site's own change happens first, and a session that ENDED is only then thrown on, so the route
// still answers its 401 ("revoked" is the one answer that wipes this device's store) — but never
// instead of the change the person asked for.

/**
 * `session` may throw that the session ended; `remote` gets the session (null when there is none or
 * it ended) for the homeserver's part; `local` always runs; the ended error is thrown after it.
 */
export async function localFirst<S, T>(session: () => Promise<S | null>, remote: (s: S | null) => Promise<void>, local: () => Promise<T>): Promise<T> {
  let ended: unknown = null;
  let s: S | null = null;
  try { s = await session(); } catch (e) { ended = e; }
  if (s) await remote(s).catch(() => undefined);
  const out = await local();
  if (ended) throw ended;
  return out;
}
