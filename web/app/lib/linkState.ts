// The Linked accounts OAuth state (app/api/auth/link/[platform]/{initiate,callback}): its sealed
// cookie's name, purpose and life, and the one reader the callback trusts (signedStateCookie.ts).
import { openState } from "./signedStateCookie.ts";

export const LINK_STATE_COOKIE = "mx_link_state";
export const LINK_STATE_PURPOSE = "account-link";
export const LINK_STATE_TTL_S = 300;

export type LinkState = { state: string; codeVerifier: string; matrixId: string; platform: string; scopes?: string };

/** The state the initiate sealed, or null — forged, expired, another flow's, or out of shape. */
export function readLinkState(raw: string | undefined, secrets: string[], now: number = Date.now()): LinkState | null {
  const d = openState(LINK_STATE_PURPOSE, raw, secrets, LINK_STATE_TTL_S * 1000, now) as Record<string, unknown> | null;
  if (!d || typeof d !== "object") return null;
  const str = (k: string) => typeof d[k] === "string" && (d[k] as string).length > 0;
  if (!str("state") || !str("codeVerifier") || !str("matrixId") || !str("platform")) return null;
  if (d.scopes !== undefined && typeof d.scopes !== "string") return null;
  return { state: d.state as string, codeVerifier: d.codeVerifier as string, matrixId: d.matrixId as string, platform: d.platform as string,
    ...(typeof d.scopes === "string" ? { scopes: d.scopes } : {}) };
}
