// Settings-menu layout (which settings appear, in which sections, and in what
// order). Split out of settingsRegistry.ts — this is presentation data, not
// the behavior core (parse/serialize/apply/prepaint), so it lives on its own.
// The SettingKey/Values types come from the registry as type-only imports
// (erased at compile time → no runtime cycle). The registry deliberately does
// NOT re-export this file — consumers import it directly, so the dependency
// direction stays one-way and obvious.
//
// ─── Sections ───────────────────────────────────────────────────────────────
// Rail sections — Text · Chat rows · Colours · Site & bars · Effects (then
// Behavior and Community). Colours holds every colour, the site sizes live in
// Site & bars, and Effects is the ONE home of every effect switch. No key
// appears in two sections, so one control is one place.
// (`renderControl` keys each row by the setting key, so a cross-listing would
// still be safe mechanically; it is the viewer's "where is it?" it costs.)

import { createElement, type ReactNode } from "react";
import { TextAa, Rows, Palette, Browsers, Lightning, Bell, UsersThree } from "@phosphor-icons/react/dist/ssr";
import type { SettingKey, Values } from "./settingsRegistry";
import { foldSpelling } from "./spellingFold.ts";

// There is no `{ type: "presets" }` item: the preset slots are not a SECTION
// of one tab — ChatSettings renders them above whichever tab is showing, so
// applying a saved look never costs a trip to a different tab and back to see
// what it did.
export type MenuItem =
  | { type: "setting"; key: SettingKey; showWhen?: (v: Values) => boolean };

// The rail's sections. Every menu section carries a `tab` and the panel
// renders only the active section's groups — except the bare `/chat` window,
// which has no tab owner and renders every section in one column.
// The icon is what a narrow panel's rail shows instead of the label
// (one-colour icons on phones). Plain data file, so no JSX here.
export type MenuTab = "text" | "rows" | "colours" | "site" | "effects" | "behavior" | "community";
const ic = (C: typeof TextAa) => createElement(C, { size: 18, weight: "bold" });
export const TABS: { key: MenuTab; label: string; icon: ReactNode }[] = [
  { key: "text",    label: "Text",        icon: ic(TextAa) },
  { key: "rows",    label: "Chat rows",   icon: ic(Rows) },
  { key: "colours", label: "Colors",     icon: ic(Palette) },
  { key: "site",    label: "Site & bars", icon: ic(Browsers) },
  { key: "effects", label: "Effects",     icon: ic(Lightning) },
  // Behavior: how the chat acts for you.
  // Not part of a look — Reset and presets skip it (registry LOOK_KEYS).
  { key: "behavior", label: "Behavior",   icon: ic(Bell) },
  // Community: the Matrix timeline's own rows. Everything it shares with the
  // live chat stays where it is.
  { key: "community", label: "Community", icon: ic(UsersThree) },
];

export interface MenuSection {
  title: string;
  items: MenuItem[];
  tab: MenuTab;
  /** A panel drawn after the items: an account-list editor (BehaviorListPanel) — the hidden
   *  people or the highlighted words — or the device's picture storage (PictureStoragePanel). */
  panel?: "people" | "words" | "storage" | "notifications" | "tabs";
  /** A sample drawn under the group's controls, in the colours they set (MentionColourPreview). */
  preview?: "mentionColours";
  /** Shown only when the install's plugin provides this part ("console" — the console beside
   *  the chat box, app/lib/plugins/chat.ts). The menu's renderer filters on it. */
  plugin?: "console";
}

const s = (key: SettingKey, showWhen?: (v: Values) => boolean): MenuItem => ({ type: "setting", key, showWhen });

// Relevance gates, named once and reused, so the condition and the reason live
// together instead of being re-typed as an anonymous arrow at each call site.
//
// `sendColor` is NOT gated and must never be: `sendColor` colours the vote arrows and the poll
// composer, not just the send button, so a toggle that does not actually govern them must not
// hide it.
const piIs = (mode: "bar" | "dot" | "icon") => (v: Values) => v.platformIndicator === mode;
const piShown = (v: Values) => v.platformIndicator !== "none";

