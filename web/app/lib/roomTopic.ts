import type { Room } from "matrix-js-sdk";

// The room header's topic line: the room's own topic, never a bridge's bookkeeping.
//
// The Discord bridge (OOYE) writes a channel's room topic as
//   "<channel topic>\n\nChannel ID: <id>\nGuild ID: <id>"            (the room took the channel's name)
//   "#<channel> | <channel topic>\n\nChannel ID: <id>\nGuild ID: <id>" (the room kept its own name)
// with the topic part left out when the channel has none (OOYE create-room.js, convertNameAndTopic).
// The ids are the ones the bridge also records in the room's `uk.half-shot.bridge` / `m.bridge`
// state, so the footer is recognised by what the bridge writes — its exact two lines — and the
// `#<channel>` prefix by the channel name in that same state. Nothing here knows an install's ids,
// and nothing writes the room's topic on the server: this is only what the header shows.

const BRIDGE_EVENTS = ["m.bridge", "uk.half-shot.bridge"] as const;
// The two lines OOYE appends, at the very end; snowflakes are decimal ids.
const FOOTER = /(?:^|\n\n)Channel ID: (\d{5,25})\nGuild ID: (\d{5,25})\s*$/;

/** The channel names a bridge has recorded in the room's state (its `channel.displayname`). */
function bridgedChannelNames(room: Room): string[] {
  const names: string[] = [];
  for (const type of BRIDGE_EVENTS) {
    for (const ev of room.currentState.getStateEvents(type) ?? []) {
      const channel = (ev.getContent() as { channel?: { displayname?: unknown } }).channel;
      if (typeof channel?.displayname === "string" && channel.displayname) names.push(channel.displayname);
    }
  }
  return names;
}

/**
 * The topic with a bridge's bookkeeping taken off, on one line; "" when nothing of the room's own
 * is left. `channelNames` are the bridged channel names from the room's state.
 * @test-only exported so the bridge's shapes are pinned directly; roomTopic is its caller.
 */
export function ownTopic(raw: string, channelNames: readonly string[] = []): string {
  let topic = raw;
  const footer = FOOTER.exec(topic);
  if (footer) {
    topic = topic.slice(0, footer.index);
    // "#<channel>" or "#<channel> | <topic>": the bridge's name for the room, not a topic.
    const named = channelNames.find((n) => topic === `#${n}` || topic.startsWith(`#${n} | `));
    const prefix = named !== undefined ? `#${named}` : /^#[^\s|]+(?= \| |$)/.exec(topic)?.[0];
    if (prefix) topic = topic.slice(prefix.length).replace(/^ \| /, "");
  }
  return topic.replace(/\s+/g, " ").trim();
}

/** The header's topic for a room: its own topic on one line, or null. */
export function roomTopic(room: Room): string | null {
  const raw = room.currentState.getStateEvents("m.room.topic", "")?.getContent()?.topic;
  if (typeof raw !== "string") return null;
  return ownTopic(raw, bridgedChannelNames(room)) || null;
}
