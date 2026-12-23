"use client";

// The Admin Panel's body: the one home for this install's settings — Overview · Site · Community ·
// Moderation · Stream · Platforms · Payments · Announcements · AI · System. The layout is the account windows'
// layout — a search across the top, then ONE rail of every place (grouped, one level deep) beside
// the place's content.
//
// Switching places is client state inside this one mounted panel: focus stays on the rail,
// what was loaded stays loaded. In the page form (`/admin?at=<address>`, the pop-out) each switch
// writes the place's address with history.pushState and back/forward re-read it, so a place is
// still a link; the floating window leaves the address bar alone.
//
// Getting to a setting: the search lists the settings, cards and places a query names (adminFind.ts)
// and choosing one opens its place and marks it (adminMark.ts); an address does the same from a
// link or a Doctor "Open it" (adminAddress.ts); with nothing named the panel reopens where this
// person left it on this device (adminReopen.ts).
//
// Every route behind this checks is_admin itself; the page's server guard and this component are
// not the guard.

import { createElement, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createLatestRead } from "@/app/lib/latestRead";
import {
  Cpu, Robot, ChartBar, ShieldCheck, Lifebuoy, Database, VideoCamera, SpeakerHigh,
  ClockCounterClockwise, CreditCard, YoutubeLogo, TwitchLogo, Broadcast, Butterfly, DiscordLogo,
  GlobeSimple, Coins, Users, UsersThree, Smiley, Timer, Gauge, Medal, Ticket, Brain, Stethoscope, ArrowsClockwise, Browsers, WebhooksLogo, Megaphone, Wallet,
  SignIn, ChatCircle, Scales, HardDrives, PaypalLogo, HandCoins, SquaresFour, FilmStrip,
} from "@phosphor-icons/react/dist/ssr";
import { Notice, Rail, RailLayout } from "@/app/components/chrome";
import { getJson } from "@/app/lib/http";
import { lsGetJSON, lsSetJSON } from "@/app/lib/safeLocalStorage";
import type { InstanceView } from "@/app/lib/instanceAdminView";
import { ADMIN_PLUGIN_PANELS } from "@/app/lib/plugins/admin";
import { keyInstalled } from "@/app/lib/plugins/installed";
import {
  PaymentHistory, TimerControls, SupportBarControls, EffectsControls, BadgesAdmin, SupportTickets, ModeratorList, StaffList, AdminList,
  OtherPanelHits, searchModPlaces,
} from "@/app/features/moderation";
import {
  adminRail, adminAtHref, adminSearch, keyGroupsFor, guidesFor, isAdminSection, isAiPlace, legacyAddress, placeWords, ADMIN_HOME,
  type AdminRailItem, type AiSub,
} from "./adminLayout";
import { resolveAdminAddress, type AdminTarget } from "./adminAddress";
import { placeAlias } from "./adminMoves";
import { adminFind, type AdminHit } from "./adminFind";
import { findMarkTarget, markElement } from "./adminMark";
import { LEFT_AT_KEY, readLeftAt, reopenAddress, whoTag } from "./adminReopen";
import SetupGuides from "./SetupGuides";
import { guideCard } from "./keyRowText";
import KeyCards from "./KeyCards";
import AiPanel from "./AiPanel";
import PointsPanel from "./PointsPanel";
import DoctorPanel, { type Opener } from "./DoctorPanel";
import OverviewPanel from "./OverviewPanel";
import UpdatesPanel from "./UpdatesPanel";
import UpdateNotice from "./UpdateNotice";
import RigPanel from "./RigPanel";
import OverlaysPanel, { OverlayAddresses } from "./OverlaysPanel";
import EmotesPanel from "./EmotesPanel";
import GifSettingsCard from "./GifSettingsCard";
import CommunityPanel from "./CommunityPanel";
import DiscordLinksPage from "./DiscordLinksPage";
import WebhooksPanel from "./WebhooksPanel";
import { CaptionsSpend } from "./CaptionsSpend";
import { PeerTubeConnect } from "./PeerTubeConnect";
import { TwitchBotConnect } from "./TwitchBotConnect";
import AnnouncePanel from "./AnnouncePanel";
import TiersPanel from "./TiersPanel";
import EconomyPanel from "./EconomyPanel";
import PastStreamsPanel from "./PastStreamsPanel";