export const SECTIONS: MenuSection[] = [
  // ── Text ──
  { title: "Message text", tab: "text", items: [s("fontFamily"), s("sliderVal"), s("fontWeight"), s("lineHeight"), s("msgGap")] },
  { title: "Names", tab: "text", items: [s("usernameFont"), s("usernameWeight"), s("usernameSat")] },
  { title: "Site text", tab: "text", items: [s("shellFont"), s("tabSize"), s("wordmarkSize"), s("titleSize")] },
  // Every text surface is on one scale (#256): the message text, the Community's, the pages', the windows'.
  { title: "Pages", tab: "text", items: [s("pageFont"), s("pageSize")] },
  { title: "Windows & menus", tab: "text", items: [s("windowFont"), s("windowSize")] },
  // The whole cluster is meaningless with timestamps off.
  { title: "Timestamps", tab: "text", items: [
    s("showTs"), s("tsFormat", (v) => v.showTs), s("tsFont", (v) => v.showTs), s("tsSize", (v) => v.showTs), s("indentTs", (v) => v.showTs),
  ] },
  // ── Chat rows ──
  { title: "Names & badges", tab: "rows", items: [s("nameStylesOn"), s("showMatrixName"), s("badgesOn"), s("badgeScale", (v) => v.badgesOn), s("badgeGap", (v) => v.badgesOn), s("pronounsOn"), s("pronounColor", (v) => v.pronounsOn)] },
  // Every tuner here is specific to ONE indicator style — showing the bar's
  // width while the dot is selected offers a control that does nothing.
  { title: "Platform", tab: "rows", items: [
    s("platformPalette"), s("platformIndicator"),
    s("piBarW", piIs("bar")), s("piBarInset", piIs("bar")), s("dotScale", piIs("dot")),
    s("piGap", (v) => piShown(v) || v.pfpOn), s("piSat", piShown),
  ] },
  { title: "Avatars", tab: "rows", items: [s("pfpOn"), s("pfpScale", (v) => v.pfpOn), s("pfpRing", (v) => v.pfpOn), s("pfpRingWidth", (v) => v.pfpOn && v.pfpRing)] },
  { title: "Layout", tab: "rows", items: [s("altRows"), s("groupConsecutive"), s("groupIndent", (v) => v.groupConsecutive), s("wrapPadding")] },
  { title: "Emotes", tab: "rows", items: [s("emoteSize"), s("emoteOverlap"), s("gifScale")] },
  // ── Colours ──
  { title: "Text colors", tab: "colours", items: [s("textColor"), s("tsColor"), s("fallbackNameMode"), s("fallbackNameColor", (v) => v.fallbackNameMode === "colour")] },
  { title: "Mentions & highlights", tab: "colours", items: [s("mentionColor"), s("highlightColor")], preview: "mentionColours" },
  // Model B: one page gradient behind everything (Background 1/2 +
  // Direction); every bar and the chat body are one tint over it, each with its
  // own strength (how see-through it is).
  { title: "Panel colors", tab: "colours", items: [s("bgStart"), s("bgEnd"), s("bgDir"), s("panelTint"), s("barStrength"), s("bodyStrength")] },
  { title: "Cards", tab: "colours", items: [s("cardColor")] },
  { title: "Borders", tab: "colours", items: [s("frameColor"), s("frameOpacity")] },
  { title: "Shape", tab: "colours", items: [s("roundedCorners")] },
  // How windows look (task 86) — a look, so it sits with the panels' Borders and Shape, not in
  // Behavior › Windows (how they act: float or slide), which is never part of a look.
  { title: "Windows", tab: "colours", items: [
    s("winBorderColor"), s("winBorderOpacity"), s("winBorderWidth"), s("winRadius"),
    s("winFloatShadow"), s("winSlidePad"), s("winSlideShadow")] },
  { title: "Buttons", tab: "colours", items: [s("sendColor"), s("voteColor"), s("donateColor"), s("giftColor")] },
  // ── Site & bars ──
  { title: "Composer", tab: "site", items: [s("emoteBtnOn"), s("emoteAutoSuggest"), s("sendBtnOn"), s("sendToBtnOn"), s("toolsBtnOn")] },
  { title: "Sizes", tab: "site", items: [s("frameWidth"), s("panelGap")] },
  { title: "On a phone", tab: "site", items: [s("phoneEdgeToEdge"), s("communityPhoneText")] },
  { title: "Tabs", tab: "site", items: [s("hideTabBar")], panel: "tabs" },
  { title: "Player", tab: "site", items: [s("streamAutoMute"), s("playerSmooth"), s("playerAutoPip")] },
  { title: "Storage on this device", tab: "site", items: [
    s("pictureCache"),
    s("pictureCacheEmotes", (v) => v.pictureCache), s("pictureCacheAvatars", (v) => v.pictureCache), s("pictureCachePreviews", (v) => v.pictureCache),
  ], panel: "storage" },
  // ── Effects ── (each switch lives here ONCE)
  // GLASS ≠ TRANSPARENCY: `transparencyOn` governs every translucent surface
  // (glass fill, bar tint, chat body tint); `glassOn` governs the blur ONLY,
  // which exists only on pop-ups.
  { title: "Effects", tab: "effects", items: [
    s("lowPower"), s("animEmotesOn"), s("piCycle"), s("unAnim"),
    s("seamOn"), s("seamStrength", (v) => v.seamOn), s("seamDepth", (v) => v.seamOn),
    s("chatFade"),
    // Shadow, see-through and blur last.
    s("shadowOn"), s("shadowHard", (v) => v.shadowOn), s("shadowStrength", (v) => v.shadowOn), s("shadowBlur", (v) => v.shadowOn && !v.shadowHard),
    s("shadowAngle", (v) => v.shadowOn), s("shadowDistance", (v) => v.shadowOn),
    s("transparencyOn"), s("glassColor"), s("glassOpacity"),
    s("glassOn"), s("glassBlur", (v) => v.glassOn),
  ] },
  // ── Behavior ──
  { title: "Sound", tab: "behavior", items: [s("mentionSound")] },
  // The per-device notifications live on the account card's Notifications page; this is the way there.
  { title: "Notifications", tab: "behavior", items: [], panel: "notifications" },
  { title: "Highlights", tab: "behavior", items: [s("mentionHl"), s("upvoteHl"), s("eventHl"), s("spotlightOn")] },
  { title: "Messages", tab: "behavior", items: [s("ownTint"), s("firstMark"), s("profanityFilter"), s("gifsOn")] },
  // The two lists follow the ACCOUNT on every device (behaviorStore.ts), not the
  // per-device-class settings sync.
  { title: "People", tab: "behavior", items: [s("hideBots")], panel: "people" },
  { title: "Words", tab: "behavior", items: [], panel: "words" },
  { title: "Tabs", tab: "behavior", items: [s("unreadDots")] },
  { title: "Direct messages", tab: "behavior", items: [
    s("dmTabsOn"), s("dmTabRequests", (v) => v.dmTabsOn), s("dmTabDots", (v) => v.dmTabsOn), s("dmTabMax", (v) => v.dmTabsOn),
  ] },
  { title: "History", tab: "behavior", items: [s("histLength")] },
  { title: "Windows", tab: "behavior", items: [s("winDock"), s("winFrom")] },
  // The terminal's colours and text size are its file, and the terminal is the one way into that
  // file (an immersive experience) — only the chat bar's >_ is here.
  { title: "Terminal", tab: "behavior", items: [s("termButton")], plugin: "console" },
  // ── Community ── (⑥). Text, names, badges, pronouns, avatar size, alternating
  // rows, colours and the shadow come from the chat's own rows (the wiki says so; no hint, task 101).
  { title: "Timeline", tab: "community", items: [s("mxLayout"), s("mxAvatars"), s("mxTimes"), s("mxReactSize")] },
  { title: "Edits & deletions", tab: "community", items: [s("mxEditedTag"), s("mxDeleted")] },
  { title: "Channel list", tab: "community", items: [s("mxUnread"), s("mxHideMuted")] },
  // The Community composer's own key (#242: it sat in Site & bars › Composer, the live chat's).
  { title: "Composer", tab: "community", items: [s("communityReturnKey")] },
  { title: "Privacy", tab: "community", items: [s("mxReceipts"), s("mxTyping")] },
];

