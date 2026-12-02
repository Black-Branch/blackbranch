// Which linked account a platform mod action runs as: the acting mod's own link when its stored
// scope covers the action, else the streamer's link for the configured channel. The row whose
// scope is checked is the row whose token is used (Twitch puts that account in moderator_id; Kick
// and YouTube act as whoever the token belongs to). Another row never stands in for it.
//
// Relative imports only: node --test loads this with no "@/" alias.
import { grants, orderLinks, type LinkRow } from "../linkOrder.ts";

export type CapableToken = {
  token: string;
  /** Platform user id of the account the token belongs to (Helix moderator_id). */
  actorPlatformId: string;
  actedVia: "self" | "broadcaster";
};

/** Why no link could act, as recorded on site.platform_mod_actions.detail (modPropagation words). */
export type Refused = { refused: "no_capable_token" | "needs_reconnect" | "link_not_channel" | "needs_posting_step" };

type PickDeps = {
  /** Every stored link of this person for this platform, any order. */
  links(matrixId: string, platform: string): Promise<LinkRow[]>;
  /** That one account's token (refreshed), or null. */
  token(matrixId: string, platform: string, accountId: string): Promise<string | null>;
  /** The streamer's site account (the fallback actor), or null: no fallback, never a guess. */
  streamer(): string | null;
  /** The configured channel's own platform account id, or null when not set up. */
  channel(platform: string): string | null;
};

export function createTokenPicker(deps: PickDeps) {
  async function ownRow(matrixId: string, platform: string, scope: string): Promise<LinkRow | undefined> {
    return orderLinks(await deps.links(matrixId, platform), deps.channel(platform)).find((r) => grants(r.scope, scope));
  }

  /** The streamer's link for the configured channel, if it grants `scope`; else why not. */
  async function streamerRow(platform: string, scope: string, skipIfSameAs?: string): Promise<{ mx: string; row: LinkRow } | Refused> {
    const mx = deps.streamer();
    const channel = deps.channel(platform);
    if (!mx || mx === skipIfSameAs || !channel) return { refused: "no_capable_token" };
    const rows = await deps.links(mx, platform);
    if (!rows.length) return { refused: "no_capable_token" };
    const row = rows.find((r) => r.accountId === channel);
    if (!row) return { refused: "link_not_channel" };
    // Linked by signing in only: the streamer has not allowed the site to act there yet.
    if (row.identityOnly) return { refused: "needs_posting_step" };
    if (!grants(row.scope, scope)) return { refused: "no_capable_token" };
    return { mx, row };
  }

  async function broadcaster(platform: string, scope: string, skipIfSameAs?: string): Promise<CapableToken | Refused> {
    const s = await streamerRow(platform, scope, skipIfSameAs);
    if ("refused" in s) return s;
    const token = await deps.token(s.mx, platform, s.row.accountId);
    if (!token) return { refused: "needs_reconnect" };
    return { token, actorPlatformId: s.row.accountId, actedVia: "broadcaster" };
  }

  return {
    /** The token an action needing `scope` runs with, or why there is none. */
    async capable(modMatrixId: string, platform: string, scope: string): Promise<CapableToken | Refused> {
      const own = await ownRow(modMatrixId, platform, scope);
      let ownWhy: Refused["refused"] | null = null;
      if (own) {
        const token = await deps.token(modMatrixId, platform, own.accountId);
        if (token) return { token, actorPlatformId: own.accountId, actedVia: "self" };
        ownWhy = "needs_reconnect";
      }
      const bc = await broadcaster(platform, scope, modMatrixId);
      if (!("refused" in bc)) return bc;
      return { refused: bc.refused !== "no_capable_token" ? bc.refused : ownWhy ?? "no_capable_token" };
    },
    broadcaster,
    /** Who could act, without asking for any token (the availability view). */
    async capability(modMatrixId: string, platform: string, scope: string): Promise<"self" | "broadcaster" | null> {
      if (await ownRow(modMatrixId, platform, scope)) return "self";
      return "refused" in (await streamerRow(platform, scope, modMatrixId)) ? null : "broadcaster";
    },
  };
}
