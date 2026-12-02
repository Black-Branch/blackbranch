"use client";

import { useCallback } from "react";
import { EventType, RelationType } from "matrix-js-sdk";
import type { Room, MatrixClient, MatrixEvent } from "matrix-js-sdk";
import { redactOrCancel } from "./matrixRedact";
import type { ReactionExtra } from "./matrixReactions";

// React / unreact / delete for a room's messages, shared by the main timeline
// and the thread panel rather than copied into each.
//
// Keeping them here also keeps them memo-safe: MatrixMessageRow's comparator
// checks these callbacks by identity, so they must depend only on [client, room]
// — anything finer-grained re-renders every row in the window on every event.
export function useRoomActions(client: MatrixClient | null | undefined, room: Room) {
  // Each resolves once the homeserver answered (or the attempt failed and was logged): the Forums
  // tab reads the room again only then.
  const handleReactTo = useCallback(
    (targetId: string | undefined, key: string, extra?: ReactionExtra): Promise<void> => {
      if (!client || !targetId) return Promise.resolve();
      // A Discord custom emoji: key on the image's mxc — mautrix-discord resolves
      // that to the guild emoji; a ":NAME:" key would be sent as unicode and fail.
      return client
        .sendEvent(room.roomId, EventType.Reaction, {
          "m.relates_to": { rel_type: RelationType.Annotation, event_id: targetId, key: extra ? extra.mxc : key },
          ...(extra ? { "com.beeper.reaction.shortcode": extra.shortcode } : {}),
        })
        .then(() => {}, (e: unknown) => console.error("[Matrix] react failed", e));
    },
    [client, room]
  );
  const handleReact = useCallback(
    (ev: MatrixEvent, key: string, extra?: ReactionExtra) => { void handleReactTo(ev.getId(), key, extra); },
    [handleReactTo]
  );

  // Un-react, and delete by id (the Forums tab holds ids, not MatrixEvents): resolve, then redact.
  const handleUnreact = useCallback(
    (reactionEventId: string): Promise<void> => {
      if (!client) return Promise.resolve();
      // Resolve the reaction event so we can tell a confirmed reaction from a
      // still-pending local echo (redactOrCancel handles each correctly).
      const ev = room
        .getLiveTimeline()
        .getEvents()
        .find((e) => e.getId() === reactionEventId);
      if (ev) { redactOrCancel(client, room, ev); return Promise.resolve(); }
      return (client as unknown as { redactEvent: (r: string, e: string) => Promise<unknown> })
        .redactEvent(room.roomId, reactionEventId)
        .then(() => {}, (e: unknown) => console.error("[Matrix] unreact failed", e));
    },
    [client, room]
  );

  const handleDelete = useCallback(
    (ev: MatrixEvent) => {
      if (!client) return;
      redactOrCancel(client, room, ev);
    },
    [client, room]
  );

  return { handleReact, handleReactTo, handleUnreact, handleDelete, handleDeleteById: handleUnreact };
}

/** Freeze-boundary identity for the scroll engine; matches the row key. */
export const eventKey = (ev: MatrixEvent) => ev.getId() ?? "";

/** A rendered Matrix row (MatrixMessageRow's root): what the scroll engine holds in place while paused. */
export const MATRIX_ROWS = "[data-event-id]";