// ─── Menu search ─────────────────────────────────────────────────────────────
// Many sections over many groups is a hunt, and a vertical rail has a natural
// place for the field. Pure and dependency-free so it is node-testable: the
// label lookup (registry ENTRIES) and the showWhen evaluation (live values)
// both belong to the caller — ChatSettings has them, tests pass fakes.
//
// A group whose TITLE matches keeps all its visible items; otherwise only the
// items whose labels match survive. Groups left with nothing are dropped. An
// empty/whitespace query returns [] — the caller only searches when the query
// is non-empty (the tab filter is the normal path).
/** Words a search finds a setting by besides its label — a name it used to have, so the old word still
 *  leads to it. Folded like the label (spellingFold.ts). */
const SEARCH_ALSO: Partial<Record<SettingKey, string>> = {
  winSlideShadow: "shadow", // "Sliding window shadow" until task 99
};

export function filterMenuSections(
  sections: readonly MenuSection[],
  query: string,
  labelOf: (key: SettingKey) => string,
  visible: (item: MenuItem) => boolean,
): MenuSection[] {
  // Both sides are folded (spellingFold.ts): "colour" finds "Text color".
  const q = foldSpelling(query.trim());
  if (!q) return [];
  const out: MenuSection[] = [];
  for (const sec of sections) {
    const title = foldSpelling(sec.title);
    const items = title.includes(q)
      ? sec.items.filter(visible)
      : sec.items.filter((it) => visible(it) && foldSpelling(`${labelOf(it.key)} ${SEARCH_ALSO[it.key] ?? ""}`).includes(q));
    // A list panel has no rows of its own: its group title is what search finds.
    if (items.length > 0 || (sec.panel && title.includes(q))) out.push({ ...sec, items });
  }
  return out;
}