const ic = (C: typeof Cpu) => createElement(C, { size: 18, weight: "bold" });
// By place id.
const ICON: Record<string, ReactNode> = {
  overview: ic(SquaresFour),
  "name-and-look": ic(GlobeSimple), "sign-in": ic(SignIn), chat: ic(ChatCircle), "legal-pages": ic(Scales), points: ic(Coins), badges: ic(Medal),
  community: ic(UsersThree), discord: ic(DiscordLogo), "support-tickets": ic(Ticket),
  moderators: ic(Users), automod: ic(ShieldCheck),
  player: ic(Browsers), "past-streams": ic(FilmStrip), obs: ic(VideoCamera), timer: ic(Timer), "support-bar": ic(Gauge), voice: ic(SpeakerHigh), webhooks: ic(WebhooksLogo),
  youtube: ic(YoutubeLogo), twitch: ic(TwitchLogo), kick: ic(Broadcast), streamplace: ic(Butterfly), emotes: ic(Smiley),
  "payments-stripe": ic(CreditCard), "payments-paypal": ic(PaypalLogo), "payments-services": ic(HandCoins), "payment-history": ic(ClockCounterClockwise), "points-economy": ic(Wallet),
  announcements: ic(Megaphone),
  models: ic(Cpu), bot: ic(Robot), scoring: ic(ChartBar), helpdesk: ic(Lifebuoy), embeddings: ic(Database),
  doctor: ic(Stethoscope), updates: ic(ArrowsClockwise), server: ic(HardDrives),
};
const PLUGIN_ICON = ic(Brain);

/** The setting or card to bring into view once its place shows. `n` makes asking again re-mark. */
type Mark = { key: string | null; card: string | null; label: string; shownWhen: AdminTarget["shownWhen"]; n: number };

