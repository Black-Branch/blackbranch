// One name for the community, and the small words around it.
// The place a person reads as channels, DMs and threads is "Community" wherever they read it; the
// player's other mode (a featured streamer, or the playlist when nobody is live) is "Featured"; the
// settings window is "Settings". Ids and stored keys never change: `matrix` stays the tab's key and
// `community` the player mode's, so stored layouts and modes keep working.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { stripComments } from "./testSource.ts";
import { COMMUNITY } from "./communityName.ts";
import { tabLabel, readLayout, writeLayout, placeTab, defaultLayout } from "./tabLayout.ts";
import { MODE_LABEL, parsePlayerMode, modeDetail } from "./playerMode.ts";
import { presenceLine } from "./presenceState.ts";
import { earnedParenthetical } from "./coins.ts";
import { pct10, remToPx, pxToRem } from "./settingsUnits.ts";
import { settingsFoldLabel } from "./profileCardFold.ts";
import { fullToggleLabel } from "../components/fullToggleLabel.ts";

test("the community is called Community, and the Matrix tab's key is still `matrix`", () => {
  assert.equal(COMMUNITY, "Community");
  assert.equal(tabLabel("matrix"), "Community");
  assert.ok(defaultLayout().phone.includes("matrix"), "the key the layout stores is unchanged");
});

test("restart: a layout stored before the rename reads back with the same keys and shows Community", () => {
  // Written by the build before this change (task 58's v1 shape), and the two old armed lists.
  const before = JSON.stringify({ v: 1, under: ["home", "forums"], side: ["live", "matrix", "news"], phone: ["home", "matrix", "live", "stream"] });
  const l = readLayout(before, null, null);
  assert.deepEqual(l.phone, ["home", "matrix", "live", "stream"], "the moved Community tab keeps its place");
  assert.deepEqual(l.side, ["live", "matrix", "news"]);
  assert.equal(tabLabel(l.phone[1]!), "Community");
  const legacy = readLayout(null, '["news"]', '["stream"]');
  assert.deepEqual(legacy.phone, ["home", "live", "matrix", "stream"], "a device still on the old lists");
  assert.ok(!writeLayout(l).includes(COMMUNITY), "a label is never what gets stored");
});

test("retry: writing and reading the layout again changes nothing", () => {
  const once = writeLayout(placeTab(defaultLayout(), "matrix", "phone", "live"));
  const twice = writeLayout(readLayout(once, null, null));
  assert.equal(twice, once);
  assert.match(once, /"matrix"/);
});

test("the full-screen toggle names the place it opens", () => {
  assert.equal(fullToggleLabel("community", false).label, "Open Community full screen");
  assert.equal(fullToggleLabel("community", true).label, "Leave Community full screen");
  assert.equal(fullToggleLabel("fold", false).label, "Fold player", "the phone's fold keeps its own words");
});

test("the player's other mode is Featured; its stored mode is still `community`", () => {
  assert.equal(MODE_LABEL.community, "Featured");
  assert.equal(parsePlayerMode("community"), "community", "a stored mode from before reads back");
  const d = { liveSource: "twitch" as const, communityName: null, hasPlaylist: true, replaySource: null };
  assert.equal(modeDetail("community", d), "Playlist", "nobody live: Featured · Playlist");
});

test("someone online in another app is said so, not 'on Matrix'", () => {
  assert.equal(presenceLine("elsewhere", null, 0), "Online in another app");
});

test("the wallet's second number says what it is", () => {
  assert.match(earnedParenthetical(475), /^ \(475\s?\S+ earned\)$/);
  assert.equal(earnedParenthetical(null), " (… earned)");
});

// settingsRegistry.ts and accountPages.ts do not load under node --test (extensionless imports),
// so their lines are read; each pin is positive, and the registry is read to its end.
const src = (f: string) => stripComments(readWhole(f));

test("Settings is called Settings; the Home card's fold is the account's", () => {
  assert.match(src("app/lib/accountPages.ts"), /appearance: \{ key: "appearance", title: "Settings" \}/);
  assert.match(src("app/components/ProfileCardBody.tsx"), /icon=\{<SlidersHorizontal size=\{13\} \/>\}>\s*Settings\s*<\/Row>/);
  assert.equal(settingsFoldLabel({ verdict: "green", pendingVerification: false }), "Account");
  assert.match(settingsFoldLabel({ verdict: "red", pendingVerification: false }), /^Account · /);
});

test("sizes read as percent and pixels, not × and rem", () => {
  const badge = pct10("Badge size", 5, 30);
  assert.equal(badge.display(1.5), "150%");
  assert.equal(badge.display(0), "0%");
  assert.equal(badge.toSlider(1.5), 15);
  assert.equal(badge.scale, 10, "the readout is 10 per slider step, so a typed 150 lands on 1.5 — also from 0");
  // Text size: the rem the setting stores, read and typed in px (16 px a rem, the browser default).
  assert.equal(remToPx(1.352), 22, "the default 1.352 rem is 21.6 px, read as 22");
  assert.equal(pxToRem(22, 0.65, 2), 1.375);
  assert.equal(pxToRem(1, 0.65, 2), 0.65, "clamped to the smallest size");
  assert.equal(pxToRem(400, 0.65, 2), 2, "clamped to the largest");
  const reg = src("app/lib/settingsRegistry.ts");
  const factorSliders = ["Size", "Emote size", "Shadow blur", "Shadow distance", "Separator depth", "Indic. sat",
    "Dot size", "Avatar size", "Badge size", "Tab size", "Wordmark size", "Title size"];
  for (const l of factorSliders) assert.match(reg, new RegExp(`pct10\\("${l.replace(".", "\\.")}", \\d+, \\d+\\)`), l);
  assert.match(reg, /label: "Text size",[^}]*display: \(v\) => `\$\{sliderToPx\(v\)\}px`/);
  assert.match(src("app/components/ChatSettings.tsx"), /value: sliderToPx\(raw\),\s*unit: "px",/);
  assert.match(src("app/components/ChatSettings.tsx"), /scale=\{control\.scale\}/);
  // Tail anchor: the registry ends on readValues, so the negative check below saw the whole file.
  assert.match(reg.trimEnd().slice(-1500), /export function readValues\(\): Values/, "settingsRegistry.ts: the tail was read");
  assert.doesNotMatch(reg, /sx10\("[^"]+", -?\d+, \d+, "(×|em|rem)"\)/, "a factor slider still reads × / em / rem");
});

