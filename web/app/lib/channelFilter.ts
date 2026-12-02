import type { Room } from "matrix-js-sdk";
import type { SpaceNode } from "./matrixRooms";

// The filter box over a community's channel list: by room name, on this device, nothing asked of
// the server. A category stays only while it holds a match, so a filtered list shows just the
// channels that answer and the categories they sit in.

type Tree = { channels: Room[]; subSpaces: SpaceNode[] };

const nameOf = (r: Room) => (r.name || r.roomId).toLocaleLowerCase();

/** The channels whose name contains `query` (any case), with their categories; the tree itself when the query is blank. */
export function filterChannels<T extends Tree>(tree: T, query: string): T {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return tree;
  const walk = (node: SpaceNode): SpaceNode | null => {
    const channels = node.channels.filter((r) => nameOf(r).includes(q));
    const subSpaces = node.subSpaces.map(walk).filter((n): n is SpaceNode => n !== null);
    return channels.length || subSpaces.length ? { ...node, channels, subSpaces } : null;
  };
  return {
    ...tree,
    channels: tree.channels.filter((r) => nameOf(r).includes(q)),
    subSpaces: tree.subSpaces.map(walk).filter((n): n is SpaceNode => n !== null),
  };
}
