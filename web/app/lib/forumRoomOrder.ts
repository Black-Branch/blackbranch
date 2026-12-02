// The Forums tab's rooms in the Admin Panel's order (task 84: one order everywhere the community's
// rooms are listed). The reader discovers forums by the server's joined-rooms list, which has no
// order; the panel's key sorts them by code point (compareOrderKeys), the rooms it does not know
// after, by name.
import { compareOrderKeys } from "./orderKeys.ts";

export const PANEL_ROOM_ORDER_SQL = `SELECT matrix_room_id, order_key FROM site.community_rooms
  WHERE matrix_room_id IS NOT NULL AND NOT archived`;

export function byPanelOrder<T extends { roomId: string; name: string }>(rooms: T[], rows: { matrix_room_id: string; order_key: string }[]): T[] {
  const key = new Map(rows.map((r) => [r.matrix_room_id, r.order_key]));
  return [...rooms].sort((a, b) => {
    const ka = key.get(a.roomId), kb = key.get(b.roomId);
    if (ka !== undefined && kb !== undefined && ka !== kb) return compareOrderKeys(ka, kb);
    if ((ka === undefined) !== (kb === undefined)) return ka === undefined ? 1 : -1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || compareOrderKeys(a.roomId, b.roomId);
  });
}