// ── The scan: no viewer-facing "Matrix" outside the kept places ───────────────────────────────

const WEB = join(import.meta.dirname, "..", "..");
const DIRS = ["app/components", "app/features/chat", "app/features/community", "app/features/dm", "app/features/player", "app/features/home", "app/features/stream"];
const FILES = [
  "app/lib/tabLayout.ts", "app/lib/MatrixClientContext.tsx", "app/lib/presenceState.ts", "app/lib/playerMode.ts",
  "app/lib/settingsRegistry.ts", "app/lib/useMatrixEncryptionSetup.ts", "app/lib/push/matrixPusher.ts",
  "app/lib/push/pushServer.ts", "app/lib/accountPages.ts", "app/lib/profileCardFold.ts",
];
/** file → the exact strings that keep the word, each with why. */
const KEPT: Record<string, Record<string, string>> = {
  "app/components/DeleteAccount.tsx": {
    '"Your account here is deleted. Your Matrix account belongs to another server — delete it there."': "an account on ANOTHER server: the person needs the word to find it",
  },
  "app/components/MatrixSettings/EncryptionSection.tsx": {
    '"Connecting to Matrix"': "Devices & Security: the connection the page's encryption runs on, by its real name",
  },
  "app/components/MessageDetails.tsx": {
    '"Matrix id"': "a moderator's message facts: the account id by its real name",
  },
  "app/features/home/homeLayout.ts": {
    '"A live stream and its community, backed by Matrix."': "the default of an install setting (site.homeIntro): the operator's own words",
  },
};
/** A developer's log tag, never shown to a person. */
const LOG_TAG = /^["'`]\[Matrix\]/;
const LITERAL = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|>[^<>{}]*</g;

function walk(dir: string): string[] {
  return readdirSync(join(WEB, dir)).flatMap((n) => {
    const p = `${dir}/${n}`;
    if (statSync(join(WEB, p)).isDirectory()) return walk(p);
    return /\.(tsx?|mjs)$/.test(n) && !/\.test\.ts$/.test(n) ? [p] : [];
  });
}

/** Every file of the scan, read whole: its raw text must end where the file does. */
function readWhole(file: string): string {
  const buf = readFileSync(join(WEB, file));
  assert.equal(buf.length, statSync(join(WEB, file)).size, `${file}: a short read`);
  return buf.toString("utf8");
}

test("no viewer-facing string under the chat and community features says Matrix, except the kept ones", () => {
  const files = [...DIRS.flatMap(walk), ...FILES];
  assert.ok(files.length >= 200, `the walk found ${files.length} files — it is reading the wrong place`);
  const found: string[] = [];
  const keptSeen = new Set<string>();
  let literals = 0;
  for (const f of files) {
    const src = stripComments(readWhole(f));
    for (const m of src.matchAll(LITERAL)) {
      literals++;
      const s = m[0];
      if (!/\bMatrix\b/.test(s) || LOG_TAG.test(s)) continue;
      const flat = s.replace(/\s+/g, " ");
      if (KEPT[f]?.[flat] !== undefined) { keptSeen.add(`${f} ${flat}`); continue; }
      found.push(`${f}: ${flat.slice(0, 120)}`);
    }
  }
  assert.ok(literals > 5000, `only ${literals} literals read — the extractor is broken`);
  assert.deepEqual(found, [], "say Community (the place), or keep it in KEPT with the reason");
  // Every kept entry must still be there: a stale list would let a moved string through unread.
  const kept = Object.entries(KEPT).flatMap(([f, m]) => Object.keys(m).map((s) => `${f} ${s}`));
  assert.deepEqual(kept.filter((k) => !keptSeen.has(k)), [], "a KEPT entry no longer exists — remove it");
});

// Vacuity anchor: the scan above is negative, so it must be shown to see what it says is absent.
// The new name has to be found by the same extractor, in the files that now carry it, at their end.
test("the scan's extractor sees the new names where they live (tail anchor)", () => {
  const saw = (file: string, re: RegExp) => [...stripComments(readWhole(file)).matchAll(LITERAL)].some((m) => re.test(m[0]));
  assert.ok(saw("app/lib/communityName.ts", /^"Community"$/), "communityName.ts: its one word");
  assert.ok(saw("app/lib/playerMode.ts", /"Featured"/), "playerMode.ts: the player's mode word");
  assert.ok(saw("app/components/PollStartCard.tsx", /vote here yet/), "PollStartCard.tsx: the poll's line");
  const tail = readWhole("app/lib/communityName.ts").trimEnd().split("\n").pop() ?? "";
  assert.match(tail, /export const COMMUNITY = "Community";$/, "communityName.ts ends on its one export");
});
