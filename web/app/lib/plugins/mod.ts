// The Mod Panel's plugin places — read from the install's plugin through `@owner/mod`
// (app/(owner)/mod.ts, or ./absent/mod.ts with no owner folder). The pure layout
// (features/moderation/modLayout.ts) takes them as a parameter so node --test can load it.
import { modPanels } from "@owner/mod";
import type { ModPanelEntry } from "./types.ts";

/** The plugin's Mod Panel places, in order (none without a plugin). */
export const MOD_PLUGIN_PANELS: readonly ModPanelEntry[] = modPanels;
