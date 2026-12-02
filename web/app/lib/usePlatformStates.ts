"use client";

import { useCallback, useEffect, useState } from "react";
import { useChatSocket, type ChatSocketEvent } from "./useChatSocket";
import { livenessOf } from "./streamLiveness.ts";
import { newest, type PlatformStates } from "./livePlatforms.ts";
import type { PublicSnapshot } from "./platformLiveness.generated.mjs";
import { publishPlatformStates } from "./platformLineReach.ts";

/**
 * Each platform's public live state, newest first by `at` (livePlatforms.ts `newest`), from three
 * inputs: the server render's snapshot (`initial`), the `platformStates` frame (sent on connect and
 * on every change) and the 30 s status poll's `liveness` (`polled`, useStreamStatusPoll).
 *
 * Call it ONCE, from a component in the initial commit (StreamView): the frame stream-api sends on
 * connect is only seen by a subscriber attached before the socket opens (useChatSocket's note).
 * What it reads is also published to platformLineReach.ts, where the chat box reads it.
 */
export function usePlatformStates(initial: PublicSnapshot, polled?: PublicSnapshot | null, ownerIsTarget = true): PlatformStates {
  const [pushed, setPushed] = useState(() => newest(initial, null));
  const onEvent = useCallback((data: ChatSocketEvent) => {
    if (data.type !== "platformStates") return;
    // Cut again through the one sanitizer, like the poll's copy (streamLiveness.ts).
    const snap = livenessOf({ liveness: data });
    if (snap) setPushed((prev) => newest(prev, snap));
  }, []);
  useChatSocket(onEvent);
  const states = newest(pushed, polled).platforms;
  // The composer reads them too: a platform that cannot take a line leaves Send-to (platformLineReach.ts).
  // Only while the owner's own channels are the target: a community streamer's are not in them (review B1).
  useEffect(() => { publishPlatformStates(states, ownerIsTarget); }, [states, ownerIsTarget]);
  return states;
}
