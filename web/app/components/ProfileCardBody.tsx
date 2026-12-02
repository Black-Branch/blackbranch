"use client";

import { Children, cloneElement, createContext, Fragment, isValidElement, useContext, useEffect, useState, type ReactNode } from "react";
import { useOverflowMark } from "./overflowMark";
import PlatformIcon from "./PlatformIcon";
import PointsIcon from "./PointsIcon";
import { CreditBadge } from "./UserCard";
import { formatCoinsShort, earnedParenthetical } from "@/app/lib/coins";
import { currencyTitle, scoreName } from "@/app/lib/currency";
import { useEarnedBalance, useCoinBalance } from "@/app/lib/useCoinBalance";
import { usernameColor } from "@/app/lib/avatarColor";
import { useImgFallback } from "@/app/lib/useImgFallback";
import { LetterCircle } from "./Avatar";
import { avatarStyle } from "@/app/lib/avatarSize";

import { formatMxid } from "@/app/lib/matrixDisplay";
import { useEncryptionStatus } from "@/app/lib/useEncryptionStatus";
import { signOutEverything } from "@/app/lib/signOutEverything";
import { useBadges, badgesForMatrixId } from "@/app/lib/BadgesContext";
import { CardBanner, StyledName, Pill } from "./profileCardParts";
import PresenceStatusPicker from "./PresenceStatusPicker";
import { type ProfileCardData } from "@/app/lib/profileCardCache";
import { type PageKey } from "@/app/lib/accountPages";
import {
  prefetchProfileCard,
  readProfileCard,
  currentAvatarVersion,
} from "@/app/lib/profileCardPrefetch";
import { Bell, Brain, SlidersHorizontal, ShieldStar, SignOut, Crown, Plugs, PlugsConnected, CaretRight, CaretDown, GearSix } from "@phosphor-icons/react/dist/ssr";
import { dispatchClaimable } from "@/app/lib/claimableEvent";
import { settingsFoldLabel } from "@/app/lib/profileCardFold";
import { SETUP_ENCRYPTION } from "@/app/lib/encryptionWords";
import { profileDescriptor, profileRead } from "@/app/lib/plugins/profile";

// The card's picture on its banner: the avatar scale's xl step.
const CARD_PIC = avatarStyle("xl");

// The own-view profile card — the ROOT page of the account card. The card is
// the identity surface and every account function is a row on it: banner +
// styled name up top, stat pills, then rows (encryption, linked accounts,
// wallet, supporter, mod panel, chat appearance, sign out).
//
// It owns no chrome: AccountCard supplies the shell and the back arrow, and
// every row calls `go`, pushing a page onto the shared stack. That is what
// makes it ONE card rather than a card that spawns others.
//
// The public-facing sibling is UserCard; this one carries the own-only rows
// (wallet balance is own-view only, never public).

/**
 * One account row: a FIXED-WIDTH icon slot, then the label.
 *
 * The slot is the point: row icons are not the same width — a 1.5px status
 * dot, one to four 13px platform glyphs, a crown — so without a fixed slot no
 * two labels start at the same x and the column reads as a ragged list rather
 * than a menu. Anything variable (the linked-platform glyphs) belongs on the
 * RIGHT, where its width costs nothing.
 */
/** Home's own card: each row keeps to one line (its counted height, cardRows.ts). */
const OneLineRows = createContext(false);

/** A row's words on one line, ending in an ellipsis: each run of text (and each plain span of it)
 *  truncates; a right-hand cluster (ml-auto: the platform marks, a balance) keeps its size. */
function oneLineWords(children: ReactNode): ReactNode {
  return Children.map(children, (c) => {
    if (typeof c === "string" || typeof c === "number") return <span className="min-w-0 truncate">{c}</span>;
    if (!isValidElement<{ children?: ReactNode; className?: string }>(c)) return c;
    if (c.type === Fragment) return oneLineWords(c.props.children);
    if (c.type === "span" && !(c.props.className ?? "").includes("ml-auto")) return cloneElement(c, { className: `${c.props.className ?? ""} min-w-0 truncate`.trim() });
    if (c.type === "span") return cloneElement(c, { className: `${c.props.className} shrink-0` });
    return c;
  });
}

