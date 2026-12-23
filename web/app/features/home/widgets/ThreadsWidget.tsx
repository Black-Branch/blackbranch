import type { HomeThread } from "@/app/lib/forumModel";
import { agoLabel } from "@/app/lib/relativeTime";
import { openForumThread } from "@/app/lib/forumLinks";
import { HomeLines } from "./HomeLines";

// "Active threads": the forums' top threads, `count` of them (the whole lines its rows hold, cardSizes.ts), each with its replies,
// room and time (`details`). A click asks the host to open the Forums tab on that thread (the deep
// link); the host for this viewport claims it — nothing here knows which host that is.
// `pictures`: a thread whose opening post has a picture shows it beside its words, as News does
// (w-16 h-9: the line's own height, cardRows.ts). A thread without one is drawn as before. The
// picture is the media proxy's: refused for this viewer (a signed-out visitor and a site account's
// upload), it takes itself out and the row is drawn as one without.
export function ThreadsWidget({ threads, loading, nowMs, count = 4, details = true, pictures = true }: {
  threads: HomeThread[] | null;
  loading: boolean;
  nowMs: number;
  count?: number;
  details?: boolean;
  pictures?: boolean;
}) {
  if (threads === null) return <p>{loading ? "Loading…" : "Couldn't load right now."}</p>;
  if (threads.length === 0) return <p className="text-muted">Nothing yet</p>;
  return (
    <HomeLines className="flex flex-col gap-1.5">
      {threads.slice(0, count).map((t) => (
        <li key={t.eventId} className={`min-w-0 ${pictures ? "min-h-9 flex" : ""}`}>
          <button
            type="button"
            onClick={() => openForumThread({ roomId: t.roomId, eventId: t.eventId })}
            className="flex gap-2.5 items-center text-left w-full min-w-0 hover:text-strong"
          >
            {pictures && t.picture && (
              <img
                src={t.picture}
                alt=""
                aria-hidden
                loading="lazy"
                className="w-16 h-9 object-cover rounded shrink-0 bg-surface-3"
                onError={(e) => { e.currentTarget.style.display = "none"; }}
              />
            )}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{t.title}</span>
              {details && (
                <span className="block text-xs text-muted truncate">
                  {t.replyCount === 1 ? "1 reply" : `${t.replyCount} replies`} · {t.roomName} · {agoLabel(new Date(t.lastTs).toISOString(), nowMs)}
                </span>
              )}
            </span>
          </button>
        </li>
      ))}
    </HomeLines>
  );
}
