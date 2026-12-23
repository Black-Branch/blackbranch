import type { Vod } from "@/app/lib/vods";
import { vodStill } from "@/app/lib/vodRow";
import { HomeLines } from "./HomeLines";

// Rows with the row's still (vodRow.ts: YouTube's own, no API call). The row count is the bound.
// `count` null is the widget's own shape (no height chosen): on one column (Home narrower than
// two 17rem columns) the first row alone, its still across the card, under the title "Last stream";
// on more columns three rows. Container classes (`@min-[34.75rem]:`, Home's own two-column step),
// never a viewport hook: the body is server-rendered and the first paint must already be its shape.
// A chosen count is that many whole rows (the lines the card's rows hold); one row is the big
// still, filling the card. `pictures` off drops the stills.
const WIDE = "@min-[34.75rem]:";
export function VodsWidget({ vods, loading, selectedVodId, onPickVod, count = null, pictures = true }: {
  vods: Vod[] | null;
  loading: boolean;
  selectedVodId: string | null;
  onPickVod: (v: Vod) => void;
  count?: number | null;
  pictures?: boolean;
}) {
  if (vods === null) return <p>{loading ? "Loading…" : "Couldn't load right now."}</p>;
  if (vods.length === 0) return <p className="text-muted">Nothing yet</p>;
  const own = count === null;
  const big = (i: number) => i === 0 && (own || count === 1);
  // The big row fills the card (its still takes what the title leaves); on the own shape only on
  // one column — on more it is an ordinary row.
  const stillBox = (i: number) => `rounded shrink-0 bg-surface-3 ${
    big(i) ? (own ? `w-full flex-1 min-h-0 ${WIDE}w-16 ${WIDE}h-9 ${WIDE}flex-none` : "w-full flex-1 min-h-0") : "w-16 h-9"
  }`;
  const fill = (i: number) => (big(i) ? (own ? `h-full ${WIDE}h-auto` : "h-full") : "");
  return (
    <HomeLines className="flex flex-col gap-2">
      {vods.slice(0, own ? 3 : count).map((v, i) => {
        const still = vodStill(v);
        return (
        <li key={v.id} className={`min-w-0 ${big(i) ? (own ? `${WIDE}min-h-14 ` : "") : "min-h-14 "}${i === 0 || !own ? "" : `hidden ${WIDE}block `}${fill(i)}`}>
          <button
            type="button"
            onClick={() => onPickVod(v)}
            className={`flex text-left w-full min-w-0 hover:text-strong ${
              big(i) ? (own ? `h-full flex-col gap-1.5 ${WIDE}h-auto ${WIDE}flex-row ${WIDE}gap-2.5` : "h-full flex-col gap-1.5") : "gap-2.5"
            } ${v.id === selectedVodId ? "text-strong" : ""}`}
          >
            {pictures && (still ? (
              <img
                src={still}
                alt=""
                aria-hidden
                loading="lazy"
                className={`object-cover ${stillBox(i)}`}
              />
            ) : <span aria-hidden className={stillBox(i)} />)}
            <span className="min-w-0 flex-1">
              <span className="block line-clamp-2">{v.title}</span>
              <span className="block text-xs text-muted">
                {[v.duration, v.when].filter(Boolean).join(" · ")}
              </span>
            </span>
          </button>
        </li>
        );
      })}
    </HomeLines>
  );
}