// ─── Overlay / window menu ───────────────────────────────────────────────────
// The /chat window and the OBS overlay show only what changes how THEY look.
// They have no bars, no panel body (transparent canvas), no composer, no site
// chrome — so none of those settings are listed.
// Exported (not a local const inside overlaySections) so overlayMenu.test.ts
// can source-scan the exact key list as text — a real `import` here would need
// an extensionless specifier node --test cannot resolve (settingsMenu.test.ts's
// header explains why every settingsMenu guard in this repo reads source).
// @test-only overlayMenu.test.ts pins this literal Set; overlaySections (below,
// same file) is the only production consumer, so check-orphans' cross-file scan
// cannot see it.
export const OVERLAY_KEYS = new Set<SettingKey>([
  "fontFamily", "sliderVal", "fontWeight", "lineHeight", "msgGap",
  "usernameFont", "usernameWeight", "usernameSat", "showMatrixName",
  "showTs", "tsFormat", "tsFont", "tsSize", "indentTs",
  "nameStylesOn", "badgesOn", "badgeScale", "pronounsOn", "pronounColor",
  "platformPalette", "platformIndicator", "piBarW", "piBarInset", "dotScale", "piGap", "badgeGap", "piSat",
  "pfpOn", "pfpScale", "pfpRing", "pfpRingWidth",
  "altRows", "groupConsecutive", "groupIndent", "wrapPadding", "emoteSize", "emoteOverlap",
  "textColor", "tsColor", "fallbackNameMode", "fallbackNameColor", "glassColor", "glassOpacity",
  "animEmotesOn", "piCycle", "unAnim", "shadowOn", "shadowHard", "shadowStrength", "shadowBlur", "shadowAngle", "shadowDistance",
]);
// @test-only same reason as OVERLAY_KEYS just above — source-scanned, not imported.
export const WINDOW_ONLY_KEYS = new Set<SettingKey>(["chatFade", "voteColor", "histLength", "mentionColor", "highlightColor"]);

/** SECTIONS filtered to what the /chat window ("window") or the OBS overlay
 *  ("obs") can actually show — empty sections dropped, so a rail built from
 *  this never renders a heading with nothing under it. */
export function overlaySections(page: "window" | "obs"): MenuSection[] {
  const allow = (k: SettingKey) => OVERLAY_KEYS.has(k) || (page === "window" && WINDOW_ONLY_KEYS.has(k));
  return SECTIONS
    .map((sec) => ({ ...sec, items: sec.items.filter((it) => allow(it.key)) }))
    .filter((sec) => sec.items.length > 0);
}