/** What the address bar names, read back after back/forward: `?at=` or the old section/sub. */
function addressFromLocation(rail: readonly AdminRailItem[]): string | null {
  const at = new URLSearchParams(window.location.search).get("at");
  if (at) return at;
  const m = /^\/admin\/([^/?#]+)/.exec(window.location.pathname);
  if (!m || !isAdminSection(m[1]!)) return null;
  return legacyAddress(rail, m[1]!, new URLSearchParams(window.location.search).get("sub"));
}

/** A stored value as the words the place uses: a switch's "true" is "on". */
const valueWords = (v: string) => (v === "true" ? "on" : v === "false" ? "off" : v);

/** How often the view is read again while a row says "Can't change yet" (used just below).
 *  @test-only exported so adminPanelNotYet.render.test.ts picks this panel's timer out of the clock it drives. */
export const NOT_YET_POLL_MS = 5_000;

export default function AdminPanel({ section, initialSub, at, ask = 0, syncUrl = false, onPlace, onOpenMod, onLeave }: {
  /** The place named by the old address form (section + sub, adminMoves.ts). Absent with `at`: nothing named. */
  section?: string;
  initialSub?: string;
  /** An address to open on and mark (a place, card or setting id). Wins over section/sub. */
  at?: string;
  /** A new ask for a place (even the same one) — the host bumps it. */
  ask?: number;
  /** Opens the Mod Panel on a place — the search lists its places too. */
  onOpenMod?: (place: string) => void;
  /** The page form: keep `/admin?at=<address>` in the address bar. */
  syncUrl?: boolean;
  /** Told the open place's URL on every switch (the window's pop-out opens that place). */
  onPlace?: (href: string) => void;
  /** Closes the window: a place that sent the person elsewhere on the site (the Stream tab). */
  onLeave?: () => void;
}) {
  const rail = useMemo(() => adminRail(ADMIN_PLUGIN_PANELS), []);
  const resolve = useCallback((a: string) => resolveAdminAddress(a, rail, { installed: keyInstalled }), [rail]);
  const named = !!at || !!section;
  const home = ADMIN_HOME;
  // Where it opens: the named address, else the named section/sub, else home (until the device's
  // record of where this person left it is read, below).
  const first = (): { id: string; mark: Mark | null; missing: boolean } => {
    const t = at ? resolve(at) : null;
    if (t) return { id: t.item.id, mark: t.card || t.key ? { key: t.key, card: t.card?.id ?? null, label: t.key ? t.card?.title ?? "" : t.card?.title ?? "", shownWhen: t.shownWhen, n: 0 } : null, missing: false };
    if (section) return { id: resolve(legacyAddress(rail, section, initialSub))?.item.id ?? home, mark: null, missing: false };
    return { id: home, mark: null, missing: !!at };
  };
  const [start] = useState(first);
  const [itemId, setItemId] = useState<string>(start.id);
  const [mark, setMark] = useState<Mark | null>(start.mark);
  // Nothing named: the place waits for the record (one request) instead of flashing home first.
  const [decided, setDecided] = useState(named);
  const moved = useRef(named);
  const who = useRef<string | null>(null);
  const [msg, setMsg] = useState<string | null>(start.missing ? "That link names nothing on this install, so the panel opened on its first page." : null);
  const [said, setSaid] = useState("");

  // A new place asked for from outside (the mod panel's search, the Stream tab, a link) moves the
  // open panel there, and marks what it names.
  const asked = `${section ?? ""}/${initialSub ?? ""}/${at ?? ""}/${ask}`;
  const [seenAsk, setSeenAsk] = useState(asked);
  const [firstAsk] = useState(asked);
  if (asked !== seenAsk) {
    setSeenAsk(asked);
    const f = first();
    setItemId(f.id);
    setMark(f.mark && { ...f.mark, n: (mark?.n ?? 0) + 1 });
    setDecided(true);
  }
  // An ask after the first one is the person's: the device's record no longer moves the panel.
  useEffect(() => { if (seenAsk !== firstAsk) moved.current = true; }, [seenAsk, firstAsk]);

  // Who is here (the record is per person), then — when nothing was named and the person has not
  // moved yet — the place they left the panel on, on this device. `who` is the person's tag, never
  // their id (adminReopen.ts).
  useEffect(() => {
    let off = false;
    getJson<{ matrixId?: string }>("/api/me", { cache: "no-store" })
      .then(async (me) => {
        const tag = typeof me.matrixId === "string" && me.matrixId ? await whoTag(me.matrixId) : null;
        if (off) return;
        who.current = tag;
        if (moved.current) return;
        // A record made before a place moved holds its old id: it opens the place that holds it now.
        const back = reopenAddress(readLeftAt(lsGetJSON<unknown>(LEFT_AT_KEY, null)), who.current, (a) => rail.some((x) => x.id === placeAlias(a)));
        const it = back ? rail.find((x) => x.id === placeAlias(back)) : null;
        if (it) setItemId(it.id);
      })
      .catch(() => {})
      .finally(() => { if (!off) setDecided(true); });
    return () => { off = true; };
  }, [rail]);

  // Back/forward in the page form: the URL is the truth for which place shows.
  useEffect(() => {
    if (!syncUrl) return;
    const onPop = () => {
      const a = addressFromLocation(rail);
      const t = a ? resolve(a) : null;
      if (t) setItemId(t.item.id);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [syncUrl, rail, resolve]);

  const [search, setSearch] = useState("");
  const go = useCallback((id: string) => {
    setItemId(id);
    setSearch("");
    setDecided(true);
    moved.current = true;
    const it = rail.find((x) => x.id === id);
    // Native pushState: Next (≥ 14.1) syncs usePathname/useSearchParams with it and does NOT
    // re-render the server page — the panel stays mounted, focus stays on the rail.
    if (!it) return;
    if (syncUrl) window.history.pushState(null, "", adminAtHref(it.id));
    onPlace?.(adminAtHref(it.id));
    if (who.current) lsSetJSON(LEFT_AT_KEY, { who: who.current, at: it.id });
  }, [rail, syncUrl, onPlace]);

  /** Opens an address: its place, then its card or setting brought into view and marked. A
   *  Doctor button and a search result both come here. */
  const open = useCallback((address: string): boolean => {
    const t = resolve(address);
    if (!t) return false;
    go(t.item.id);
    setMark((m) => (t.card || t.key ? { key: t.key, card: t.card?.id ?? null, label: t.card?.title ?? "", shownWhen: t.shownWhen, n: (m?.n ?? 0) + 1 } : null));
    return true;
  }, [resolve, go]);
  const opener = useMemo<Opener>(() => ({ can: (a) => !!resolve(a), open: (a) => { open(a); } }), [resolve, open]);

  const [inst, setInst] = useState<InstanceView | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The newest read's answer wins: a slower, earlier one that lands after it is dropped (latestRead.ts).
  const reads = useRef(createLatestRead());
  const loadInst = useCallback(() => {
    const token = reads.current.start();
    getJson<InstanceView>("/api/admin/instance", { cache: "no-store" })
      .then((v) => { if (reads.current.isLatest(token)) { setInst(v); setError(null); } })
      .catch((e: unknown) => { if (reads.current.isLatest(token)) setError(e instanceof Error ? e.message : "could not load"); })
      .finally(() => reads.current.done());
  }, []);
  useEffect(() => { loadInst(); }, [loadInst]);
  // A row that says "Can't change yet" (stream-api's first minute, stream-ingest not reported yet):
  // the view is read again on ONE timer while any row says it, and the timer stops when none does —
  // the control comes back without a reload (task 101, third review item 3).
  const notYet = !!inst?.keys.some((k) => k.notYet);
  useEffect(() => {
    if (!notYet) return;
    // Not while a read is out, and not while the tab is hidden.
    const t = setInterval(() => { if (!reads.current.busy() && document.visibilityState !== "hidden") loadInst(); }, NOT_YET_POLL_MS);
    return () => clearInterval(t);
  }, [notYet, loadInst]);

  // The mark: once the place shows its card (the settings load after the place), bring the row —
  // or, when the row is hidden until another setting holds a value, its card — into view.
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = body.current;
    if (!mark || !root) return;
    let done = false;
    const tryMark = () => {
      const found = findMarkTarget(root, mark.key, mark.card);
      if (!found) return false;
      done = true;
      markElement(found.el);
      // A row's name (SettingRows' data-row-label), never its "?" or its value.
      const what = found.row ? found.el.querySelector("[data-row-label]")?.textContent ?? mark.label : mark.label;
      setSaid(`Showing ${what}.`);
      if (mark.key && !found.row && mark.shownWhen) {
        setMsg(`It shows once ${mark.shownWhen.label} is ${mark.shownWhen.is.map(valueWords).join(" or ")}.`);
      }
      return true;
    };
    if (tryMark()) return;
    const mo = new MutationObserver(() => { if (!done && tryMark()) mo.disconnect(); });
    mo.observe(root, { childList: true, subtree: true });
    const t = window.setTimeout(() => { mo.disconnect(); if (!done) setMsg("It is not shown on this page right now."); }, 8_000);
    return () => { mo.disconnect(); window.clearTimeout(t); };
  }, [mark, itemId]);

  const found = useMemo(() => adminFind(search, rail, { installed: keyInstalled, ownerPlugin: inst?.ownerPlugin !== false, extra: placeWords }), [search, rail, inst?.ownerPlugin]);
  // The rail keeps the places a result is on, beside the places the old words match.
  const onPlaces = new Set(found.hits.map((h) => h.item));
  const matches = search.trim() ? rail.filter((x) => onPlaces.has(x.id) || adminSearch([x], search).length > 0) : rail;
  const item: AdminRailItem = matches.find((x) => x.id === itemId) ?? (search.trim() ? matches[0] : undefined) ?? rail.find((x) => x.id === itemId) ?? rail[0]!;
  const elsewhere = onOpenMod ? searchModPlaces(search) : [];
  const items = matches.map((x) => ({
    key: x.id, label: x.label, group: x.group, icon: ICON[x.id] ?? (x.plugin ? PLUGIN_ICON : undefined),
  }));
  const choose = (h: AdminHit) => { if (!open(h.address)) go(h.item); };

  return (
    // The size container for RailLayout's icon-rail query is this wrapper — a container query
    // cannot match its own container (chrome.css).
    <div data-scroll-inner className="p-3" style={{ containerType: "inline-size" }}>
      <input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        onKeyDown={(e) => {
          // Enter takes the first result; Escape clears the search.
          if (e.key === "Enter" && found.hits[0]) { e.preventDefault(); choose(found.hits[0]); }
          if (e.key === "Escape" && search) { e.preventDefault(); setSearch(""); }
        }}
        placeholder="Search settings"
        aria-label="Search the admin panel"
        aria-describedby={search.trim() ? "admin-find-results" : undefined}
        className="mb-2 w-full shrink-0 rounded bg-raised border border-edge px-2 py-1 text-xs text-body placeholder:text-muted focus:outline-none focus:border-strong"
      />
      {search.trim() && <FindResults id="admin-find-results" found={found} onChoose={choose} elsewhere={elsewhere.length > 0} />}
      {elsewhere.length > 0 && onOpenMod && (
        <OtherPanelHits title="In the mod panel" hits={elsewhere} onOpen={(h) => { setSearch(""); onOpenMod(h.id); }} />
      )}
      {msg && <div className="mb-2 shrink-0"><Notice><p className="text-xs text-body-dim break-words">{msg}</p></Notice></div>}
      <p role="status" className="sr-only" data-mark-said>{said}</p>
      <RailLayout
        fill
        compact="picker"
        pickerLabel={`${item.group} · ${item.label}`}
        current={item.id}
        rail={
          items.length
            ? <Rail items={items} value={item.id} onChange={go} label="Admin panel sections" fold foldKey="bb_admin_rail_open" expandAll={!!search.trim()} />
            : <p className="p-2 text-xs text-muted">No place matches; the lines above say where to look.</p>
        }
      >
        <div ref={body} className="space-y-4 pb-3" data-admin-place={item.id}>
          {item.id !== "updates" && <UpdateNotice onOpen={() => open("updates")} />}
          {decided
            ? <AdminPlace item={item} rail={rail} inst={inst} error={error} loadInst={loadInst} note={setMsg} go={go} open={opener} onLeave={onLeave} />
            : <p role="status" className="text-sm text-muted">Opening…</p>}
        </div>
      </RailLayout>
    </div>
  );
}

/** The search's results under the box: settings, cards and places (choosing one opens it and
 *  marks it), the answers that point out of the panel, or what to try. Full width, one per line, so
 *  a thumb can take one on a phone. */
function FindResults({ id, found, onChoose, elsewhere }: { id: string; found: ReturnType<typeof adminFind>; onChoose: (h: AdminHit) => void; elsewhere: boolean }) {
  return (
    <div id={id} className="mb-2 space-y-1" data-find-results>
      {found.hits.length > 0 && (
        <ul aria-label="Settings that match" className="overflow-hidden rounded-lg border border-edge bg-surface-1">
          {found.hits.map((h) => (
            <li key={h.address} className="border-t border-edge first:border-t-0">
              <button type="button" onClick={() => onChoose(h)} data-hit={h.address}
                className="flex min-h-8 w-full flex-wrap items-baseline gap-x-2 px-3 py-1.5 text-left text-xs hover:bg-surface-2 outline-none focus-visible:bg-surface-2 focus-visible:ring-1 focus-visible:ring-edge-bright">
                <span className="font-medium text-body">{h.label}</span>
                <span className="text-muted">{h.kind === "place" ? h.where.split(" · ")[0] : h.where}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {found.outside.map((s) => <p key={s} className="px-1 text-xs text-secondary" data-find-outside>{s}</p>)}
      {found.nothing && !elsewhere && <p className="px-1 text-xs text-muted" data-find-nothing>{found.nothing}</p>}
    </div>
  );
}

function AdminPlace({ item, rail, inst, error, loadInst, note, go, open, onLeave }: {
  item: AdminRailItem; rail: readonly AdminRailItem[]; inst: InstanceView | null; error: string | null; loadInst: () => void; note: (m: string) => void; onLeave?: () => void;
  /** Opens another place (an empty state's link to its setup). */
  go: (id: string) => void;
  /** Opens an address and marks it (a Doctor fix line's "Open it"). */
  open: Opener;
}) {
  const id = item.id;
  // A plugin's place renders its own panel; an AI place without one lists its tasks (below).
  let pluginAi = false;
  if (item.plugin) {
    const P = ADMIN_PLUGIN_PANELS.find((p) => p.section === item.section && p.key === id);
    if (P?.Panel) return <P.Panel note={note} />;
    if (!P || item.section !== "ai") return null;
    pluginAi = true;
  }
  // These read their own data and do not wait for the settings view (only the Overview's state
  // words fill in once it arrives).
  if (id === "overview") return <OverviewPanel rail={rail} inst={inst} opener={open} go={go} />;
  if (id === "doctor") return <DoctorPanel opener={open} />;
  if (id === "updates") return <UpdatesPanel />;
  if (id === "payment-history") return <PaymentHistory onSetup={() => go("payments-stripe")} />;
  if (id === "points-economy") return <EconomyPanel />;
  if (id === "past-streams") return <PastStreamsPanel note={note} />;
  if (id === "timer") return <TimerControls note={note} />;
  // The support bar's and the alerts' controls, each with its overlay address beside it.
  if (id === "support-bar") return (
    <>
      <SupportBarControls note={note} /><OverlayAddresses ids={["support-bar"]} />
      <EffectsControls note={note} /><OverlayAddresses ids={["alert"]} />
    </>
  );
  if (id === "badges") return <BadgesAdmin />;
  if (id === "support-tickets") return <SupportTickets note={note} />;
  // The admins, the moderators, the Staff role, then the house accounts card (its key rows wait for the settings view).
  if (id === "moderators") return (
    <>
      <AdminList note={note} />
      <ModeratorList note={note} />
      <StaffList note={note} />
      {inst && <KeyCards view={inst} groups={keyGroupsFor(id)} onChanged={loadInst} note={note} />}
    </>
  );
  // The channels read their own data; the cards under them wait for the settings view.
  if (id === "community") return <CommunityPanel inst={inst} reloadInst={loadInst} note={note} />;
  // The Discord links read their own data, like the channels.
  // Its bot step shows the Discord setup list (the guide), once the settings view has it.
  // Under the links, the bridge's own settings (one Discord place since task 101).
  if (id === "discord") return (
    <>
      <DiscordLinksPage note={note} guide={inst?.guides?.find((g) => g.list === "core:discord")?.page ?? null} />
      {inst && <KeyCards view={inst} groups={keyGroupsFor(id)} onChanged={loadInst} note={note} />}
    </>
  );
  if (error) return <p className="text-sm text-red-300">Could not load the settings: {error}</p>;
  if (!inst) return <p role="status" className="text-sm text-muted">Loading settings…</p>;
  if (pluginAi || isAiPlace(id)) return <AiPanel sub={id as AiSub} inst={inst} reloadInst={loadInst} note={note} />;
  if (id === "points") return <PointsPanel inst={inst} reloadInst={loadInst} note={note} />;
  const lists = guidesFor(id);
  const guides = (inst.guides ?? []).filter((g) => lists.includes(g.list));
  // A card that is only a module's switch comes first: the page's feature is on or off above all else.
  const groups = keyGroupsFor(id, inst.ownerPlugin !== false);
  const isSwitch = (g: (typeof groups)[number]) => g.keys.every((k) => k.startsWith("modules."));
  const cards = groups.filter((g) => !isSwitch(g));
  // Each guide's card, judged against every card of the place (a switch-only card keeps its guide out).
  const home = new Map(guides.map((g) => [g.list, g.page ? guideCard(g.list, g.page, groups)?.id ?? null : null]));
  const loose = guides.filter((g) => !home.get(g.list));
  return (
    <>
      <KeyCards view={inst} groups={groups.filter(isSwitch)} onChanged={loadInst} note={note} />
      {/* The switch first, the steps second (the row rules' rule 6): a guide goes inside the card
          that holds its switch (KeyCards); one whose switch is a card of its own follows it, here. */}
      {loose.length > 0 && <SetupGuides guides={loose} keys={inst.keys} />}
      {id === "obs" && (
        <>
          <RigPanel note={note} />
          <OverlaysPanel />
        </>
      )}
      {id === "webhooks" && <WebhooksPanel note={note} />}
      {/* PeerTube: the sign-in's state and the Connect form, under the switch and its guide. */}
      {id === "peertube" && <PeerTubeConnect note={note} />}
      {id === "announcements" && <AnnouncePanel note={note} onLeave={onLeave} onChanged={loadInst} />}
      {id === "payments-tiers" && <TiersPanel note={note} />}
      {id === "emotes" && <EmotesPanel inst={inst} note={note} go={go} />}
      {/* The GIFs card (who may send, the wait, the rating, the size), then the GIPHY key's card with its guide. */}
      {id === "chat" && <GifSettingsCard note={note} />}
      <KeyCards view={inst} groups={cards} onChanged={loadInst} note={note} guides={guides.filter((g) => home.get(g.list))} guideHome={(list) => home.get(list) ?? null}
        extras={id === "player" ? { "captions-switch": <CaptionsSpend /> } : undefined} />
      {/* The bot's own account, under the Twitch app it connects with. */}
      {id === "twitch" && <TwitchBotConnect note={note} reload={inst} />}
    </>
  );
}
