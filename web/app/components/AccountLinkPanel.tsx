"use client";

import { useState, useEffect, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import PlatformIcon, { PLATFORM_COLORS } from "@/app/components/PlatformIcon";
import { platformLabel, canCrossPost } from "@/app/lib/platforms";
import { linkedBanner } from "@/app/lib/crossPostCopy";
import { SettingRow, StateLabel } from "./SettingRows";
import { allowSendingLabel, identityOnlyLine, prelinkNoteWords, discordLookLabel, IDENTITY_PLATFORMS, type PrelinkNote } from "@/app/lib/prelinkCopy";
import { linkErrorWords } from "@/app/lib/linkErrorWords";
import { wsGet } from "@/app/lib/windowScoped";
import { discordLookState } from "@/app/lib/discordLookState";
import { postJson, postJsonOrThrow } from "@/app/lib/http";
import { fullDate } from "@/app/lib/textFormat";
import EmptyState from "./EmptyState";
import { Card, Notice, Tile } from "@/app/components/chrome";
import { Toggle } from "./SettingsControls";

type LinkedAccount = {
  platform: string;
  displayName: string | null;
  linkedAt: string;
  /** Config scopes this link predates — non-empty ⇒ show the relink CTA. */
  missingScopes?: string[];
  /** The platform refused this link's refresh: nothing reaches that platform until the
   *  person reconnects — say so, and offer it. */
  expired?: boolean;
  /** Linked by signing in through the platform: the identity, not yet allowed to post. */
  identityOnly?: boolean;
};

type Props = {
  linked: LinkedAccount[];
  configuredPlatforms: string[];
  /** site.users.show_links (v153): the person shows their linked platforms on their profile. */
  showLinks?: boolean;
  /** A sign-in through a platform that could not link it: one calm line each. */
  prelinkNotes?: PrelinkNote[];
  /** A Discord link joins the person to the bridge's account here (the bridge's door is set up): only
   *  then does the Discord row say what it does (ADR 0158; task 70 F4). */
  identityJoins?: boolean;
  /** The site knows the bridge's account for this person's Discord link (the bridge has met them):
   *  with the switch on, their Discord lines wear their look now (discordLookState.ts). */
  discordPuppetKnown?: boolean;
};

// Reads ?linked= / ?error= from the URL after OAuth redirect and fires setBanner.
// Must be inside Suspense because useSearchParams() suspends during SSR.
function BannerReader({ onBanner }: { onBanner: (b: { type: "ok" | "err"; msg: string }) => void }) {
  const searchParams = useSearchParams();
  useEffect(() => {
    const linkedParam = searchParams.get("linked");
    const errorParam = searchParams.get("error");
    if (linkedParam) {
      // The moment of linking: say what now happens to their messages (the chat
      // box posts to every linked platform by default) and where to change it.
      // pending=1: linked, but they've never chatted on that platform, so the
      // stream-identity join waits for their first message — say so up front.
      onBanner({
        type: "ok",
        msg: linkedBanner(linkedParam, {
          crossPost: canCrossPost(linkedParam),
          storedDest: wsGet("chatTargetDest"),
          pending: searchParams.get("pending") === "1",
        }),
      });
      // Preserve window.history.state (5c-r): replaceState(null, …) wiped the
      // Next App Router's state off this entry — and any armed back-sentinel
      // mark with it. Only the URL params are being consumed here.
      window.history.replaceState(window.history.state, "", window.location.pathname);
    } else if (errorParam) {
      onBanner({ type: "err", msg: linkErrorWords(errorParam, searchParams.get("platform") ?? "") });
      window.history.replaceState(window.history.state, "", window.location.pathname);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot consumption of the OAuth redirect params: it banners and then replaceState()s them out of the URL. replaceState does not update useSearchParams, so re-running on a searchParams/onBanner identity change would re-show a banner for a link that already happened
  }, []);
  return null;
}

/** The handle a stream.place link stored as its name (the callback stores the DID when it had none). */
function storedHandle(displayName: string | null): string | undefined {
  return displayName && !displayName.startsWith("did:") ? displayName : undefined;
}

/** "Twitch", "Twitch and Kick", "Twitch, Kick or YouTube". */
function joinWords(names: readonly string[], last: "and" | "or"): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} ${last} ${names[names.length - 1]}`;
}

export default function AccountLinkPanel({ linked, configuredPlatforms, showLinks: initialShowLinks = false, prelinkNotes = [], identityJoins = false, discordPuppetKnown = false }: Props) {
  const [accounts, setAccounts] = useState<LinkedAccount[]>(linked);
  const [showLinks, setShowLinks] = useState(initialShowLinks);
  const [savingShow, setSavingShow] = useState(false);

  // The person's own choice to show their linked platforms. Saved
  // first, shown after: a switch that flips before the save would claim a privacy state the
  // server does not hold.
  async function toggleShowLinks() {
    const next = !showLinks;
    setSavingShow(true);
    try {
      const res = await postJson("/api/account-links", { showLinks: next }, "PATCH");
      if (!res.ok) throw new Error("save failed");
      setShowLinks(next);
    } catch {
      setBanner({ type: "err", msg: "Could not save that — try again in a moment." });
    } finally {
      setSavingShow(false);
    }
  }
  const [pending, setPending] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  // stream.place is AT Protocol OAuth — it starts from the user's handle.
  // Collected with an inline row, not window.prompt: a
  // native prompt is unstyled, blocks the tab, and offers no example text a
  // user can see while typing.
  const [spHandleOpen, setSpHandleOpen] = useState(false);
  const [spHandle, setSpHandle] = useState("");

  /** `knownHandle`: a stream.place reconnect starts from the handle the link stored. */
  async function handleLink(platform: string, knownHandle?: string) {
    let body: { handle: string } | undefined;
    if (platform === "streamplace") {
      const handle = (knownHandle ?? spHandle).trim();
      if (!handle) { setSpHandleOpen(true); return; }
      body = { handle };
      setSpHandleOpen(false);
    }
    setPending(platform);
    try {
      const { authorizationUrl } = await postJsonOrThrow<{ authorizationUrl: string }>(
        `/api/auth/link/${platform}/initiate`,
        body
      );
      window.location.assign(authorizationUrl);
    } catch {
      setBanner({ type: "err", msg: `Failed to start ${platformLabel(platform)} OAuth.` });
      setPending(null);
    }
  }

  async function handleUnlink(platform: string) {
    setPending(platform);
    try {
      const res = await postJson("/api/account-links", { platform }, "DELETE");
      if (res.status === 503) {
        // Nothing was changed (the identity split could not be made): the link stays, try again.
        setBanner({ type: "err", msg: `Couldn't unlink ${platformLabel(platform)} right now — nothing was changed. Try again in a moment.` });
        return;
      }
      if (res.status === 409) {
        // Refused in words (a site ban runs): nothing was changed.
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        setBanner({ type: "err", msg: b.error || `Couldn't unlink ${platformLabel(platform)}.` });
        return;
      }
      if (!res.ok) throw new Error("unlink failed");
      setAccounts(prev => prev.filter(a => a.platform !== platform));
      setBanner({ type: "ok", msg: `${platformLabel(platform)} unlinked.` });
      // Let same-tab consumers (ChatInput's destination toggle) drop it live.
      window.dispatchEvent(new Event("bb:accounts-changed"));
    } catch {
      setBanner({ type: "err", msg: `Failed to unlink ${platformLabel(platform)}.` });
    } finally {
      setPending(null);
    }
  }

  const linkedMap = new Map(accounts.map(a => [a.platform, a]));
  // What leaves the site (task 104 fix 1: a consent line, true in every state and readable before
  // the first link): a linked account that can post carries the person's messages there under
  // their name, unless they pick another place in the chat box's Send to. A sign-in-only link
  // (Discord) never posts, nor does a link the platform disconnected (until it is reconnected); a
  // site with nowhere to post says nothing.
  const postingLinked = accounts.filter((a) => !a.identityOnly && !a.expired && canCrossPost(a.platform)).map((a) => platformLabel(a.platform));
  const postingOffered = configuredPlatforms.filter(canCrossPost).map(platformLabel);
  const postingLine = postingLinked.length
    ? `Your messages here also post to ${joinWords(postingLinked, "and")}, under your name there, unless you pick another place with Send to in the chat box.`
    : postingOffered.length
      ? `Linking ${joinWords(postingOffered, "or")} also posts your messages there, under your name, unless you pick another place with Send to in the chat box.`
      : null;
  // A platform the site has no link app for still shows when a sign-in linked it (Discord: the
  // sign-in IS the whole link) or could not: the person sees what their account holds.
  const shown = [...configuredPlatforms];
  for (const p of [...accounts.filter((a) => a.identityOnly).map((a) => a.platform), ...prelinkNotes.map((n) => n.platform)]) {
    if (!shown.includes(p)) shown.push(p);
  }

  return (
    <div className="space-y-3">
      <Suspense fallback={null}>
        <BannerReader onBanner={setBanner} />
      </Suspense>
      {banner && (
        // The OAuth redirect lands here silently for a screen reader — the
        // link outcome is the one thing the user came back to learn.
        // Success is polite (a good Notice is a status); a failed link
        // interrupts (a bad Notice is an alert).
        <Notice tone={banner.type === "ok" ? "good" : "bad"}>
          <div className={`text-sm ${banner.type === "ok" ? "text-emerald-300" : "text-red-300"}`}>
            {banner.msg}
            <button
              onClick={() => setBanner(null)}
              className="ml-3 text-current opacity-50 hover:opacity-100"
              aria-label="Dismiss"
            >
              ×
            </button>
          </div>
        </Notice>
      )}

      {/* The link is private: the switch says when it shows. Posting is on by default for a linked
          account: the one line that says what leaves the site (task 104 "stays"; About and the legal
          page keep the full pair, crossPostCopy.ts). */}
      <Card>
      <div className="space-y-1 text-xs text-muted">
        <SettingRow layout="line" name="Show my linked platforms on my profile" control={
          <Toggle
            on={showLinks}
            onToggle={() => { void toggleShowLinks(); }}
            disabled={savingShow}
            label="Show my linked platforms on my profile"
          />
        } />
        {postingLine && <p data-posting-line="">{postingLine}</p>}
        <p data-mods-see-links="">Moderators can see which accounts are linked.</p>
      </div>
      </Card>

      {shown.length === 0 && (
        <EmptyState>No platforms to link</EmptyState>
      )}

      {shown.map(platform => {
        const account = linkedMap.get(platform);
        const isLinked = !!account;
        const identityOnly = account?.identityOnly === true;
        // The posting step: the connect flow, where the site has a link app that can post there.
        const canAllow = identityOnly && configuredPlatforms.includes(platform) && canCrossPost(platform);
        const notes = prelinkNotes.filter((n) => n.platform === platform);
        const isBusy = pending === platform;
        const color = PLATFORM_COLORS[platform] ?? "#888";
        const label = platformLabel(platform);

        return (
          <Tile key={platform}>
          <div className="flex items-center gap-4">
            <div
              className="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg"
              style={{ backgroundColor: `${color}22`, color }}
            >
              <PlatformIcon platform={platform} size="1.1em" />
            </div>

            <div className="flex-1 min-w-0">
              <div className="text-sm font-medium text-body">{label}</div>
              {/* "Disconnected" only where its Reconnect button sits beside it (a sign-in-only link
                  has no Reconnect: it keeps its own row). */}
              {isLinked && account.expired && !identityOnly ? (
                <div className="mt-0.5"><StateLabel tone="warn">Disconnected</StateLabel></div>
              ) : isLinked && identityOnly && identityJoins && IDENTITY_PLATFORMS.includes(platform) ? (
                <>
                  <div className="text-xs text-muted truncate">
                    {account.displayName ?? account.platform} · linked {fullDate(account.linkedAt)}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2">
                    <span className="inline-flex" data-identity-meaning=""><StateLabel>{discordLookLabel(discordLookState(showLinks, discordPuppetKnown), label)}</StateLabel></span>
                    {/* The same one switch as above, offered where its effect is read (task 70): its own
                        write path (toggleShowLinks → PATCH /api/account-links), never set by a link. Named
                        for what it does, so no line under it is needed (task 104). */}
                    {!showLinks && (
                      <button type="button" data-discord-show-links="" onClick={() => { void toggleShowLinks(); }} disabled={savingShow}
                        className="min-h-9 text-xs font-medium px-3 py-1.5 rounded-lg border border-edge bg-surface-1 hover:bg-surface-2 text-body transition-colors disabled:opacity-40">
                        {savingShow ? "…" : "Show my linked platforms"}
                      </button>
                    )}
                  </div>
                </>
              ) : isLinked && identityOnly ? (
                <div className="text-xs text-muted truncate">
                  {account.displayName ?? account.platform} · {identityOnlyLine(label)} {fullDate(account.linkedAt)}
                </div>
              ) : isLinked ? (
                <div className="text-xs text-muted truncate">
                  {account.displayName ?? account.platform} · linked {fullDate(account.linkedAt)}
                </div>
              ) : (
                <div className="text-xs text-muted">Not linked</div>
              )}
              {notes.map((n) => (
                <div key={n.kind} className="text-xs text-muted">{prelinkNoteWords(n.kind, label)}</div>
              ))}
            </div>

            {/* A stream.place reconnect with no stored handle asks for one here, as a first link does. */}
            {isLinked && !(platform === "streamplace" && spHandleOpen) ? (
              <div className="shrink-0 flex items-center gap-3">
                {identityOnly ? (canAllow && (
                  <button
                    onClick={() => handleLink(platform)}
                    disabled={isBusy}
                    className="text-xs font-medium px-3 py-1.5 rounded-lg border border-edge bg-surface-1 hover:bg-surface-2 text-body transition-colors disabled:opacity-40"
                    style={isBusy ? {} : { borderColor: `${color}44` }}
                  >
                    {isBusy ? "…" : allowSendingLabel(label)}
                  </button>
                )) : account.expired ? (
                  <button
                    onClick={() => handleLink(platform, platform === "streamplace" ? storedHandle(account.displayName) : undefined)}
                    disabled={isBusy}
                    className="text-xs font-medium px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 transition-colors disabled:opacity-40"
                  >
                    {isBusy ? "…" : `Reconnect ${label}`}
                  </button>
                ) : (account.missingScopes?.length ?? 0) > 0 && (
                  <button
                    onClick={() => handleLink(platform)}
                    disabled={isBusy}
                    title={`New permissions available: ${account.missingScopes!.join(", ")}`}
                    className="text-xs font-medium px-3 py-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 transition-colors disabled:opacity-40"
                  >
                    {isBusy ? "…" : "Update permissions"}
                  </button>
                )}
                <button
                  onClick={() => handleUnlink(platform)}
                  disabled={isBusy}
                  className="text-xs text-muted hover:text-red-400 transition-colors disabled:opacity-40"
                >
                  {isBusy ? "…" : "Unlink"}
                </button>
              </div>
            ) : platform === "streamplace" && spHandleOpen ? (
              <div className="shrink-0 flex items-center gap-1.5">
                <input
                  value={spHandle}
                  onChange={(e) => setSpHandle(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") handleLink(platform); }}
                  placeholder="handle, e.g. yourname.bsky.social"
                  aria-label="Your Streamplace / Bluesky handle"
                  autoFocus
                  className="w-40 rounded-lg border border-edge bg-surface-1 px-2 py-1.5 text-xs text-body placeholder-muted outline-none focus:border-control-strong"
                />
                <button
                  onClick={() => handleLink(platform)}
                  disabled={isBusy || !spHandle.trim()}
                  className="text-xs font-medium px-3 py-1.5 rounded-lg border border-edge bg-surface-1 hover:bg-surface-2 text-body transition-colors disabled:opacity-40"
                >
                  {isBusy ? "…" : "Continue"}
                </button>
                <button
                  onClick={() => { setSpHandleOpen(false); setSpHandle(""); }}
                  className="text-xs text-muted hover:text-body transition-colors"
                >
                  Cancel
                </button>
              </div>
            ) : !configuredPlatforms.includes(platform) ? null : (
              <button
                onClick={() => handleLink(platform)}
                disabled={isBusy}
                className="shrink-0 text-xs font-medium px-3 py-1.5 rounded-lg border border-edge bg-surface-1 hover:bg-surface-2 text-body transition-colors disabled:opacity-40"
                style={isBusy ? {} : { borderColor: `${color}44` }}
              >
                {isBusy ? "…" : `Link ${label}`}
              </button>
            )}
          </div>
          </Tile>
        );
      })}
    </div>
  );
}
