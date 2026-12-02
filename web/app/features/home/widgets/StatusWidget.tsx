import type { HomeStatus } from "@/app/lib/homePayload";
import type { LastStream } from "@/app/lib/lastStream";
import { agoLabel, durationLabel, untilLabel } from "@/app/lib/relativeTime";

// What's going on: live (and how many watch) or offline (when the last stream ended and how long
// it ran), the streamer's next scheduled stream when one is (`next`), and another streamer from
// the community who is live (`community`). Times are relative to the body's own clock (nowMs), so
// the server and the browser draw the same words.
export function StatusWidget({ status, lastStream, loading, onWatchCommunity, nowMs, next = true, community = true }: {
  status: HomeStatus | null;
  lastStream: LastStream | null;
  loading: boolean;
  onWatchCommunity: () => void;
  nowMs: number;
  next?: boolean;
  community?: boolean;
}) {
  if (status === null) return <p>{loading ? "Loading…" : "Couldn't load right now."}</p>;
  if (status.live) {
    return (
      <p>
        <span className="text-red-400 font-semibold">LIVE now</span>
        {status.viewers !== null && <span className="text-muted"> · {status.viewers} watching</span>}
      </p>
    );
  }
  const ran = lastStream ? Date.parse(lastStream.endedAt) - Date.parse(lastStream.startedAt) : 0;
  // What the player's Featured mode has while the stream is offline: a featured streamer who is
  // live, else the Featured videos — said in the player's own word, with the one way to it.
  // `community` (the card's "Other streamers live" setting) hides the featured streamer's line.
  const featured = status.community
    ? (community ? <><span className="text-strong">{status.community.name}</span> is live on Featured</> : null)
    : status.playlist ? <><span className="text-strong">Featured videos</span> are on</> : null;
  return (
    <div className="flex flex-col gap-1">
      <p><span className="font-semibold text-strong">Offline</span></p>
      {lastStream && (
        <p className="text-muted">Last stream ended {agoLabel(lastStream.endedAt, nowMs)} · ran {durationLabel(ran)}</p>
      )}
      {next && status.nextStart !== undefined && (
        <p data-status="next"><span className="text-strong">Next stream</span> <span className="text-muted">{untilLabel(status.nextStart, nowMs)}</span></p>
      )}
      {featured && (
        <p className="flex items-center gap-2">
          <span>{featured}</span>
          <button type="button" onClick={onWatchCommunity} className="px-2 py-0.5 rounded-md bg-surface-3 hover:bg-surface-5 text-strong text-xs">Watch</button>
        </p>
      )}
    </div>
  );
}
