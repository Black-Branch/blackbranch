// One sentence for a failed save of an install setting from outside the Admin Panel (the community
// player's "replay the last stream first" switch, task 87). Says WHAT failed: not an admin, signed
// out, a server that does not know the setting yet (older than this page), a server that could not
// be reached, or a refused value — never the server's own text.
import { HttpError } from "./http.ts";

export function settingSaveError(e: unknown): string {
  if (!(e instanceof HttpError)) return "Couldn't reach the server — try again.";
  if (e.status === 403) {
    return /cross-site/i.test(e.message)
      ? "The server refused a request it could not tell came from this page — reload and try again."
      : "Only an admin can change this.";
  }
  if (e.status === 401) return "You're signed out — sign in again to change this.";
  if (e.status === 404) return "The server doesn't know this setting yet — it needs the update this page came with.";
  if (e.status === 400) return "The server refused that value, so nothing changed.";
  if (e.status === 502 || e.status === 503 || e.status === 504) return "Couldn't reach the server — try again.";
  return "Couldn't save this — try again.";
}
