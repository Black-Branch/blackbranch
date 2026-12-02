// A plugin's Mod Panel places (task 30, 2026-11-08): the install's plugin may add places to the
// END of the Mod Panel's rail, shown to every mod. They come in through the seam
// app/lib/plugins/mod.ts (`@owner/mod`, or the empty ./absent/mod.ts on a public build), the pure
// layout takes them as a parameter, a clash with a product place is dropped, and the panel renders
// the place's own Panel with the panel's note line.
//
// Run: node --test app/features/moderation/modPluginPlaces.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { modPlaces, modSearch, isModPlace, searchModPlaces } from "./modLayout.ts";
import { modPanels } from "../../lib/plugins/absent/mod.ts";
import { stripComments } from "../../lib/testSource.ts";

const web = join(import.meta.dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(web, p), "utf8");
const BOT = { key: "helper", label: "Helper", words: "robot dials" };

test("without a plugin the panel is exactly the product's places (the public build has none)", () => {
  assert.deepEqual(modPanels, []);
  assert.deepEqual(modPlaces(modPanels).map((p) => p.key), modPlaces().map((p) => p.key));
  assert.ok(modPlaces(modPanels).every((p) => !p.plugin));
  assert.equal(isModPlace("helper", modPanels), false);
});

test("a plugin place comes last, found by its name and its words, and opens by its key", () => {
  const places = modPlaces([BOT]);
  assert.equal(places.length, modPlaces().length + 1);
  assert.deepEqual(places.at(-1), { key: "helper", label: "Helper", words: "robot dials", plugin: true });
  assert.deepEqual(modSearch("dials", [BOT]), ["helper"]);
  assert.deepEqual(modSearch("helper", [BOT]), ["helper"]);
  assert.ok(modSearch("", [BOT]).includes("helper"), "an empty search lists it");
  assert.equal(isModPlace("helper", [BOT]), true);
  assert.deepEqual(searchModPlaces("robot", [BOT]), [{ panel: "mod", id: "helper", label: "Helper" }], "the Admin Panel's search finds it");
});

test("a plugin cannot shadow a product place, by key or by label", () => {
  const places = modPlaces([{ key: "bans", label: "Mine" }, { key: "x", label: "chat HISTORY" }, { key: "ok", label: "Ok" }]);
  assert.equal(places.filter((p) => p.key === "bans").length, 1);
  assert.equal(places.find((p) => p.key === "bans")?.plugin, false);
  assert.equal(places.some((p) => p.key === "x"), false);
  assert.deepEqual(places.filter((p) => p.plugin).map((p) => p.key), ["ok"]);
});

test("the seam reads @owner/mod, and the barrel's helpers know the plugin's places", () => {
  const seam = stripComments(read("app/lib/plugins/mod.ts"));
  assert.match(seam, /import \{ modPanels \} from "@owner\/mod";/);
  assert.match(seam, /export const MOD_PLUGIN_PANELS: readonly ModPanelEntry\[\] = modPanels;/);
  const barrel = stripComments(read("app/features/moderation/index.ts"));
  assert.match(barrel, /export const isModPlace = \(s: string \| null \| undefined\): s is ModPlace => isPlaceIn\(s, MOD_PLUGIN_PANELS\);/);
  assert.match(barrel, /export const searchModPlaces = \(query: string\): PanelPlace\[\] => searchPlacesIn\(query, MOD_PLUGIN_PANELS\);/);
});

test("the panel lists the plugin's places and renders the open one's Panel with its note line (END anchor)", () => {
  const raw = read("app/features/moderation/ModPanel.tsx");
  const src = stripComments(raw);
  assert.match(src, /import \{ MOD_PLUGIN_PANELS \} from "@\/app\/lib\/plugins\/mod";/);
  assert.match(src, /const PLACES = modPlaces\(MOD_PLUGIN_PANELS\);/);
  assert.match(src, /const matches = modSearch\(search, MOD_PLUGIN_PANELS\);/);
  assert.match(src, /const pluginPlace = PLACES\.find\(\(p\) => p\.plugin && p\.key === shown\) \? MOD_PLUGIN_PANELS\.find\(\(p\) => p\.key === shown\) : undefined;/,
    "only a place modPlaces kept renders — a shadowing one never does");
  // The plugin's panel is the last thing in the place's content, then the panel closes.
  assert.match(raw, /\{shown === "identity" && <IdentitySection note=\{note\} \/>\}\s*\{pluginPlace && <pluginPlace\.Panel note=\{note\} \/>\}\s*<\/div>\s*<\/RailLayout>[\s\S]*?<ModUndoToast \/>\s*<\/div>\s*\);\s*\}\s*$/,
    "read to its end");
});