function Row({ icon, onClick, children }: {
  icon?: React.ReactNode;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const oneLine = useContext(OneLineRows);
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-surface-1 text-xs text-secondary hover:text-strong transition-colors text-left${oneLine ? " whitespace-nowrap overflow-hidden" : ""}`}
    >
      {icon !== undefined && (
        <span className="w-3.5 flex items-center justify-center shrink-0">{icon}</span>
      )}
      {oneLine ? oneLineWords(children) : children}
    </button>
  );
}

export default function ProfileCardBody({
  matrixId,
  canonicalId = null,
  onNavigate,
  onOpenMod,
  onOpenAdmin = () => { dispatchClaimable("bb:open-adminpanel"); },
  avatarVer = currentAvatarVersion(), foldRows = false, sections, onFold, onLines }: {
  matrixId: string;
  canonicalId?: string | null;
  onNavigate: (key: PageKey) => void;
  /** Opens the host's ModWindow — the mod panel is a tool window, not a page. */
  onOpenMod: () => void;
  /** Opens the host's AdminWindow. Default: the claimable open event. */
  onOpenAdmin?: () => void;
  /** Shared monotonic cache-buster (profileCardPrefetch), owned by AccountCard
   *  so an avatar uploaded on the Edit page refreshes this view behind it. */
  avatarVer?: number;
  /** Home\'s own card: the account rows sit behind one "Settings ›"
   *  row that opens them in place. The user-menu card never sets it. */
  foldRows?: boolean;
  /** Home's own card (task 102): which sections show — stats, status, the account open, half (its
   *  first row) or not at all — each folded by its own control (onFold: the switch and whether it
   *  is now folded). Every part has one height there, the one Home counts (cardRows.ts): the name on
   *  one line, the bio and the plugin's read line one clamped line each (counted whether or not
   *  they exist: the page cannot know at first paint), one row of pills, the status choices two by
   *  two; the card fills its cell and its banner takes what is left. The user-menu card never
   *  sets it. */
  sections?: { stats: boolean; status: boolean; account: "open" | "half" | "none";
    /** The Mod panel and Admin panel rows: drawn from the same two flags Home counts them from. */
    mod: boolean; admin: boolean };
  onFold?: (key: "t" | "s" | "a", folded: boolean) => void;
  /** Home: told what the card draws once its data is in (a bio line, a read line) — Home counts the
   *  card's rows from it (features/home/useOwnFacts.ts). */
  onLines?: (lines: { bio: boolean; read: boolean }) => void;
}) {
  // The loaded card batch (me/pronouns/color/style/stats/credit/links) as ONE
  // state object — it loads as one unit (profileCardPrefetch), so it renders
  // from one state. Seeded from the warm cache during the FIRST render (not in
  // an effect) so a warm card paints populated with no intermediate empty pass.
  const [data, setData] = useState<ProfileCardData | null>(() => readProfileCard(matrixId));
  // A failure belongs to one avatar version, rather than a boolean an effect has
  // to reset: a new version is a new URL, so it is worth another try automatically.
  const { ok: avatarOk, ref: avatarRef, onError: onAvatarError } = useImgFallback(avatarVer);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [rowsOpenHere, setRowsOpen] = useState(false);
  const rowsOpen = sections ? sections.account === "open" : rowsOpenHere;
  const home = !!sections;
  /** A section's fold on Home: ONE element in both states (focus stays on it across a fold). */
  const fold = (key: "t" | "s", word: string, open: boolean) => (
    <button
      type="button"
      data-me-fold={key}
      aria-label={`${open ? "Fold" : "Open"} ${word}`}
      aria-expanded={open}
      onClick={() => onFold?.(key, open)}
      className="absolute top-2 right-2 z-10 h-6 w-6 inline-flex items-center justify-center rounded text-muted hover:text-strong hover:bg-surface-2 outline-none focus-visible:ring-1 focus-visible:ring-edge-bright"
    >
      <CaretDown size={12} weight="bold" className={open ? "" : "-rotate-90"} aria-hidden />
    </button>
  );

  const nameOver = useOverflowMark(), pillsOver = useOverflowMark();
  const badges = useBadges();
  const coinBalance = useCoinBalance(true);
  const earnedPoints = useEarnedBalance(true);
  const { verdict, pendingVerification, dotClass } = useEncryptionStatus();

  // One batch in, one paint out — no pop-in.
  // Warm cache: the card paints fully populated immediately, then background
  // revalidation updates state silently. Cold: every section lands together.
  useEffect(() => {
    let cancelled = false;
    prefetchProfileCard({ matrixId, canonicalId: canonicalId ?? null })
      .then((d) => { if (!cancelled) setData(d); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [matrixId, canonicalId]);

  const me = data?.me ?? null;
  const pronouns = data?.pronouns ?? null;
  const color = data?.color ?? null;
  const style = data?.style ?? null;
  const stats = data?.stats ?? null;
  // The install plugin's descriptor pill and read of the person (app/lib/plugins/profile.ts).
  const descriptor = stats?.found ? profileDescriptor(stats) : null;
  const read = stats?.found ? profileRead(stats) : null;
  const credit = data?.credit ?? null;
  const hasBio = !!me?.bio, hasRead = !!read, loaded = data !== null;
  useEffect(() => { if (loaded) onLines?.({ bio: hasBio, read: hasRead }); }, [loaded, hasBio, hasRead, onLines]);
  const linkedPlatforms = data?.linkedPlatforms ?? [];
  const bannerMxc = data?.me?.bannerMxc ?? null;

  // Same rule as useSubscriptionStatus (tier != null = active own sub / staff
  // comp) — reusing the card's own /api/me response instead of a second fetch.
  const subscribed = me?.tier != null;

  const displayName = me?.displayName || formatMxid(matrixId);
  const nameColor = color ?? usernameColor(displayName);
  const ownBadges = badgesForMatrixId(badges, matrixId);
  const memberSince = me?.memberSince
    ? new Date(me.memberSince).toLocaleDateString(undefined, { month: "short", year: "numeric" })
    : null;

  // The stat pills (the public stream profile), drawn in either shape of the card.
  const pills = (
    <>
      {credit !== null && (
        <Pill label={scoreName()} title={`${scoreName()}: the up and down votes on your messages`}>
          <CreditBadge credit={credit} className="text-2xs" />
        </Pill>
      )}
      {stats?.found && (
        <>
          {stats.isMember && <Pill>{stats.subTier ?? "Member"}</Pill>}
          {descriptor && <Pill label={descriptor.label}>{descriptor.value}</Pill>}
          {stats.intelligenceTier && <Pill label="Int">{stats.intelligenceTier}</Pill>}
          <Pill label="Messages">{stats.activity ?? 0}</Pill>
          <Pill label="Streams">{stats.streams ?? 0}</Pill>
        </>
      )}
    </>
  );

  return (
    <div className={home ? "pb-2 flex-1 flex flex-col" : "pb-2"}>
      {/* ── Banner + avatar (shared card language) ── */}
      <CardBanner
        displayName={displayName}
        bannerMxc={bannerMxc}
        grow={home}
        avatar={
          avatarOk ? (
            <img
              src={`/api/avatar/me?v=${avatarVer}`}
              alt={displayName}
              ref={avatarRef}
              onError={onAvatarError}
              className="avatar" style={CARD_PIC}
            />
          ) : (
            <LetterCircle name={displayName} className="avatar text-xl font-bold text-strong" style={CARD_PIC} />
          )
        }
      />

      {/* ── Name (as chat renders it) + badges + identity line ── */}
      <div className="px-4 pt-2">
        {/* Edit sits BESIDE the name, not on the banner and not beside the pfp.
            It reads as "edit this identity" only when it is next to the
            identity; over the banner it would cover the image the user just
            uploaded, and beside the pfp it would look like an avatar control.
            `gap-3` rather than a margin so the wrap keeps the spacing — a long
            styled name (Elegant runs wide) drops the button to its own line. */}
        <div className={`flex items-center gap-3 ${home ? "flex-nowrap" : "flex-wrap"}`}>
          {home
            ? <div ref={nameOver} className="min-w-0 h-[calc(var(--text-sm)*2.3143)] flex items-center overflow-hidden whitespace-nowrap data-over:[mask-image:linear-gradient(to_right,#000_calc(100%-1.5rem),transparent)]"><StyledName name={displayName} color={nameColor} style={style} badges={ownBadges} fit={1} fitHeight /></div>
            : <StyledName name={displayName} color={nameColor} style={style} badges={ownBadges} fit={1} />}
          <button
            type="button"
            onClick={() => onNavigate("edit")}
            className="px-2 py-1 rounded-md bg-surface-2 hover:bg-surface-3 text-2xs text-body transition-colors shrink-0"
          >
            ✎ Edit profile
          </button>
        </div>
        <p className={`text-2xs text-muted mt-0.5${home ? " truncate" : ""}`}>
          {formatMxid(matrixId)}
          {pronouns && <> · {pronouns}</>}
          {memberSince && <> · member since {memberSince}</>}
        </p>
        {/* Home's own card: one clamped line (the height cardRows.ts counts for it). */}
        {me?.bio && <p className={`text-xs text-body mt-1 break-words${home ? " line-clamp-1" : ""}`}>{me.bio}</p>}
      </div>

      {home ? (
        // Home: stats and status, each with its own fold; side by side when the card spans the
        // whole line (globals.css "Home grid", [data-me-row]).
        <div data-me-row>
          <div className="relative min-w-0" data-me-section="stats">
            {fold("t", "stats", sections!.stats)}
            {sections!.stats ? (
              <>
                {(credit !== null || stats?.found) && (
                  // The pills clip INSIDE the padding (pr-9 keeps the fold arrow's room), fading out
                  // at their end only when they do not all fit.
                  <div className="px-4 pt-2.5 pr-9">
                    <div ref={pillsOver} className="flex flex-nowrap gap-1.5 overflow-hidden data-over:[mask-image:linear-gradient(to_right,#000_calc(100%-2rem),transparent)]">
                      {pills}
                    </div>
                  </div>
                )}
                {read && <p className="px-4 pt-2 text-xs text-body-dim italic leading-snug line-clamp-1">“{read}”</p>}
              </>
            ) : (
              <p className="px-4 pt-2.5 text-2xs text-muted">Stats</p>
            )}
          </div>
          <div className="relative min-w-0" data-me-section="status">
            {fold("s", "status", sections!.status)}
            {sections!.status ? <PresenceStatusPicker twoByTwo /> : <p className="px-5 pt-3 text-3xs uppercase tracking-wider text-muted">Status</p>}
          </div>
        </div>
      ) : (
        <>
          {(credit !== null || stats?.found) && <div className="px-4 pt-2.5 flex flex-wrap gap-1.5">{pills}</div>}
          {read && <p className="px-4 pt-2 text-xs text-body-dim italic leading-snug">“{read}”</p>}
          <PresenceStatusPicker />
        </>
      )}

      {/* ── Account rows — the card IS the menu ── */}
      {sections?.account !== "none" && <OneLineRows.Provider value={home}><div className="px-2 pt-3" data-me-section="account">
        {(foldRows || home) && (
          <Row onClick={() => (home ? onFold?.("a", rowsOpen) : setRowsOpen((v) => !v))} icon={rowsOpen ? <CaretDown size={13} weight="bold" /> : <CaretRight size={13} weight="bold" />}>
            {rowsOpen ? "Account" : settingsFoldLabel({ verdict, pendingVerification: !!pendingVerification })}
          </Row>
        )}
        {((!foldRows && !home) || rowsOpen) && (
          <>
        <Row
          onClick={() => onNavigate("security")}
          // Always rendered now, including before Matrix has loaded — the dot
          // falls through to red for an unknown verdict, and a device that HAS
          // been set up reports green from the remembered verdict. The row used
          // to say "Encryption needs setup" with no dot beside it.
          icon={<span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />}
        >
          {pendingVerification
            ? "Verification pending"
            : verdict === "green"
            ? "Encryption ready"
            : SETUP_ENCRYPTION}
          {!!pendingVerification && (
            <span className="text-3xs px-1 py-px rounded bg-yellow-400/20 border border-yellow-400/30 text-yellow-400 font-medium leading-none">
              verify
            </span>
          )}
        </Row>
        <Row
          onClick={() => onNavigate("accounts")}
          // An icon for the EMPTY case too — otherwise the one row most worth
          // noticing would be the only one without a glyph. Plugs vs
          // PlugsConnected says which state you are in before the label does.
          icon={linkedPlatforms.length > 0 ? <PlugsConnected size={13} /> : <Plugs size={13} />}
        >
          {linkedPlatforms.length > 0 ? "Linked accounts" : "Link a platform account"}
          {/* The per-platform glyphs move to the RIGHT: there can be four of
              them, and a variable-width leading cluster is what stopped the
              labels lining up. */}
          {linkedPlatforms.length > 0 && (
            <span className="ml-auto flex items-center gap-1 text-body-dim">
              {linkedPlatforms.map((p) => <PlatformIcon key={p} platform={p} size={13} />)}
            </span>
          )}
        </Row>
        <Row onClick={() => onNavigate("store")} icon={<PointsIcon size={13} />}>
          {currencyTitle()}
          {/* "1,475q (475q earned)" — total, then how much of it was EARNED rather than
              bought. Both carry the glyph: two bare numbers side by side would
              not say that either is the currency.

              The parenthetical is shown even when it equals the total: the
              case an omit-when-equal rule would hide is every viewer who has
              never bought any — almost everyone, and the people for whom "all
              of this is yours" is the useful fact. Shared with the store header
              via earnedParenthetical so the two can never disagree. */}
          {coinBalance !== null && (
            <span className="ml-auto tabular-nums text-yellow-500/90">
              {formatCoinsShort(coinBalance)}
              <span className="text-muted">{earnedParenthetical(earnedPoints)}</span>
            </span>
          )}
        </Row>
        <Row
          onClick={() => onNavigate("support")}
          // Crown, not a text "★": a text glyph among icons has a different
          // width and weight from everything else, and the mod row's
          // ShieldStar already carries a star.
          icon={<Crown size={13} weight="fill" className="text-amber-400" />}
        >
          {subscribed ? (
            <>Supporter <span className="ml-auto text-muted">Manage</span></>
          ) : (
            <span className="text-accent">Become a supporter</span>
          )}
        </Row>
        {(sections ? sections.mod : me?.isMod) && (
          <Row onClick={onOpenMod} icon={<ShieldStar size={13} weight="bold" />}>
            Mod panel
          </Row>
        )}
        {(sections ? sections.admin : badges.isAdmin) && (
          <Row onClick={onOpenAdmin} icon={<GearSix size={13} weight="bold" />}>
            Admin panel
          </Row>
        )}
        <Row onClick={() => onNavigate("appearance")} icon={<SlidersHorizontal size={13} />}>
          Settings
        </Row>
        <Row onClick={() => onNavigate("privacy")} icon={<Brain size={13} />}>
          Privacy
        </Row>
        <Row onClick={() => onNavigate("notifications")} icon={<Bell size={13} />}>
          Notifications
        </Row>
        <Row
          onClick={() => {
            // First click arms; second click confirms → full session-unit
            // teardown (see signOutEverything's OTK-conflict invariant).
            if (!confirmSignOut) { setConfirmSignOut(true); return; }
            signOutEverything();
          }}
          icon={<SignOut size={13} />}
        >
          {confirmSignOut
            ? <span className="text-red-400 font-semibold">Click again to confirm</span>
            : "Sign out"}
        </Row>
          </>
        )}
      </div></OneLineRows.Provider>}

      {/* About + Terms & Privacy — this is where a signed-in viewer finds them
          (ChatSidebar's signed-out row keeps them reachable pre-auth). */}
      <p className="block px-3 pt-1.5 pb-0.5 text-center text-2xs text-muted">
        <a href="/about" className="hover:text-secondary transition-colors">
          About
        </a>
        {" · "}
        <a href="/legal" className="hover:text-secondary transition-colors">
          Terms &amp; Privacy
        </a>
      </p>
    </div>
  );
}
