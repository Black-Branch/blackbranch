// The end of an identity-only link (Linked accounts › Link Discord, ADR 0158), after the callback has
// checked the state cookie and that the signed-in session is the one that started the flow
// (app/api/auth/link/[platform]/callback). Pure over its deps so the answers are tested on their own.
//
// The proof is Discord's own sign-in, completed as that Discord account (discordIdentity.ts): a
// display name is never proof. The write is the ONE claim path (platformAccountLink.ts, identity mode,
// by hand): one Discord account belongs to ONE site account, so a claim of an account another holds is
// refused and changes nothing — no silent move and no merge (identity merges are an admin's, S4).
// A retry of the same callback (the browser's back button, a double tap) finds the state cookie gone;
// a NEW link of the same account by its holder is "already linked", a no-op.
import type { DiscordApp, DiscordIdentity } from "./discordIdentity.ts";
import type { LinkClaim, LinkResult } from "./platformAccountLink.ts";

export type IdentityLinkArgs = { platform: string; matrixId: string; code: string; codeVerifier: string; redirectUri: string; app: DiscordApp };

export type IdentityLinkDeps = {
  identify: (app: DiscordApp, code: string, codeVerifier: string, redirectUri: string) => Promise<DiscordIdentity>;
  claim: (c: LinkClaim) => Promise<LinkResult>;
  /** After a link: read the bridge's account for this Discord id (never awaited by the answer). */
  afterLink: (platformUserId: string) => void;
  /** Where the Linked accounts page reads the outcome (the site root; UserMenu opens the panel). */
  successUrl: string;
  log: Pick<Console, "warn">;
};

const to = (base: string, q: Record<string, string>) => Response.redirect(`${base}?${new URLSearchParams(q)}`, 302);

export async function linkIdentityOnly(a: IdentityLinkArgs, deps: IdentityLinkDeps): Promise<Response> {
  const who = await deps.identify(a.app, a.code, a.codeVerifier, a.redirectUri);
  if (!who.ok) return to(deps.successUrl, { error: who.code, platform: a.platform });
  let r: LinkResult;
  try {
    r = await deps.claim({
      matrixId: a.matrixId, platform: a.platform, platformUserId: who.id, displayName: who.name,
      accessToken: null, refreshToken: null, expiresAt: 0, scope: "", identityOnly: true, byHand: true,
    });
  } catch {
    return to(deps.successUrl, { error: "link_failed", platform: a.platform });
  }
  if (r.linked) {
    deps.afterLink(who.id);
    return to(deps.successUrl, { linked: a.platform });
  }
  // Ids stay out of the log line: the outcome is enough to read the journal by.
  deps.log.warn(`[link] ${a.platform} identity link refused: ${r.reason ?? "held elsewhere"}`);
  return to(deps.successUrl, { error: r.reason === "other_account_here" ? "other_account_here" : "already_linked", platform: a.platform });
}
