// The Admin Panel's places for another panel's search, with this install's
// plugin places included. Kept apart from adminLayout.ts so that file stays free of the plugin seam.
// A place is listed when its own words match, or when a setting on it does (the everyday words
// and typos of adminFind.ts), so both panels agree on where "password" is.
import { ADMIN_PLUGIN_PANELS } from "@/app/lib/plugins/admin";
import { keyInstalled } from "@/app/lib/plugins/installed";
import type { PanelPlace } from "@/app/lib/panelSearch";
import { adminPlacesFor, adminRail, placeWords } from "./adminLayout";
import { adminFind } from "./adminFind";

export function searchAdminPlaces(query: string): PanelPlace[] {
  const own = adminPlacesFor(query, ADMIN_PLUGIN_PANELS);
  const rail = adminRail(ADMIN_PLUGIN_PANELS);
  const via = new Set(adminFind(query, rail, { installed: keyInstalled, extra: placeWords }).hits.map((h) => h.item));
  const more = rail.filter((x) => via.has(x.id) && !own.some((p) => p.id === x.id))
    .map((x): PanelPlace => ({ panel: "admin", id: x.id, label: x.label, group: x.group }));
  return [...own, ...more];
}
