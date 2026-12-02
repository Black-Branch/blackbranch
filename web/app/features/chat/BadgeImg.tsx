"use client";

import { rowBasisCalc } from "@/app/lib/chatFont";
import { useStillFrame } from "@/app/lib/stillFrame";

// A chat-row badge. With animated emotes off, an animated badge shows its
// first frame (drawn once per badge and shared by every row — stillFrame.ts,
// round 2b). Its own file: defined inside ChatMessage.tsx it made the React
// Compiler skip that component's memoization.
export function BadgeImg({ badge, still }: { badge: { name: string; imageUrl: string; ar?: number | null }; still: boolean }) {
  const src = useStillFrame(badge.imageUrl, still);
  return (
    <img
      src={src}
      alt={badge.name}
      title={badge.name}
      // The image's own shape, known before it loads (badgesBody.ts), as an EXPLICIT width: a
      // loading image is otherwise sized by its alt text (the name), wider than the badge, and the
      // row's text moves — or wraps — when it arrives. Unknown shape: the image decides, as before.
      style={{ height: rowBasisCalc('1.10 * var(--chat-badge-scale, 1)'), width: badge.ar ? rowBasisCalc(`1.10 * var(--chat-badge-scale, 1) * ${badge.ar}`) : "auto", display: "inline-block", verticalAlign: "middle" }}
    />
  );
}
